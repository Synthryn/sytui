import { describe, expect, it } from "vitest";

import { createStdioTerminalHandle } from "../../src/host/stdio.ts";
import { MAX_INPUT_CHUNK_BYTES, MAX_QUEUED_INPUT_BYTES } from "../../src/host/stdio-utils.ts";
import { createHarness } from "./host-node-harness.ts";
import {
  CLOSE_PLAN,
  FakeInput,
  FakeOutput,
  OPEN_PLAN,
  requireInputBytes,
} from "./stdio-support.ts";

/** What a terminal still has to say: it sends only while it is read. */
class Typing {
  readonly input = new FakeInput();
  #chunks = 0;

  push(chunks: number): void {
    this.#chunks += chunks;
  }

  send(chunk: Uint8Array | string): number {
    while (this.#chunks > 0 && !this.input.paused) {
      this.#chunks -= 1;
      this.input.emit("data", chunk);
    }
    return this.#chunks;
  }
}

const CHUNK = new Uint8Array(MAX_INPUT_CHUNK_BYTES).fill(0x61);

describe("stdio input of a busy app", () => {
  it("is read on once the app caught up with a paste larger than the queue", async () => {
    const typing = new Typing();
    const handle = createStdioTerminalHandle({
      input: typing.input,
      output: new FakeOutput(),
      rawMode: false,
    });
    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    const total = MAX_QUEUED_INPUT_BYTES * 3;
    typing.push(total / MAX_INPUT_CHUNK_BYTES);
    expect(typing.send(CHUNK)).toBeGreaterThan(0);

    for (let received = 0; received < total; typing.send(CHUNK)) {
      received += requireInputBytes(await handle.read()).byteLength;
    }
    expect(typing.input.paused).toBe(false);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("is counted and timed while it waits, and says when the terminal is not read on", async () => {
    const typing = new Typing();
    let now = 0;
    const handle = createStdioTerminalHandle({
      input: typing.input,
      output: new FakeOutput(),
      rawMode: false,
      clock: { now: () => (now += 10) },
    });
    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(handle.waitingInput()).toEqual({ bytes: 0, since: null, held: false });
    typing.input.emit("data", "abc");
    typing.input.emit("data", "de");
    expect(handle.waitingInput()).toEqual({ bytes: 5, since: 10, held: false });

    typing.push(MAX_QUEUED_INPUT_BYTES / MAX_INPUT_CHUNK_BYTES);
    typing.send(CHUNK);
    expect(handle.waitingInput()).toMatchObject({ since: 10, held: true });
    while (handle.waitingInput().bytes > 0) await handle.read();
    expect(handle.waitingInput()).toEqual({ bytes: 0, since: null, held: false });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("lets the app catch up while it is held, as a Ctrl+C that is read would", async () => {
    const typing = new Typing();
    const handle = createStdioTerminalHandle({
      input: typing.input,
      output: new FakeOutput(),
      rawMode: false,
    });
    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    typing.push(1);
    typing.send(CHUNK);
    expect(handle.interruptWaiting()).toBe(false);

    typing.push((MAX_QUEUED_INPUT_BYTES * 2) / MAX_INPUT_CHUNK_BYTES);
    typing.send(CHUNK);
    expect(handle.interruptWaiting()).toBe(true);

    while (typing.input.paused) await handle.read();
    expect(handle.interruptWaiting()).toBe(false);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("lets a frame through four times a second while it is held, unless a Ctrl+C waits", () => {
    let now = 0;
    const typing = new Typing();
    const handle = createStdioTerminalHandle({
      clock: { now: () => now },
      input: typing.input,
      output: new FakeOutput(),
      rawMode: false,
    });
    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    typing.push((MAX_QUEUED_INPUT_BYTES * 2) / MAX_INPUT_CHUNK_BYTES);
    typing.send(CHUNK);
    handle.frameDrawn();
    now = 249;
    expect(handle.interruptWaiting()).toBe(true);
    now = 250;
    expect(handle.interruptWaiting()).toBe(false);
    handle.frameDrawn();
    expect(handle.interruptWaiting()).toBe(true);

    now = 500;
    typing.input.emit("data", "\u0003");
    expect(handle.interruptWaiting()).toBe(true);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("is held by the number of keys too", async () => {
    const typing = new Typing();
    const handle = createStdioTerminalHandle({
      input: typing.input,
      output: new FakeOutput(),
      rawMode: false,
    });
    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    typing.push(20_000);
    expect(typing.send("a")).toBeGreaterThan(0);
    await expect(handle.read()).resolves.toMatchObject({ outcome: "input" });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("flows again after the close if it was borrowed while it flowed", () => {
    const typing = new Typing();
    typing.input.paused = false;
    const handle = createStdioTerminalHandle({
      input: typing.input,
      inputOwnership: "borrowed",
      output: new FakeOutput(),
      rawMode: false,
    });
    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    typing.push(64);
    typing.send(CHUNK);
    expect(typing.input.paused).toBe(true);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(typing.input.paused).toBe(false);
  });
});

/** A terminal as Node reads it: one chunk per turn of the event loop. */
function typeByTurns(input: FakeInput, chunk: Uint8Array | string, chunks: number) {
  let left = chunks;
  const turn = (): void => {
    if (left === 0) return;
    left -= 1;
    input.emit("data", chunk);
    setImmediate(turn);
  };
  turn();
  return {
    left: () => left,
    stop: () => {
      left = 0;
    },
  };
}

function openHandle() {
  const input = new FakeInput();
  const handle = createStdioTerminalHandle({ input, output: new FakeOutput(), rawMode: false });
  expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
  return { handle, input };
}

describe("what a busy app reads of a full terminal", () => {
  const WHEEL = "\u001b[<64;10;10M".repeat(300);

  it("is all it has, before the app handles the next of it", async () => {
    const { handle, input } = openHandle();
    const terminal = typeByTurns(input, WHEEL, 8);
    await handle.read();
    expect(terminal.left()).toBe(0);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("is no more than a part if the terminal never ends", async () => {
    const { handle, input } = openHandle();
    const terminal = typeByTurns(input, WHEEL, Number.POSITIVE_INFINITY);
    await expect(handle.read()).resolves.toMatchObject({ outcome: "input" });
    terminal.stop();
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("does not keep a typed key waiting for the next one", async () => {
    const { handle, input } = openHandle();
    const terminal = typeByTurns(input, "a", 8);
    await handle.read();
    expect(terminal.left()).toBe(7);
    terminal.stop();
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("is the next part alone of a text, which the app reads fast enough", async () => {
    const { handle, input } = openHandle();
    const terminal = typeByTurns(input, "word ".repeat(800), 8);
    await handle.read();
    expect(terminal.left()).toBe(7);
    terminal.stop();
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("is nothing once the terminal closes, and the host does not call the read stuck", async () => {
    const input = new FakeInput();
    const handle = createStdioTerminalHandle({ input, output: new FakeOutput(), rawMode: false });
    const reading = Promise.withResolvers<void>();
    const { host } = createHarness({
      handleOpen: () => handle.open(OPEN_PLAN),
      handleRead: () => {
        reading.resolve();
        return handle.read();
      },
      handleClose: () => handle.close(CLOSE_PLAN),
    });
    await host.open();
    const terminal = typeByTurns(input, WHEEL, 8);
    const read = host.read();
    await reading.promise;
    await expect(host.close()).resolves.toMatchObject({ outcome: "closed", issues: [] });
    await expect(read).resolves.toMatchObject({ outcome: "unavailable" });
    terminal.stop();
  });
});
