import { describe, expect, it } from "vitest";

import { createStdioTerminalHandle } from "../../src/host/stdio.ts";
import { MAX_INPUT_CHUNK_BYTES, MAX_QUEUED_INPUT_BYTES } from "../../src/host/stdio-utils.ts";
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
