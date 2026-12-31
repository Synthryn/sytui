import { describe, expect, it } from "vitest";
import { createStdioTerminal, createStdioTerminalHandle } from "../../src/host/index.ts";

import { StdioInputFraming } from "../../src/host/stdio-framing.ts";
import { inputArrivalRanges } from "../../src/host/stdio-utils.ts";
import {
  OPEN_PLAN,
  CLOSE_PLAN,
  PLAIN_OPEN_PLAN,
  PLAIN_CLOSE_PLAN,
  MAX_INPUT_CHUNK_BYTES,
  MAX_QUEUED_INPUT_BYTES,
  REPLACEMENT_WRITE,
  FakeInput,
  FakeOutput,
  FakeResizeSource,
  FakeJobControlSource,
  textBytes,
  concatTestBytes,
  inputArrivalAt,
  requireInputBytes,
} from "./stdio-support.ts";

describe("SyTUI stdio terminal boundary", () => {
  it("restores a borrowed paused stdin stream exactly once", () => {
    const input = new FakeInput();
    const handle = createStdioTerminalHandle({
      input,
      inputOwnership: "borrowed",
      output: new FakeOutput(),
      rawMode: false,
    });

    expect(handle.inputOwnership).toBe("borrowed");
    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(input.resumeCalls).toBe(1);
    expect(input.paused).toBe(false);

    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(input.pauseCalls).toBe(1);
    expect(input.paused).toBe(true);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(input.pauseCalls).toBe(1);
  });

  it("does not change an already-flowing borrowed stdin stream", () => {
    const input = new FakeInput();
    input.paused = false;
    const handle = createStdioTerminalHandle({
      input,
      inputOwnership: "borrowed",
      output: new FakeOutput(),
      rawMode: false,
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(input.resumeCalls).toBe(0);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(input.pauseCalls).toBe(0);
    expect(input.paused).toBe(false);
  });

  it("reads injected bytes and resize events, then restores raw mode", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(input.rawCalls).toEqual([true]);
    expect(input.resumeCalls).toBe(1);

    const source = Uint8Array.from([0x1b, 0x5b, 0x41]);
    const inputRead = handle.read();
    input.emit("data", source);
    const inputResult = await inputRead;
    expect(inputResult).toEqual({ outcome: "input", input: source });

    const resizeRead = handle.read();
    output.columns = 101;
    output.rows = 41;
    output.emit("resize");
    await expect(resizeRead).resolves.toEqual({ outcome: "resize", columns: 101, rows: 41 });

    const close = handle.close(CLOSE_PLAN);
    expect(close).toEqual({ outcome: "closed" });
    expect(input.rawCalls).toEqual([true, false]);
    expect(input.pauseCalls).toBe(1);
    expect(input.listenerCount("data")).toBe(0);
    expect(output.listenerCount("resize")).toBe(0);
  });

  it("refreshes live dimensions without requiring a resize signal", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output });

    expect(handle.dimensions).toEqual({ columns: 100, rows: 40 });
    output.columns = 40;
    output.rows = 16;

    expect(handle.refreshDimensions()).toBe(true);
    expect(handle.dimensions).toEqual({ columns: 40, rows: 16 });
    expect(handle.refreshDimensions()).toBe(false);
  });

  it("admits one large stream chunk as bounded, lossless reads", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, rawMode: false });
    const source = Uint8Array.from({ length: 65_536 * 4 + 17 }, (_, index) => index % 251);

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    input.emit("data", source);

    const chunks: Uint8Array[] = [];
    let received = 0;
    while (received < source.byteLength) {
      const result = await handle.read();
      expect(result.outcome).toBe("input");
      const boundedInput = requireInputBytes(result);
      expect(boundedInput.byteLength).toBeLessThanOrEqual(65_536);
      expect(boundedInput.buffer.byteLength).toBe(boundedInput.byteLength);
      chunks.push(boundedInput);
      received += boundedInput.byteLength;
    }

    expect(concatTestBytes(chunks)).toEqual(source);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("rejects oversized byte and string data before admitting a prefix", async () => {
    const sources: readonly (Uint8Array | string)[] = [
      Uint8Array.from({ length: MAX_QUEUED_INPUT_BYTES + 1 }, (_, index) => index % 251),
      "a".repeat(MAX_QUEUED_INPUT_BYTES + 1),
    ];

    for (const source of sources) {
      const input = new FakeInput();
      const output = new FakeOutput();
      const handle = createStdioTerminalHandle({ input, output, rawMode: false });

      expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
      const pendingRead = handle.read();
      input.emit("data", source);
      await expect(pendingRead).resolves.toEqual({
        outcome: "unavailable",
        reason: "stdio input queue capacity exceeded",
      });
      await expect(handle.read()).resolves.toEqual({
        outcome: "unavailable",
        reason: "stdio input queue capacity exceeded",
      });
      expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    }
  });

  it("accounts full queued remainders and preserves a bounded string continuation", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, rawMode: false });
    const source = "a".repeat(MAX_INPUT_CHUNK_BYTES * 3 + 17);

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    const pendingRead = handle.read();
    input.emit("data", source);
    const firstChunk = requireInputBytes(await pendingRead);
    const chunks: Uint8Array[] = [firstChunk];
    let received = firstChunk.byteLength;
    while (received < source.length) {
      const chunk = requireInputBytes(await handle.read());
      expect(chunk.byteLength).toBeLessThanOrEqual(MAX_INPUT_CHUNK_BYTES);
      expect(chunk.buffer.byteLength).toBe(chunk.byteLength);
      chunks.push(chunk);
      received += chunk.byteLength;
    }

    expect(concatTestBytes(chunks)).toEqual(textBytes(source));
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("fails closed when separate retained remainders exceed the input queue budget", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, rawMode: false });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    input.emit("data", "a".repeat(MAX_QUEUED_INPUT_BYTES - MAX_INPUT_CHUNK_BYTES));
    input.emit(
      "data",
      Uint8Array.from({ length: MAX_INPUT_CHUNK_BYTES * 2 }, (_, index) => index % 251),
    );

    await expect(handle.read()).resolves.toEqual({
      outcome: "unavailable",
      reason: "stdio input queue capacity exceeded",
    });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("preserves split input chunks in order across the PTY stream boundary", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, rawMode: false });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    const firstRead = handle.read();
    input.emit("data", Uint8Array.of(0x1b));
    await expect(firstRead).resolves.toEqual({ outcome: "input", input: Uint8Array.of(0x1b) });

    const secondRead = handle.read();
    input.emit("data", Uint8Array.of(0x5b));
    await expect(secondRead).resolves.toEqual({ outcome: "input", input: Uint8Array.of(0x5b) });

    const thirdRead = handle.read();
    input.emit("data", Uint8Array.of(0x41));
    await expect(thirdRead).resolves.toEqual({ outcome: "input", input: Uint8Array.of(0x41) });

    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("keeps sequence-start arrival ranges through chunk and queued-read continuations", async () => {
    const input = new FakeInput();
    const handle = createStdioTerminalHandle({ input, output: new FakeOutput(), rawMode: false });
    const sgr = textBytes("\u001b[<0;3;4M");
    const x10Start = Uint8Array.of(0x1b, 0x5b, 0x4d);
    const x10Tail = Uint8Array.of(0x20, 0x23, 0x24);
    const arrow = Uint8Array.of(0x1b, 0x5b, 0x41);
    const tail = Uint8Array.from({ length: MAX_INPUT_CHUNK_BYTES + 7 }, (_, index) => index % 251);
    const firstSource = concatTestBytes([sgr, x10Start]);
    const secondSource = concatTestBytes([x10Tail, arrow, tail]);

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    input.emit("data", firstSource);
    input.emit("data", secondSource);
    expect(handle.inputArrivalWatermark()).toBe(2n);

    const first = requireInputBytes(await handle.read());
    const second = requireInputBytes(await handle.read());
    const continuation = requireInputBytes(await handle.read());

    expect(concatTestBytes([first, second, continuation])).toEqual(
      concatTestBytes([firstSource, secondSource]),
    );
    expect(inputArrivalRanges(first)).toEqual([
      { start: 0, end: firstSource.byteLength, sequenceStartArrival: 1n },
    ]);
    expect(inputArrivalRanges(second)).toEqual([
      { start: 0, end: MAX_INPUT_CHUNK_BYTES, sequenceStartArrival: 2n },
    ]);
    expect(inputArrivalRanges(continuation)).toEqual([
      {
        start: 0,
        end: secondSource.byteLength - MAX_INPUT_CHUNK_BYTES,
        sequenceStartArrival: 2n,
      },
    ]);

    expect(inputArrivalAt(first, 0)).toBe(1n);
    expect(inputArrivalAt(first, sgr.byteLength)).toBe(1n);
    expect(inputArrivalAt(second, x10Tail.byteLength)).toBe(2n);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("returns the chunks that queued behind a busy reader as one read", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, rawMode: false });
    const wheel = textBytes("\u001b[<65;90;25M");

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    input.emit("data", wheel);
    input.emit("data", wheel);
    input.emit("data", wheel);

    const burst = requireInputBytes(await handle.read());
    expect(burst).toEqual(concatTestBytes([wheel, wheel, wheel]));
    expect(inputArrivalRanges(burst)).toEqual([
      { start: 0, end: wheel.byteLength, sequenceStartArrival: 1n },
      { start: wheel.byteLength, end: 2 * wheel.byteLength, sequenceStartArrival: 2n },
      { start: 2 * wheel.byteLength, end: 3 * wheel.byteLength, sequenceStartArrival: 3n },
    ]);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("splits a queue the app handles slowly, and joins it again once reads are quick", async () => {
    let now = 0;
    const framing = new StdioInputFraming({ now: () => now });
    const arrow = textBytes("\u001b[B");
    const queue = (count: number): void => {
      for (let index = 0; index < count; index += 1) framing.acceptChunk(arrow, "open");
    };
    const read = async (handlingMs: number): Promise<number> => {
      const bytes = requireInputBytes(await framing.read("open")).byteLength;
      now += handlingMs;
      return bytes;
    };
    queue(300);
    // 900 bytes took a second, so a tenth of a second is worth 90.
    expect(await read(1_000)).toBe(900);
    queue(300);
    expect(await read(80)).toBe(90);
    expect(await read(10)).toBe(180);
    expect(await read(10)).toBe(360);
    expect(await read(10)).toBe(270);
  });

  it("does not take the time of a frame or of text for slow keys", async () => {
    let now = 0;
    const framing = new StdioInputFraming({ now: () => now });
    const arrows = textBytes("\u001b[B".repeat(100));
    const next = async (): Promise<number> => {
      for (let index = 0; index < 4; index += 1) framing.acceptChunk(arrows, "open");
      return requireInputBytes(await framing.read("open")).byteLength;
    };
    expect(await next()).toBe(1_200);
    now += 1_000;
    framing.frameDrawn();
    now += 10;
    framing.acceptChunk(textBytes("x".repeat(5_000)), "open");
    expect(await next()).toBe(6_200);
    now += 1_000;
    expect(await next()).toBe(1_200);
  });

  it("does not split what stands before a Ctrl+C", async () => {
    let now = 0;
    const framing = new StdioInputFraming({ now: () => now });
    const arrows = textBytes("\u001b[B".repeat(100));
    framing.acceptChunk(arrows, "open");
    await framing.read("open");
    now += 10_000;
    for (let index = 0; index < 5; index += 1) framing.acceptChunk(arrows, "open");
    framing.acceptChunk(textBytes("\u0003"), "open");
    expect(requireInputBytes(await framing.read("open"))).toHaveLength(1_501);
  });

  it.each([
    ["typed", "", ""],
    ["pasted", "\u001b[200~", "\u001b[201~"],
  ])("reads the waiting chunks of a long %s text at once in a slow app", async (_, start, end) => {
    let now = 0;
    const framing = new StdioInputFraming({ now: () => now });
    const arrows = textBytes("\u001b[B".repeat(100));
    framing.acceptChunk(arrows, "open");
    await framing.read("open");
    now += 10_000;
    const chunk = textBytes("x".repeat(4_000));
    framing.acceptChunk(textBytes(`${start}xx`), "open");
    for (let index = 0; index < 15; index += 1) framing.acceptChunk(chunk, "open");
    framing.acceptChunk(textBytes(`xx${end}`), "open");
    // Keys behind it keep to the limit of a slow app.
    framing.acceptChunk(arrows, "open");
    expect(requireInputBytes(await framing.read("open"))).toEqual(
      textBytes(`${start}${"x".repeat(60_004)}${end}`),
    );
    expect(requireInputBytes(await framing.read("open"))).toEqual(arrows);
  });

  it.each([
    ["at once", ["x\u001b[201~"]],
    ["in two chunks", ["x\u001b[20", "1~"]],
  ])("holds keys to the limit after a paste that ends %s", async (_, ending) => {
    let now = 0;
    const framing = new StdioInputFraming({ now: () => now });
    framing.acceptChunk(textBytes("\u001b[200~xx"), "open");
    for (const chunk of ending) framing.acceptChunk(textBytes(chunk), "open");
    while (framing.hasQueuedInput) await framing.read("open");
    now += 1;
    const arrows = textBytes("\u001b[B".repeat(1_000));
    framing.acceptChunk(arrows, "open");
    framing.acceptChunk(arrows, "open");
    expect(requireInputBytes(await framing.read("open"))).toEqual(arrows);
  });

  it("hands out a Ctrl+C behind an unended paste on its own", async () => {
    const framing = new StdioInputFraming();
    for (const chunk of ["\u001b[200~xx", "xx", "\u0003"]) {
      framing.acceptChunk(textBytes(chunk), "open");
    }
    expect(requireInputBytes(await framing.read("open"))).toEqual(textBytes("\u001b[200~xxxx"));
    expect(requireInputBytes(await framing.read("open"))).toEqual(textBytes("\u0003"));
  });

  it("knows a Ctrl+C that waits, as a byte or as a key, until it is read", async () => {
    for (const quit of ["\u0003", "\u001b[99;5u", "\u001b[1103::99;5u"]) {
      const framing = new StdioInputFraming();
      framing.acceptChunk(textBytes("x".repeat(100)), "open");
      expect(framing.interruptWaiting).toBe(false);
      framing.acceptChunk(textBytes(quit), "open");
      expect(framing.interruptWaiting).toBe(true);
      while (framing.hasQueuedInput) await framing.read("open");
      expect(framing.interruptWaiting).toBe(false);
    }
  });

  it("reads resize dimensions from a proxied output without installing a global listener", async () => {
    const input = new FakeInput();
    const target = new FakeOutput();
    const output = new Proxy(target, {
      get: (value, property, receiver): unknown =>
        Reflect.get(value, property, receiver) as unknown,
    });
    const processResizeListeners = process.listenerCount("resize");
    const handle = createStdioTerminalHandle({ input, output });

    expect(handle.dimensions).toEqual({ columns: 100, rows: 40 });
    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(process.listenerCount("resize")).toBe(processResizeListeners);

    const resizeRead = handle.read();
    target.columns = 120;
    target.rows = 30;
    output.emit("resize");
    await expect(resizeRead).resolves.toEqual({ outcome: "resize", columns: 120, rows: 30 });
    expect(handle.dimensions).toEqual({ columns: 120, rows: 30 });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(process.listenerCount("resize")).toBe(processResizeListeners);
  });

  it("rejects malformed resize dimensions and keeps the last valid viewport", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    output.columns = 0;
    output.rows = 0;
    input.columns = 0;
    input.rows = 0;
    output.emit("resize");
    expect(handle.dimensions).toEqual({ columns: 100, rows: 40 });

    const resizeRead = handle.read();
    output.emit("resize", { columns: 0, rows: 30 });
    expect(handle.dimensions).toEqual({ columns: 100, rows: 40 });

    output.emit("resize", { columns: 120, rows: 30 });
    await expect(resizeRead).resolves.toEqual({ outcome: "resize", columns: 120, rows: 30 });
    expect(handle.dimensions).toEqual({ columns: 120, rows: 30 });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("suppresses same-size resize events without blocking the next input", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, rawMode: false });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    const nextRead = handle.read();
    output.emit("resize");
    input.emit("data", Uint8Array.of(0x6b));
    await expect(nextRead).resolves.toEqual({ outcome: "input", input: Uint8Array.of(0x6b) });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("accepts an injected SIGWINCH source without installing process listeners", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const source = new FakeResizeSource();
    const processResizeListeners = process.listenerCount("SIGWINCH");
    const handle = createStdioTerminalHandle({
      input,
      inputIsTTY: false,
      output,
      outputIsTTY: false,
      rawMode: false,
      resizeSource: source,
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(source.listenerCount()).toBe(1);
    expect(process.listenerCount("SIGWINCH")).toBe(processResizeListeners);
    const resizeRead = handle.read();
    source.emit();
    await expect(resizeRead).resolves.toEqual({ outcome: "resize", columns: 132, rows: 44 });
    expect(handle.dimensions).toEqual({ columns: 132, rows: 44 });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(source.listenerCount()).toBe(0);
  });

  it("reads SIGWINCH dimensions from TTY stdin when stdout is proxied", async () => {
    const input = new FakeInput();
    const target = new FakeOutput();
    target.isTTY = false;
    const output = new Proxy(target, {
      get: (value, property, receiver): unknown => Reflect.get(value, property, receiver),
    });
    const source = new FakeResizeSource();
    const handle = createStdioTerminalHandle({
      input,
      inputIsTTY: true,
      output,
      outputIsTTY: false,
      rawMode: false,
      resizeSource: source,
    });

    expect(handle.dimensions).toEqual({ columns: 70, rows: 20 });
    expect(handle.open(PLAIN_OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(source.listenerCount()).toBe(1);

    const resizeRead = handle.read();
    input.columns = 122;
    input.rows = 36;
    source.emit();
    await expect(resizeRead).resolves.toEqual({ outcome: "resize", columns: 122, rows: 36 });
    expect(handle.dimensions).toEqual({ columns: 122, rows: 36 });

    expect(handle.close(PLAIN_CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(source.listenerCount()).toBe(0);
  });

  it("coalesces a resize storm without overflowing or dropping keyboard input", async () => {
    const input = new FakeInput();
    const target = new FakeOutput();
    const output = new Proxy(target, {
      get: (value, property, receiver): unknown => Reflect.get(value, property, receiver),
    });
    const handle = createStdioTerminalHandle({ input, output, rawMode: false });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    for (let index = 0; index < 1024; index += 1) {
      target.columns = 81 + index;
      target.rows = 25 + (index % 100);
      output.emit("resize");
    }
    input.emit("data", Uint8Array.of(0x6b));

    await expect(handle.read()).resolves.toEqual({ outcome: "resize", columns: 1104, rows: 48 });
    await expect(handle.read()).resolves.toEqual({ outcome: "input", input: Uint8Array.of(0x6b) });
    expect(handle.dimensions).toEqual({ columns: 1104, rows: 48 });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("uses explicit dimensions before output and input stream dimensions", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    output.columns = 0;
    output.rows = 0;

    const explicit = createStdioTerminalHandle({
      dimensions: { columns: 132, rows: 44 },
      input,
      output,
    });
    expect(explicit.dimensions).toEqual({ columns: 132, rows: 44 });

    input.columns = 70;
    input.rows = 20;
    const fromInput = createStdioTerminalHandle({
      input,
      inputIsTTY: true,
      output,
      outputIsTTY: false,
    });
    expect(fromInput.dimensions).toEqual({ columns: 70, rows: 20 });
  });

  it("honors validated TTY hints when streams do not expose TTY flags", () => {
    const input = new FakeInput();
    input.isTTY = false;
    const output = new FakeOutput();
    output.isTTY = false;
    const handle = createStdioTerminalHandle({
      input,
      inputIsTTY: true,
      modes: { mouse: true },
      output,
      outputIsTTY: true,
      rawMode: true,
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(input.rawCalls).toEqual([true]);
    expect(output.writes).toEqual([
      textBytes("\u001b[?1000h\u001b[?1002h\u001b[?1003h\u001b[?1006h"),
    ]);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(input.rawCalls).toEqual([true, false]);
  });

  it("enables requested xterm modes before input and restores paired modes on close", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({
      input,
      output,
      modes: { bracketedPaste: true, mouse: true },
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(output.writes).toEqual([
      textBytes("\u001b[?1000h\u001b[?1002h\u001b[?1003h\u001b[?1006h\u001b[?2004h"),
    ]);

    input.emit("data", Uint8Array.from([0x1b, 0x5b, 0x3c]));
    expect(output.writes).toHaveLength(1);

    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(concatTestBytes(output.writes.slice(1))).toEqual(
      textBytes("\u001b[?2004l\u001b[?1006l\u001b[?1003l\u001b[?1002l\u001b[?1000l"),
    );
  });

  it("suspends and resumes physical stdio modes through the shared lease manager", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({
      input,
      output,
      modes: { mouse: true },
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(handle.modes.snapshot).toMatchObject({
      suspended: false,
      leases: [
        { mode: "mouse", surfaceId: "stdio-terminal", count: 1, state: "acquired" },
        { mode: "raw", surfaceId: "stdio-terminal", count: 1, state: "acquired" },
      ],
    });

    await expect(handle.modes.suspend()).resolves.toMatchObject({ errors: [] });
    expect(handle.modes.snapshot.suspended).toBe(true);
    expect(input.isRaw).toBe(false);
    expect(output.writes.slice(1).map((bytes) => new TextDecoder().decode(bytes))).toEqual([
      "\u001b[?1006l\u001b[?1003l\u001b[?1002l\u001b[?1000l",
    ]);

    await expect(handle.modes.resume()).resolves.toMatchObject({ errors: [] });
    expect(handle.modes.snapshot.suspended).toBe(false);
    expect(input.isRaw).toBe(true);
    expect(output.writes.slice(2).map((bytes) => new TextDecoder().decode(bytes))).toEqual([
      "\u001b[?1000h\u001b[?1002h\u001b[?1003h\u001b[?1006h",
    ]);

    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(input.isRaw).toBe(false);
  });

  it("restores physical modes around opt-in job-control signals", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const signals = new FakeJobControlSource();
    const lifecycle: string[] = [];
    const handle = createStdioTerminalHandle({
      input,
      output,
      modes: { mouse: true },
      jobControl: true,
      jobControlResume: () => lifecycle.push("resume"),
      signalSource: signals,
      jobControlStop: () => lifecycle.push("stop"),
    });

    expect(handle.jobControlCapability).toBe("stop-and-restore");
    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    signals.emit("SIGTSTP");
    expect(handle.modes.snapshot.suspended).toBe(true);
    expect(input.isRaw).toBe(false);
    expect(lifecycle).toEqual(["stop"]);

    signals.emit("SIGCONT");
    expect(handle.modes.snapshot.suspended).toBe(false);
    expect(input.isRaw).toBe(true);
    expect(lifecycle).toEqual(["stop", "resume"]);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("takes the terminal back and keeps running when the process cannot be stopped", () => {
    const input = new FakeInput();
    const signals = new FakeJobControlSource();
    let resumeCalls = 0;
    const handle = createStdioTerminalHandle({
      input,
      output: new FakeOutput(),
      modes: { mouse: true },
      jobControl: true,
      jobControlResume: () => {
        resumeCalls += 1;
      },
      signalSource: signals,
      jobControlStop: () => {
        throw new Error("kill refused");
      },
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    signals.emit("SIGTSTP");

    expect(handle.modes.snapshot.suspended).toBe(false);
    expect(input.isRaw).toBe(true);
    expect(resumeCalls).toBe(1);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("ignores unsolicited and duplicate job-control signals", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const signals = new FakeJobControlSource();
    let stopCalls = 0;
    let resumeCalls = 0;
    const handle = createStdioTerminalHandle({
      input,
      output,
      modes: { mouse: true },
      jobControl: true,
      jobControlResume: () => {
        resumeCalls += 1;
      },
      signalSource: signals,
      jobControlStop: () => {
        stopCalls += 1;
      },
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    const pendingRead = handle.read();
    signals.emit("SIGCONT");
    signals.emit("SIGTSTP");
    signals.emit("SIGTSTP");
    signals.emit("SIGCONT");
    signals.emit("SIGCONT");

    expect(stopCalls).toBe(1);
    expect(resumeCalls).toBe(1);
    expect(input.rawCalls).toEqual([true, false, true]);
    expect(handle.modes.snapshot.suspended).toBe(false);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    await expect(pendingRead).resolves.toEqual({
      outcome: "unavailable",
      reason: "stdio terminal handle is closed",
    });
  });

  it("pairs alternate-screen and cursor ownership on a TTY", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({
      input,
      output,
      modes: { alternateScreen: true, bracketedPaste: true, cursor: true, mouse: true },
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(output.writes).toEqual([
      textBytes(
        "\u001b[?1049h\u001b[?25l\u001b[?1000h\u001b[?1002h\u001b[?1003h\u001b[?1006h\u001b[?2004h",
      ),
    ]);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(concatTestBytes(output.writes.slice(1))).toEqual(
      textBytes(
        "\u001b[?2004l\u001b[?1006l\u001b[?1003l\u001b[?1002l\u001b[?1000l\u001b[?25h\u001b[?1049l",
      ),
    );
  });

  it("keeps main-screen and split-footer ownership out of the alternate buffer", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const main = createStdioTerminalHandle({
      input,
      output,
      modes: { alternateScreen: true, cursor: true },
      screenMode: "main-screen",
    });
    expect(main.geometry).toMatchObject({
      renderWidth: 100,
      renderHeight: 40,
      renderOffset: 0,
      terminalHeight: 40,
    });
    expect(main.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(new TextDecoder().decode(output.writes[0])).toBe("\u001b[?25l");
    expect(main.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });

    const split = createStdioTerminalHandle({
      input: new FakeInput(),
      output: new FakeOutput(),
      modes: { alternateScreen: true },
      screenMode: "split-footer",
      footerHeight: 12,
    });
    expect(split.geometry).toMatchObject({
      renderWidth: 100,
      renderHeight: 12,
      renderOffset: 28,
      terminalHeight: 40,
      effectiveFooterHeight: 12,
    });
    expect(split.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(split.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("captures split-footer output in FIFO order and restores the stream writer once", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const terminal = createStdioTerminal({
      input,
      output,
      screenMode: "split-footer",
      footerHeight: 12,
      modes: { cursor: true },
    });

    expect(terminal.externalOutputMode).toBe("capture-stdout");
    expect(terminal.handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    output.write("first\n");
    output.write("second\n");
    output.write("\u001b[2Jthird\n");
    expect(output.writes).toHaveLength(1);
    expect(await terminal.sink.write(textBytes("frame"), 0)).toEqual({
      status: "accepted",
      acceptedBytes: 5,
    });
    const captured = new TextDecoder().decode(output.writes[1]);
    expect(captured).toContain("first\nsecond\n");
    expect(captured).toContain("third\n");
    expect(captured).not.toContain("\u001b[2J");
    expect(captured.endsWith("\u001b[?6l\u001b[r")).toBe(true);
    expect(new TextDecoder().decode(output.writes[2])).toContain("frame");
    expect(terminal.handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(Object.hasOwn(output, "write")).toBe(false);
    expect(terminal.handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(Object.hasOwn(output, "write")).toBe(false);
  });

  it("normalizes malformed captured UTF-8 before split-footer writes and retains callbacks", async () => {
    const output = new FakeOutput();
    const terminal = createStdioTerminal({
      input: new FakeInput(),
      output,
      screenMode: "split-footer",
    });
    let callbackCalls = 0;

    expect(terminal.handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    output.write(Uint8Array.of(0x41, 0xe0), () => (callbackCalls += 1));
    output.write(Uint8Array.of(0x80, 0x9b), () => (callbackCalls += 1));
    output.write(Uint8Array.of(0xc0), () => (callbackCalls += 1));
    output.write(Uint8Array.of(0x80), () => (callbackCalls += 1));
    output.write(Uint8Array.of(0x9b, 0x33, 0x31, 0x6d, 0x58), () => (callbackCalls += 1));
    output.write(Uint8Array.of(0xff), () => (callbackCalls += 1));
    expect(callbackCalls).toBe(0);
    expect(Object.hasOwn(output, "write")).toBe(true);

    const frame = await terminal.sink.write(textBytes("frame"), 0);
    expect(frame).toMatchObject({ status: "accepted" });
    await Promise.resolve();

    const rendered = new TextDecoder("utf-8", { fatal: true }).decode(
      concatTestBytes(output.writes),
    );
    expect(rendered).toContain("A\ufffd\ufffd31mX\ufffd");
    expect(rendered).toContain("frame");
    expect(callbackCalls).toBe(6);
    expect(Object.hasOwn(output, "write")).toBe(true);
    expect(terminal.handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(Object.hasOwn(output, "write")).toBe(false);
  });

  it("keeps canonical split-footer frames inside the render region after resize", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const terminal = createStdioTerminal({
      input,
      output,
      footerHeight: 12,
      modes: { cursor: true },
      screenMode: "split-footer",
    });

    expect(terminal.handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    const canonicalFrame = textBytes("\u001b[2J\u001b[Hinitial");
    expect(terminal.sink.write(canonicalFrame, 0)).toEqual({
      status: "accepted",
      acceptedBytes: canonicalFrame.byteLength,
    });
    const initialFrame = new TextDecoder().decode(output.writes.at(-1));
    expect(initialFrame).not.toContain("\u001b[2J");
    // The first frame scrolls the screen up by the footer's rows before drawing into them.
    expect(initialFrame.startsWith(`\u001b[0m\u001b[40;1H${"\n".repeat(12)}\u001b[29;40r`)).toBe(
      true,
    );
    expect(initialFrame).toContain("initial");
    expect(initialFrame.endsWith("\u001b[?6l\u001b[r")).toBe(true);

    output.columns = 90;
    output.rows = 30;
    output.emit("resize");
    expect(terminal.sink.write(canonicalFrame, 0)).toEqual({
      status: "accepted",
      acceptedBytes: canonicalFrame.byteLength,
    });
    const resizedFrame = new TextDecoder().decode(output.writes.at(-1));
    expect(resizedFrame).not.toContain("\u001b[2J");
    expect(resizedFrame.startsWith("\u001b[19;30r\u001b[?6h\u001b[H")).toBe(true);
    expect(resizedFrame).toContain("initial");
    expect(resizedFrame.endsWith("\u001b[?6l\u001b[r")).toBe(true);
    expect(terminal.handle.geometry).toMatchObject({
      renderHeight: 12,
      renderOffset: 18,
      terminalHeight: 30,
    });
    expect(terminal.handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("defers captured callbacks and restoration until a blocked stdout write drains", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    output.blockWrites = true;
    const terminal = createStdioTerminal({
      input,
      output,
      footerHeight: 12,
      modes: { cursor: true },
      screenMode: "split-footer",
    });

    expect(terminal.handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    let callbackCalls = 0;
    expect(output.write("captured\n", () => (callbackCalls += 1))).toBe(false);
    expect(callbackCalls).toBe(0);
    const frameWrite = terminal.sink.write(textBytes("frame"), 0);
    expect(frameWrite).toBeInstanceOf(Promise);
    const closing = terminal.handle.close(CLOSE_PLAN);
    expect(callbackCalls).toBe(0);
    expect(Object.hasOwn(output, "write")).toBe(true);

    output.blockWrites = false;
    output.emit("drain");
    await expect(frameWrite).resolves.toMatchObject({ status: "accepted" });
    await Promise.resolve();
    expect(callbackCalls).toBe(1);
    expect(Object.hasOwn(output, "write")).toBe(false);
    await expect(closing).resolves.toMatchObject({ outcome: "closed" });
  });

  it("serializes late captured writes and callbacks through repeated backpressure", async () => {
    const output = new FakeOutput();
    output.blockWrites = true;
    const terminal = createStdioTerminal({
      input: new FakeInput(),
      output,
      screenMode: "split-footer",
    });
    const callbacks: string[] = [];

    expect(terminal.handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    output.write("first", () => callbacks.push("first"));
    const frame = terminal.sink.write(textBytes("frame"), 0);
    const closing = terminal.handle.close(CLOSE_PLAN);
    expect(output.write("late", () => callbacks.push("late"))).toBe(false);

    output.emit("drain");
    await Promise.resolve();
    expect(callbacks).toEqual(["first"]);
    expect(Object.hasOwn(output, "write")).toBe(true);

    output.emit("drain");
    await expect(frame).resolves.toMatchObject({ status: "accepted" });
    expect(Object.hasOwn(output, "write")).toBe(true);

    output.emit("drain");
    await Promise.resolve();
    expect(callbacks).toEqual(["first", "late"]);
    expect(Object.hasOwn(output, "write")).toBe(true);
    output.emit("drain"); // Final neutral-state restoration is also serialized.
    expect(Object.hasOwn(output, "write")).toBe(false);
    expect(output.writes.map((bytes) => new TextDecoder().decode(bytes)).join("")).toContain(
      "first",
    );
    expect(output.writes.map((bytes) => new TextDecoder().decode(bytes)).join("")).toContain(
      "late",
    );
    await expect(closing).resolves.toMatchObject({ outcome: "closed" });
  });

  it("fails queued frames and callbacks when blocked output closes without drain", async () => {
    const output = new FakeOutput();
    output.blockWrites = true;
    const terminal = createStdioTerminal({
      input: new FakeInput(),
      output,
      screenMode: "split-footer",
    });
    let callbackError: unknown;

    expect(terminal.handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    output.write("captured", (error?: Error) => {
      callbackError = error;
    });
    const frame = terminal.sink.write(textBytes("frame"), 0);
    const closing = terminal.handle.close(CLOSE_PLAN);
    output.emit("close");

    await expect(frame).rejects.toThrow("closed before captured output drained");
    await Promise.resolve();
    expect(callbackError).toBeInstanceOf(Error);
    expect(Object.hasOwn(output, "write")).toBe(false);
    await expect(closing).resolves.toMatchObject({ outcome: "uncertain" });
  });

  it("filters fragmented and C1 terminal ownership controls across flushes", () => {
    const output = new FakeOutput();
    const terminal = createStdioTerminal({
      input: new FakeInput(),
      output,
      screenMode: "split-footer",
    });
    expect(terminal.handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });

    output.write("safe\u001b[");
    expect(terminal.sink.write(textBytes("frame-one"), 0)).toMatchObject({ status: "accepted" });
    output.write(
      "2Jafter\u001b[0J\u001b[1J\u001b[3J\u001b[?1049h\u001b[1;9r\u001b[?6h\u001bc\u001b]0;title\u0007tail",
    );
    output.write(Uint8Array.of(0x9b, 0x32, 0x4a, 0x63, 0x31));
    expect(terminal.sink.write(textBytes("frame-two"), 0)).toMatchObject({ status: "accepted" });

    const rendered = output.writes.map((bytes) => new TextDecoder().decode(bytes)).join("");
    expect(rendered).toContain("safe");
    expect(rendered).toContain("after");
    // The half after a flush must not print as text.
    expect(rendered).not.toContain("2Jafter");
    expect(rendered).toContain("tail");
    expect(rendered).toContain("c1");
    expect(rendered.split("\u001b[?6h")).toHaveLength(5);
    for (const control of [
      "\u001b[2J",
      "\u001b[0J",
      "\u001b[1J",
      "\u001b[3J",
      "\u001b[?1049h",
      "\u001b[1;9r",
      "\u001bc",
      "\u001b]0;title",
    ]) {
      expect(rendered).not.toContain(control);
    }
    expect(terminal.handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("rejects contiguous and fragmented XTHIMOUSE CSI T parameters", () => {
    const output = new FakeOutput();
    const terminal = createStdioTerminal({
      input: new FakeInput(),
      output,
      screenMode: "split-footer",
    });
    expect(terminal.handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });

    output.write("before\u001b[1;2;3;4;5Tafter");
    expect(terminal.sink.write(textBytes("frame-one"), 0)).toMatchObject({ status: "accepted" });
    output.write("split-before\u001b[1;2;");
    expect(terminal.sink.write(textBytes("frame-two"), 0)).toMatchObject({ status: "accepted" });
    output.write("3;4;5Tsplit-after");
    expect(terminal.sink.write(textBytes("frame-three"), 0)).toMatchObject({ status: "accepted" });

    const rendered = output.writes.map((bytes) => new TextDecoder().decode(bytes)).join("");
    expect(rendered).toContain("beforeafter");
    expect(rendered).toContain("split-before");
    expect(rendered).toContain("split-after");
    expect(rendered).not.toContain("\u001b[1;2;3;4;5T");
    expect(rendered).not.toContain("\u001b[1;2;");
    expect(rendered).not.toContain("3;4;5T");
    expect(terminal.handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("enforces the captured byte limit after repeated clear expansion", () => {
    const output = new FakeOutput();
    const terminal = createStdioTerminal({
      input: new FakeInput(),
      output,
      screenMode: "split-footer",
    });
    expect(terminal.handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });

    expect(() => output.write("x\u001b[2J".repeat(20_000))).toThrow("post-transform byte limit");
    expect(terminal.handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("does not overwrite a stream writer replaced during an active capture lease", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const terminal = createStdioTerminal({
      input,
      output,
      screenMode: "split-footer",
    });
    expect(terminal.handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });

    Reflect.set(output, "write", REPLACEMENT_WRITE);
    expect(terminal.handle.close(CLOSE_PLAN)).toMatchObject({ outcome: "uncertain" });
    expect(Object.getOwnPropertyDescriptor(output, "write")?.value).toBe(REPLACEMENT_WRITE);
  });
});
