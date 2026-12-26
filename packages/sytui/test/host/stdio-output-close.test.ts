import { describe, expect, it, vi } from "vitest";
import {
  createStdioTerminal,
  createStdioTerminalHandle,
  createStdioWriter,
} from "../../src/host/index.ts";
import { RegionSafeOutput } from "../../src/host/region-safe-output.ts";

import {
  OPEN_PLAN,
  CLOSE_PLAN,
  PLAIN_OPEN_PLAN,
  PLAIN_CLOSE_PLAN,
  FakeInput,
  FakeOutput,
  DelayedOutput,
  SynchronousErrorOutput,
  OpeningErrorOutput,
  FakeSignalSource,
  textBytes,
  concatTestBytes,
  transformAtSplit,
  transformBytewise,
  readInputBytes,
} from "./stdio-support.ts";

describe("SyTUI stdio terminal boundary", () => {
  it("allows only one capture owner for a shared output stream", () => {
    const output = new FakeOutput();
    const first = createStdioTerminalHandle({
      input: new FakeInput(),
      output,
      screenMode: "split-footer",
    });
    const second = createStdioTerminalHandle({
      input: new FakeInput(),
      output,
      screenMode: "split-footer",
    });

    expect(first.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    const secondOpen = second.open(OPEN_PLAN);
    expect(secondOpen.outcome).toBe("refused");
    expect(JSON.stringify(secondOpen)).toContain("already owned by another capture session");
    expect(first.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(second.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("rejects capture ownership from a separately loaded package copy", async () => {
    const output = new FakeOutput();
    const first = createStdioTerminalHandle({
      input: new FakeInput(),
      output,
      screenMode: "split-footer",
    });
    expect(first.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    Object.defineProperty(output, Symbol.for("sytui.host-node.output-capture"), {
      configurable: true,
      value: Object.freeze({ owner: Symbol("forged") }),
    });

    vi.resetModules();
    const secondCopy = await import("../../src/host/stdio.ts");
    const second = secondCopy.createStdioTerminalHandle({
      input: new FakeInput(),
      output,
      screenMode: "split-footer",
    });
    const secondOpen = second.open(OPEN_PLAN);
    expect(secondOpen.outcome).toBe("refused");
    expect(JSON.stringify(secondOpen)).toContain("writer provenance is invalid");

    expect(first.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(second.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(Reflect.deleteProperty(output, Symbol.for("sytui.host-node.output-capture"))).toBe(true);
  });

  it("refuses split-footer acquisition when the opening mode write throws", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    output.failWrites = true;
    const terminal = createStdioTerminal({
      input,
      output,
      screenMode: "split-footer",
      modes: { cursor: true },
    });
    expect(terminal.handle.open(OPEN_PLAN)).toMatchObject({ outcome: "refused" });
    expect(input.rawCalls).toEqual([]);
    expect(Object.hasOwn(output, "write")).toBe(false);
    expect(terminal.handle.close(CLOSE_PLAN)).toMatchObject({ outcome: "uncertain" });
  });

  it("restores the writer and raw input even when split-footer listener cleanup throws", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const terminal = createStdioTerminal({ input, output, screenMode: "split-footer" });
    expect(terminal.handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    const remove = vi.spyOn(output, "removeListener").mockImplementation(() => {
      throw new Error("listener cleanup failed");
    });
    try {
      expect(terminal.handle.close(CLOSE_PLAN)).toMatchObject({ outcome: "uncertain" });
      expect(Object.hasOwn(output, "write")).toBe(false);
      expect(input.rawCalls).toEqual([true, false]);
      expect(remove.mock.calls.map(([event]) => event)).toContain("drain");
      expect(remove.mock.calls.at(-1)?.[0]).toBe("close");
    } finally {
      remove.mockRestore();
    }
  });

  it("holds modes, raw input and the writer until true-returning callbacks and the close tail settle", async () => {
    const output = new DelayedOutput();
    const input = new FakeInput();
    const terminal = createStdioTerminal({
      input,
      output,
      screenMode: "split-footer",
      modes: { cursor: true },
    });
    expect(terminal.handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    const callbacks: string[] = [];
    output.write("captured", () => {
      callbacks.push("captured");
      output.write("callback-tail", () => callbacks.push("tail"));
    });
    const frame = terminal.sink.write(textBytes("frame"), 0);
    const closing = terminal.handle.close(CLOSE_PLAN);
    expect(output.writes).toHaveLength(1);
    expect(input.rawCalls).toEqual([true]);
    await output.settle(); // opening mode
    expect(output.writes).toHaveLength(2);
    expect(callbacks).toEqual([]);
    await output.settle(); // captured payload
    await Promise.resolve();
    expect(callbacks).toEqual(["captured"]);
    expect(output.writes).toHaveLength(3);
    await output.settle(); // frame
    await expect(frame).resolves.toMatchObject({ status: "accepted" });
    expect(input.rawCalls).toEqual([true]);
    await output.settle(); // write from captured callback
    await Promise.resolve();
    expect(callbacks).toEqual(["captured", "tail"]);
    expect(Object.hasOwn(output, "write")).toBe(true);
    expect(new TextDecoder().decode(output.writes.at(-1))).toBe(
      "\u001b[0m\u001b[?6l\u001b[r\u001b[40;1H\r\n",
    );
    await output.settle(); // neutral state
    expect(new TextDecoder().decode(output.writes.at(-1))).toBe("\u001b[?25h");
    expect(Object.hasOwn(output, "write")).toBe(true);
    await output.settle(); // cursor restoration
    expect(Object.hasOwn(output, "write")).toBe(false);
    expect(input.rawCalls).toEqual([true, false]);
    await expect(closing).resolves.toMatchObject({ outcome: "closed" });
  });

  it.each([
    [
      "drain-first",
      (output: DelayedOutput): Promise<void> => {
        output.emit("drain");
        return Promise.resolve();
      },
      (output: DelayedOutput): Promise<void> => output.settle(),
    ],
    [
      "callback-first",
      (output: DelayedOutput): Promise<void> => output.settle(),
      (output: DelayedOutput): Promise<void> => {
        output.emit("drain");
        return Promise.resolve();
      },
    ],
  ] as const)(
    "requires both settlement and capacity for false writes: %s",
    async (_order, first, second) => {
      const output = new DelayedOutput();
      output.blockWrites = true;
      const terminal = createStdioTerminal({
        input: new FakeInput(),
        output,
        screenMode: "split-footer",
      });
      expect(terminal.handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
      const frame = terminal.sink.write(textBytes("frame"), 0);
      const closing = terminal.handle.close(CLOSE_PLAN);
      await first(output);
      expect(output.writes).toHaveLength(1);
      expect(Object.hasOwn(output, "write")).toBe(true);
      output.blockWrites = false;
      await second(output);
      await expect(frame).resolves.toMatchObject({ status: "accepted" });
      expect(output.writes).toHaveLength(2);
      expect(Object.hasOwn(output, "write")).toBe(true);
      await output.settle();
      expect(Object.hasOwn(output, "write")).toBe(false);
      await expect(closing).resolves.toMatchObject({ outcome: "closed" });
    },
  );

  it.each([
    [
      "callback",
      (output: DelayedOutput, _error: Error): void => {
        output.emit("drain");
      },
    ],
    [
      "error",
      (output: DelayedOutput, error: Error): void => {
        output.emit("error", error);
      },
    ],
    [
      "close",
      (output: DelayedOutput, _error: Error): void => {
        output.emit("close");
      },
    ],
  ] as const)("serializes delayed true-returning write failure: %s", async (_failure, trigger) => {
    const output = new DelayedOutput();
    const input = new FakeInput();
    const terminal = createStdioTerminal({ input, output, screenMode: "split-footer" });
    expect(terminal.handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    let callbackError: Error | undefined;
    output.write("captured", (error?: Error) => {
      callbackError = error;
    });
    const frame = terminal.sink.write(textBytes("never-dispatched"), 0);
    const rejected = Promise.resolve(frame).catch((error: unknown): unknown => error);
    const closing = terminal.handle.close(CLOSE_PLAN);
    const error = new Error("asynchronous write failed");
    trigger(output, error);
    expect(Object.hasOwn(output, "write")).toBe(true);
    expect(callbackError).toBeUndefined();
    expect(input.rawCalls).toEqual([true]);
    await output.settle(error);
    expect(await rejected).toBeInstanceOf(Error);
    expect(callbackError).toBeInstanceOf(Error);
    expect(Object.hasOwn(output, "write")).toBe(false);
    expect(output.writes).toHaveLength(1);
    expect(input.rawCalls).toEqual([true, false]);
    await expect(closing).resolves.toMatchObject({ outcome: "uncertain" });
  });

  it("keeps the error listener through a failed callback's subsequent error event", async () => {
    const output = new DelayedOutput();
    const terminal = createStdioTerminal({
      input: new FakeInput(),
      output,
      screenMode: "split-footer",
    });
    expect(terminal.handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    const write = Promise.resolve(terminal.sink.write(textBytes("frame"), 0)).catch(
      (cause: unknown): unknown => cause,
    );
    const closing = terminal.handle.close(CLOSE_PLAN);
    const error = new Error("delayed write error");
    const settlement = output.settle(error);
    expect(Object.hasOwn(output, "write")).toBe(true);
    output.emit("error", error);
    await settlement;
    expect(await write).toBe(error);
    expect(Object.hasOwn(output, "write")).toBe(false);
    await expect(closing).resolves.toMatchObject({ outcome: "uncertain" });
  });

  it("finalizes an incomplete control written by a callback during close", async () => {
    const output = new FakeOutput();
    const terminal = createStdioTerminal({
      input: new FakeInput(),
      output,
      screenMode: "split-footer",
    });
    expect(terminal.handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    let completed = false;
    output.write("payload", () => {
      output.write("\u001b[", () => {
        completed = true;
      });
    });
    const closing = terminal.handle.close(CLOSE_PLAN);
    await Promise.resolve();
    await Promise.resolve();
    expect(completed).toBe(true);
    expect(Object.hasOwn(output, "write")).toBe(false);
    await expect(closing).resolves.toMatchObject({ outcome: "closed" });
  });

  it("binds queued erases and both regions to resized geometry even while closing", async () => {
    const output = new DelayedOutput();
    const terminal = createStdioTerminal({
      input: new FakeInput(),
      output,
      screenMode: "split-footer",
      footerHeight: 3,
    });
    expect(terminal.handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    const first = terminal.sink.write(textBytes("first"), 0);
    output.write("\u001b[2Jcaptured");
    const second = terminal.sink.write(textBytes("\u001b[2Jsecond"), 0);
    const closing = terminal.handle.close(CLOSE_PLAN);
    output.rows = 2;
    output.emit("resize");
    await output.settle();
    await first;
    const captured = new TextDecoder().decode(output.writes.at(-1));
    expect(captured.startsWith("\u001b[1;2r")).toBe(true);
    expect(captured.split("\u001b[2K")).toHaveLength(3);
    await output.settle();
    const framed = new TextDecoder().decode(output.writes.at(-1));
    expect(framed.startsWith("\u001b[1;2r")).toBe(true);
    expect(framed.split("\u001b[2K")).toHaveLength(3);
    await output.settle();
    await second;
    await output.settle();
    expect(Object.hasOwn(output, "write")).toBe(false);
    await expect(closing).resolves.toMatchObject({ outcome: "closed" });
  });

  it("resets SGR before full margins and on final restoration", async () => {
    const output = new FakeOutput();
    const terminal = createStdioTerminal({
      input: new FakeInput(),
      output,
      screenMode: "split-footer",
    });
    expect(terminal.handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    output.write("\u001b[41mcolored");
    await terminal.sink.write(textBytes("\u001b[32mframe"), 0);
    for (const bytes of output.writes) {
      expect(new TextDecoder().decode(bytes).endsWith("\u001b[0m\u001b[?6l\u001b[r")).toBe(true);
    }
    expect(terminal.handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(new TextDecoder().decode(output.writes.at(-1))).toBe(
      "\u001b[0m\u001b[?6l\u001b[r\u001b[40;1H\r\n",
    );
  });

  it("counts callback-free retained writes and releases capacity after settlement", () => {
    const output = new FakeOutput();
    const terminal = createStdioTerminal({
      input: new FakeInput(),
      output,
      screenMode: "split-footer",
    });
    expect(terminal.handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    for (let index = 0; index < 1_024; index += 1) output.write("x");
    expect(() => output.write("x")).toThrow("write limit");
    expect(terminal.handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(new TextDecoder().decode(output.writes[0])).toContain("x".repeat(1_024));
  });

  it.each([
    ["input", false, true, OPEN_PLAN],
    ["output", true, false, OPEN_PLAN],
    ["plain", true, true, PLAIN_OPEN_PLAN],
  ] as const)(
    "refuses split-footer before acquisition for %s",
    (_boundary, inputIsTTY, outputIsTTY, plan) => {
      const input = new FakeInput();
      const output = new FakeOutput();
      input.isTTY = inputIsTTY;
      output.isTTY = outputIsTTY;
      const terminal = createStdioTerminal({ input, output, screenMode: "split-footer" });
      expect(terminal.handle.open(plan)).toMatchObject({ outcome: "refused" });
      expect(output.writes).toEqual([]);
      expect(input.rawCalls).toEqual([]);
      expect(Object.hasOwn(output, "write")).toBe(false);
    },
  );

  it("fails closed for redirected output even when modes are requested", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    output.isTTY = false;
    const handle = createStdioTerminalHandle({
      input,
      output,
      modes: { alternateScreen: true, bracketedPaste: true, cursor: true, mouse: true },
      rawMode: true,
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(output.writes).toEqual([]);
    expect(input.rawCalls).toEqual([]);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(output.writes).toEqual([]);
    expect(input.rawCalls).toEqual([]);
  });

  it("fails closed for a proxied redirected output", () => {
    const input = new FakeInput();
    const target = new FakeOutput();
    target.isTTY = false;
    const output = new Proxy(target, {
      get: (value, property, receiver): unknown => Reflect.get(value, property, receiver),
    });
    const handle = createStdioTerminalHandle({
      input,
      output,
      modes: { alternateScreen: true, bracketedPaste: true, cursor: true, mouse: true },
      rawMode: true,
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(target.writes).toEqual([]);
    expect(input.rawCalls).toEqual([]);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("fails closed for redirected input even when output is a TTY", () => {
    const input = new FakeInput();
    input.isTTY = false;
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({
      input,
      output,
      modes: { alternateScreen: true, bracketedPaste: true, cursor: true, mouse: true },
      rawMode: true,
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(output.writes).toEqual([]);
    expect(input.rawCalls).toEqual([]);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(output.writes).toEqual([]);
    expect(input.rawCalls).toEqual([]);
  });

  it("fails closed for malformed TTY and raw-mode hints", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const options = {
      input,
      inputIsTTY: true,
      modes: { mouse: true },
      output,
      outputIsTTY: true,
      rawMode: true,
    };
    Reflect.set(options, "inputIsTTY", "true");
    Reflect.set(options, "rawMode", "true");
    const handle = createStdioTerminalHandle(options);

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(output.writes).toEqual([]);
    expect(input.rawCalls).toEqual([]);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("refuses a route when output fails while enabling terminal modes", () => {
    const input = new FakeInput();
    const output = new OpeningErrorOutput();
    const handle = createStdioTerminalHandle({ input, output, modes: { mouse: true } });

    expect(handle.open(OPEN_PLAN)).toEqual({
      outcome: "refused",
      reason: "stdio terminal cleanup failed: open: stdio output failed",
    });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(input.rawCalls).toEqual([]);
    expect(output.writes).toEqual([
      textBytes("\u001b[?1000h\u001b[?1002h\u001b[?1003h\u001b[?1006h"),
      textBytes("\u001b[?1006l\u001b[?1003l\u001b[?1002l\u001b[?1000l"),
    ]);
  });

  it("keeps a plain route control-free even when streams are TTYs", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({
      input,
      output,
      modes: { alternateScreen: true, bracketedPaste: true, cursor: true, mouse: true },
      rawMode: true,
    });

    expect(handle.open(PLAIN_OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(output.writes).toEqual([]);
    expect(input.rawCalls).toEqual([]);
    expect(handle.close(PLAIN_CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(output.writes).toEqual([]);
    expect(input.rawCalls).toEqual([]);
  });

  it("restores modes and raw input when listener detachment fails", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, modes: { mouse: true } });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    input.removeFailures.add("data");

    const close = handle.close(CLOSE_PLAN);

    expect(close).toMatchObject({ outcome: "uncertain" });
    expect(close).toHaveProperty("reason", expect.stringContaining("detach:"));
    expect(input.pauseCalls).toBe(1);
    expect(input.rawCalls).toEqual([true, false]);
    expect(output.writes).toHaveLength(2);
    expect(input.removeAttempts).toHaveLength(4);
  });

  it("restores modes and raw input when pausing fails", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, modes: { mouse: true } });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    input.failPause = true;

    const close = handle.close(CLOSE_PLAN);

    expect(close).toMatchObject({ outcome: "uncertain" });
    expect(close).toHaveProperty("reason", expect.stringContaining("pause:"));
    expect(input.pauseCalls).toBe(1);
    expect(input.rawCalls).toEqual([true, false]);
    expect(output.writes).toHaveLength(2);
    expect(input.listenerCount("data")).toBe(0);
  });

  it("restores raw input when mode disable fails", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, modes: { mouse: true } });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    output.failWrites = true;

    const close = handle.close(CLOSE_PLAN);

    expect(close).toMatchObject({ outcome: "uncertain" });
    expect(close).toHaveProperty("reason", expect.stringContaining("mode:"));
    expect(input.pauseCalls).toBe(1);
    expect(input.rawCalls).toEqual([true, false]);
    expect(input.listenerCount("data")).toBe(0);
  });

  it("detaches listeners when raw-mode restoration fails", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, modes: { mouse: true } });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    input.failRawRestore = true;

    const close = handle.close(CLOSE_PLAN);

    expect(close).toMatchObject({ outcome: "uncertain" });
    expect(close).toHaveProperty("reason", expect.stringContaining("raw:"));
    expect(input.pauseCalls).toBe(1);
    expect(input.rawCalls).toEqual([true, false]);
    expect(output.writes).toHaveLength(2);
    expect(input.listenerCount("data")).toBe(0);
  });

  it("retries an uncertain cleanup after a transient raw-mode failure", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, modes: { mouse: true } });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    input.failRawRestore = true;
    expect(handle.close(CLOSE_PLAN)).toMatchObject({ outcome: "uncertain" });

    input.failRawRestore = false;
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(input.rawCalls).toEqual([true, false, false]);
  });

  it("does not reuse a handle after a failed open", () => {
    const input = new FakeInput();
    input.failResume = true;
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, modes: { mouse: true } });

    expect(handle.open(OPEN_PLAN)).toMatchObject({ outcome: "refused" });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(handle.open(OPEN_PLAN)).toEqual({
      outcome: "refused",
      reason: "stdio terminal handle is not new",
    });
    expect(output.writes).toHaveLength(2);
  });

  it("combines cleanup failures without allowing an unbounded reason", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({
      input,
      output,
      modes: { bracketedPaste: true, mouse: true },
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    input.removeFailures.add("data");
    input.failPause = true;
    input.failRawRestore = true;
    output.failWrites = true;

    const close = handle.close(CLOSE_PLAN);

    expect(close).toHaveProperty("outcome", "uncertain");
    expect(close).toHaveProperty("reason", expect.stringMatching(/^.{0,512}$/));
    expect(close).toHaveProperty(
      "reason",
      expect.stringMatching(/^stdio terminal cleanup failed: detach:.*pause:.*mode:.*raw:/),
    );
    expect(input.pauseCalls).toBe(1);
    expect(input.rawCalls).toEqual([true, false]);
    expect(input.removeAttempts).toHaveLength(4);
  });

  it("returns EOF and settles a pending read during deterministic cleanup", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, rawMode: false });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    const eofRead = handle.read();
    input.emit("end");
    await expect(eofRead).resolves.toEqual({ outcome: "eof" });
    await expect(handle.read()).resolves.toEqual({ outcome: "eof" });

    const pendingInput = new FakeInput();
    const pendingHandle = createStdioTerminalHandle({
      input: pendingInput,
      output: new FakeOutput(),
      rawMode: false,
    });
    expect(pendingHandle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    const pendingRead = pendingHandle.read();
    expect(pendingHandle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    await expect(pendingRead).resolves.toEqual({
      outcome: "unavailable",
      reason: "stdio terminal handle is closed",
    });
    expect(pendingHandle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("restores owned modes when a PTY closes like a suspend or detach", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({
      input,
      output,
      modes: { alternateScreen: true, bracketedPaste: true, cursor: true, mouse: true },
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    const pendingRead = handle.read();
    input.emit("close");
    await expect(pendingRead).resolves.toEqual({ outcome: "eof" });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(input.rawCalls).toEqual([true, false]);
    expect(output.writes[0]).toEqual(
      textBytes(
        "\u001b[?1049h\u001b[?25l\u001b[?1000h\u001b[?1002h\u001b[?1003h\u001b[?1006h\u001b[?2004h",
      ),
    );
    expect(concatTestBytes(output.writes.slice(1))).toEqual(
      textBytes(
        "\u001b[?2004l\u001b[?1006l\u001b[?1003l\u001b[?1002l\u001b[?1000l\u001b[?25h\u001b[?1049l",
      ),
    );
  });

  it("drops injected reads after cleanup has started", async () => {
    const handle = createStdioTerminalHandle({
      input: new FakeInput(),
      output: new FakeOutput(),
      rawMode: false,
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    handle.enqueue({ outcome: "input", input: Uint8Array.of(0x61) });

    await expect(handle.read()).resolves.toEqual({
      outcome: "unavailable",
      reason: "stdio terminal handle is closed",
    });
  });

  it("keeps every read of a burst that arrives while the app is busy", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, rawMode: false });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    // Held keys and pointer reports during one slow frame: far more reads than one frame's worth.
    const burst = Uint8Array.from({ length: 2000 }, (_, index) => 0x61 + (index % 26));
    for (const byte of burst) input.emit("data", Uint8Array.from([byte]));

    const received = await readInputBytes(handle, burst.byteLength);
    expect(received).toEqual([...burst]);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("ignores data that arrives after EOF", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, rawMode: false });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    input.emit("end");
    input.emit("data", Uint8Array.from([0x61]));

    await expect(handle.read()).resolves.toEqual({ outcome: "eof" });
    await expect(handle.read()).resolves.toEqual({ outcome: "eof" });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("turns an output failure into a terminal-unavailable read and tears down listeners", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, modes: { mouse: true } });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    const pendingRead = handle.read();
    output.emit("error", new Error("broken pipe"));

    await expect(pendingRead).resolves.toEqual({
      outcome: "unavailable",
      reason: "stdio output failed",
    });
    expect(input.rawCalls).toEqual([true, false]);
    expect(output.writes).toHaveLength(2);
    await expect(handle.read()).resolves.toEqual({
      outcome: "unavailable",
      reason: "stdio output failed",
    });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(output.listenerCount("error")).toBe(0);
    expect(output.listenerCount("close")).toBe(0);
    expect(output.writes).toHaveLength(2);
  });

  it("turns an output close into a terminal-unavailable read", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, rawMode: false });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    const pendingRead = handle.read();
    output.emit("close");

    await expect(pendingRead).resolves.toEqual({
      outcome: "unavailable",
      reason: "stdio output closed",
    });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("restores raw mode after SIGINT and keeps a second close side-effect free", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const signals = new FakeSignalSource();
    const handle = createStdioTerminalHandle({
      input,
      output,
      modes: { mouse: true },
      signalSource: signals,
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(signals.listenerCount()).toBe(1);
    signals.emit();

    await expect(handle.read()).resolves.toEqual({
      outcome: "unavailable",
      reason: "stdio interrupted",
    });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(signals.listenerCount()).toBe(0);
    expect(input.rawCalls).toEqual([true, false]);
    expect(output.writes).toHaveLength(2);

    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(input.rawCalls).toEqual([true, false]);
    expect(output.writes).toHaveLength(2);
  });

  it("restores raw mode for an explicitly supported non-interrupt signal", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const signals = new FakeSignalSource();
    const handle = createStdioTerminalHandle({
      input,
      output,
      rawMode: true,
      signalSource: signals,
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    signals.emit("SIGHUP");

    await expect(handle.read()).resolves.toEqual({
      outcome: "unavailable",
      reason: "stdio interrupted",
    });
    expect(input.rawCalls).toEqual([true, false]);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(signals.listenerCount()).toBe(0);
  });

  it("does not install a process SIGINT listener without explicit ownership", () => {
    const listenerCount = process.listenerCount("SIGINT");
    const handle = createStdioTerminalHandle({
      input: new FakeInput(),
      output: new FakeOutput(),
      rawMode: false,
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(process.listenerCount("SIGINT")).toBe(listenerCount);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(process.listenerCount("SIGINT")).toBe(listenerCount);
  });

  it("removes an opt-in signal listener after a later open failure", () => {
    const signals = new FakeSignalSource();
    const output = new FakeOutput();
    output.failWrites = true;
    const handle = createStdioTerminalHandle({
      input: new FakeInput(),
      output,
      modes: { mouse: true },
      rawMode: false,
      signalSource: signals,
    });

    expect(handle.open(OPEN_PLAN)).toMatchObject({ outcome: "refused" });
    expect(signals.listenerCount()).toBe(0);
    output.failWrites = false;
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("retries an opt-in signal detach after a transient cleanup failure", () => {
    const signals = new FakeSignalSource();
    const handle = createStdioTerminalHandle({
      input: new FakeInput(),
      output: new FakeOutput(),
      rawMode: false,
      signalSource: signals,
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    signals.failRemove = true;
    expect(handle.close(CLOSE_PLAN)).toMatchObject({ outcome: "uncertain" });
    expect(signals.listenerCount()).toBe(1);

    signals.failRemove = false;
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(signals.listenerCount()).toBe(0);
  });

  it("cleans up every opt-in signal listener from concurrent handles", () => {
    const signals = new FakeSignalSource();
    const firstInput = new FakeInput();
    const secondInput = new FakeInput();
    const first = createStdioTerminalHandle({
      input: firstInput,
      output: new FakeOutput(),
      rawMode: false,
      signalSource: signals,
    });
    const second = createStdioTerminalHandle({
      input: secondInput,
      output: new FakeOutput(),
      rawMode: false,
      signalSource: signals,
    });

    expect(first.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(second.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(signals.listenerCount()).toBe(2);

    expect(first.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(signals.listenerCount()).toBe(1);
    expect(second.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(signals.listenerCount()).toBe(0);
    expect(firstInput.listenerCount("data")).toBe(0);
    expect(secondInput.listenerCount("data")).toBe(0);
  });

  it("writes only through the injected stdout and waits for backpressure", async () => {
    const output = new FakeOutput();
    const terminal = createStdioTerminal({ input: new FakeInput(), output });
    const bytes = Uint8Array.from([1, 2, 3]);

    expect(terminal.sink).toBe(terminal.handle.sink);
    expect(terminal.sink.write(bytes, 1)).toEqual({ status: "accepted", acceptedBytes: 2 });
    expect(output.writes).toEqual([Uint8Array.from([2, 3])]);

    output.blockWrites = true;
    const blocked = createStdioWriter(output).write(bytes, 0);
    expect(blocked).toBeInstanceOf(Promise);
    output.emit("drain");
    await expect(blocked).resolves.toEqual({ status: "accepted", acceptedBytes: 3 });
    expect(output.writes).toEqual([Uint8Array.from([2, 3]), bytes]);
  });

  it("removes backpressure listeners after repeated accepted writes", () => {
    const output = new FakeOutput();
    const writer = createStdioWriter(output);

    for (let index = 0; index < 32; index += 1) {
      expect(writer.write(Uint8Array.of(index), 0)).toEqual({
        status: "accepted",
        acceptedBytes: 1,
      });
    }

    expect(output.listenerCount("drain")).toBe(0);
    expect(output.listenerCount("error")).toBe(0);
    expect(output.listenerCount("close")).toBe(0);
  });

  it("settles when stdout emits drain synchronously during a blocked write", async () => {
    const output = new FakeOutput();
    output.blockWrites = true;
    output.emitDrainDuringWrite = true;

    await expect(createStdioWriter(output).write(Uint8Array.of(1, 2, 3), 0)).resolves.toEqual({
      status: "accepted",
      acceptedBytes: 3,
    });
    expect(output.listenerCount("drain")).toBe(0);
  });

  it("propagates an error emitted synchronously by an accepted EventEmitter write", () => {
    const output = new SynchronousErrorOutput();

    expect(() => createStdioWriter(output).write(Uint8Array.of(1, 2, 3), 0)).toThrow(
      output.failure,
    );
    expect(output.listenerCount("drain")).toBe(0);
    expect(output.listenerCount("error")).toBe(0);
    expect(output.listenerCount("close")).toBe(0);
  });
});

describe("region-safe output UTF-8", () => {
  const decoder = new TextDecoder("utf-8", { fatal: true });

  it("preserves valid scalar boundary values for every chunk split", () => {
    const samples = [
      { bytes: Uint8Array.of(0xc2, 0xa0), text: "\u00a0" },
      { bytes: Uint8Array.of(0xdf, 0xbf), text: "\u07ff" },
      { bytes: Uint8Array.of(0xe0, 0xa0, 0x80), text: "\u0800" },
      { bytes: Uint8Array.of(0xed, 0x9f, 0xbf), text: "\ud7ff" },
      { bytes: Uint8Array.of(0xee, 0x80, 0x80), text: "\ue000" },
      { bytes: Uint8Array.of(0xef, 0xbf, 0xbf), text: "\uffff" },
      { bytes: Uint8Array.of(0xf0, 0x90, 0x80, 0x80), text: "\u{10000}" },
      { bytes: Uint8Array.of(0xf4, 0x8f, 0xbf, 0xbf), text: "\u{10ffff}" },
    ];

    for (const { bytes, text } of samples) {
      for (let splitAt = 0; splitAt <= bytes.byteLength; splitAt += 1) {
        const output = transformAtSplit(bytes, splitAt);
        expect(decoder.decode(output)).toBe(text);
        expect(output).toEqual(bytes);
      }
    }
  });

  it("continues filtering bare and UTF-8 encoded C1 controls", () => {
    for (const bytes of [Uint8Array.of(0x9b), Uint8Array.of(0xc2, 0x9b)]) {
      for (let splitAt = 0; splitAt <= bytes.byteLength; splitAt += 1) {
        expect(transformAtSplit(bytes, splitAt)).toEqual(new Uint8Array());
      }
    }
  });

  it("replaces malformed scalars and invalid leading bytes at every chunk split", () => {
    const malformed = [
      Uint8Array.of(0xe0, 0x80, 0x9b),
      Uint8Array.of(0xed, 0xa0, 0x80),
      Uint8Array.of(0xf4, 0x90, 0x80, 0x80),
      Uint8Array.of(0xff),
      Uint8Array.of(0xa0),
    ];
    const replacement = textBytes("\ufffd");

    for (const bytes of malformed) {
      for (let splitAt = 0; splitAt <= bytes.byteLength; splitAt += 1) {
        const output = transformAtSplit(bytes, splitAt);
        expect(decoder.decode(output)).toBe("\ufffd");
        expect(output).toEqual(replacement);
      }
    }
  });

  it("keeps malformed continuation runs out of C1 parsing across every split and bytewise chunk", () => {
    const malformedPrefixes = [
      Uint8Array.of(0xc0, 0x80),
      Uint8Array.of(0xc1, 0x80),
      Uint8Array.of(0xf5, 0x80, 0x80, 0x80),
      Uint8Array.of(0xff, 0x80, 0x80, 0x80),
      Uint8Array.of(0xe0, 0x80, 0x80),
      Uint8Array.of(0xa0),
    ];
    const cases = malformedPrefixes.flatMap((prefix) => [
      {
        bytes: concatTestBytes([prefix, Uint8Array.of(0x9b), textBytes("31mX")]),
        expected: "\ufffd31mX",
      },
      {
        bytes: concatTestBytes([
          prefix,
          Uint8Array.of(0x9d),
          textBytes("text"),
          Uint8Array.of(0x07, 0x58),
        ]),
        expected: "\ufffdtextX",
      },
    ]);

    expect(cases).toHaveLength(12);

    for (const { bytes, expected } of cases) {
      for (let splitAt = 0; splitAt <= bytes.byteLength; splitAt += 1) {
        expect(decoder.decode(transformAtSplit(bytes, splitAt))).toBe(expected);
      }
      expect(decoder.decode(transformBytewise(bytes))).toBe(expected);
    }
  });

  const expectStandaloneC1CsiAfterReset = (parser: RegionSafeOutput): void => {
    const c1Csi = Uint8Array.of(0x9b, 0x33, 0x31, 0x6d);
    expect(parser.settled).toBe(true);
    expect(decoder.decode(parser.transform(c1Csi, null, c1Csi.byteLength + 1))).toBe("\u001b[31m");
    expect(parser.finish(c1Csi.byteLength)).toEqual(new Uint8Array());
  };

  it("clears rejected-lead tail context on finish", () => {
    const replacement = textBytes("\ufffd");
    const parser = new RegionSafeOutput();
    expect(parser.transform(Uint8Array.of(0xc0), null, replacement.byteLength)).toEqual(
      replacement,
    );
    expect(parser.finish(replacement.byteLength)).toEqual(new Uint8Array());
    expectStandaloneC1CsiAfterReset(parser);
  });

  it("clears rejected-lead tail context on discard", () => {
    const replacement = textBytes("\ufffd");
    const parser = new RegionSafeOutput();
    expect(parser.transform(Uint8Array.of(0xc0), null, replacement.byteLength)).toEqual(
      replacement,
    );
    parser.discard();
    expectStandaloneC1CsiAfterReset(parser);
  });

  it("clears rejected-lead tail context on output overflow", () => {
    const replacement = textBytes("\ufffd");
    const parser = new RegionSafeOutput();
    expect(() => parser.transform(Uint8Array.of(0xc0, 0x58), null, replacement.byteLength)).toThrow(
      "post-transform byte limit",
    );
    expectStandaloneC1CsiAfterReset(parser);
  });

  it("recovers adjacent text and safe controls without reinterpreting malformed continuations", () => {
    const bytes = concatTestBytes([
      textBytes("before"),
      Uint8Array.of(0xe0, 0x80, 0x9b),
      textBytes("after\u001b[31mcontrol"),
    ]);
    const expected = textBytes("before\ufffdafter\u001b[31mcontrol");

    for (let splitAt = 0; splitAt <= bytes.byteLength; splitAt += 1) {
      const output = transformAtSplit(bytes, splitAt);
      expect(decoder.decode(output)).toBe("before\ufffdafter\u001b[31mcontrol");
      expect(output).toEqual(expected);
    }
  });

  it("keeps finish, discard, and replacement expansion byte-bounded", () => {
    const parser = new RegionSafeOutput();
    const replacement = textBytes("\ufffd");

    expect(parser.transform(Uint8Array.of(0xe2, 0x82), null, 3)).toEqual(new Uint8Array());
    expect(parser.settled).toBe(false);
    expect(parser.finish(replacement.byteLength)).toEqual(replacement);
    expect(parser.settled).toBe(true);

    expect(parser.transform(Uint8Array.of(0xf0, 0x9f), null, 3)).toEqual(new Uint8Array());
    parser.discard();
    expect(parser.settled).toBe(true);
    expect(parser.transform(textBytes("ok"), null, 2)).toEqual(textBytes("ok"));

    expect(parser.transform(Uint8Array.of(0xff), null, replacement.byteLength)).toEqual(
      replacement,
    );
    parser.discard();
    expect(() => parser.transform(Uint8Array.of(0xa0), null, replacement.byteLength - 1)).toThrow(
      "post-transform byte limit",
    );
    expect(parser.settled).toBe(true);
    expect(parser.transform(textBytes("x"), null, 1)).toEqual(textBytes("x"));

    expect(parser.transform(Uint8Array.of(0xe2), null, replacement.byteLength)).toEqual(
      new Uint8Array(),
    );
    expect(() => parser.finish(replacement.byteLength - 1)).toThrow("post-transform byte limit");
    expect(parser.settled).toBe(true);
    expect(parser.transform(textBytes("y"), null, 1)).toEqual(textBytes("y"));
  });
});
