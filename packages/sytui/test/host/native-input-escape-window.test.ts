import { describe, expect, it } from "vitest";

import { NodeHostReader } from "../../src/host/host-node-read.ts";
import { StdioInputFraming } from "../../src/host/stdio-framing.ts";
import {
  SerializedWriter,
  TerminalInputDecoder,
  TerminalSession,
  type WriterSink,
} from "../../src/host/index.ts";

const NEVER = new Promise<void>(() => undefined);

function sink(): WriterSink {
  return {
    write: (bytes, offset) => ({ status: "accepted", acceptedBytes: bytes.byteLength - offset }),
    close: () => undefined,
  };
}

/** Escape then Ctrl+C typed while a frame is in flight, read later as one merged read. */
async function feedsForQueuedEscapeThenCtrlC(ctrlCArrivesAtMs: number): Promise<string[]> {
  let now = 1;
  const framing = new StdioInputFraming({ now: () => now });
  framing.acceptChunk(Uint8Array.of(0x1b), "open");
  now = ctrlCArrivesAtMs;
  framing.acceptChunk(Uint8Array.of(0x03), "open");
  now = 400;
  const session = new TerminalSession({
    parser: new TerminalInputDecoder({ routeGeneration: "1" }),
    routeGeneration: "1",
    writer: new SerializedWriter(sink()),
  });
  const host = new NodeHostReader({
    handle: {
      open: () => ({ outcome: "opened" }),
      read: () => framing.read("open"),
      close: () => ({ outcome: "closed" }),
    },
    onLateIssue: () => undefined,
    readCancellation: NEVER,
    readClock: () => now,
    scheduler: { schedule: () => ({ expired: NEVER, cancel: () => undefined }) },
    session,
    state: () => "active",
    teardownTimeoutMs: 100,
  });
  const operations: string[] = [];
  let generation = 0;
  let pending = false;
  host.attachNativeInputIngress({
    feedInput: (bytes) => {
      operations.push(`feed ${Buffer.from(bytes).toString("hex")}`);
      pending = bytes[bytes.byteLength - 1] === 0x1b;
      if (pending) generation += 1;
    },
    pendingDeadline: () => ({
      pending,
      generation: String(generation),
      origin: String(generation),
      timeoutMs: 50,
    }),
    advanceInput: () => {
      operations.push("advance");
      pending = false;
    },
    resize: () => undefined,
  });
  await session.open();
  await host.read();
  host.beginClose();
  return operations;
}

describe("native input Escape window", () => {
  it("times out a queued Escape before a Ctrl+C that arrived after its window", async () => {
    await expect(feedsForQueuedEscapeThenCtrlC(130)).resolves.toEqual([
      "feed 1b",
      "advance",
      "feed 03",
    ]);
  });

  it("keeps a queued Escape and Ctrl+C that arrived within its window together", async () => {
    await expect(feedsForQueuedEscapeThenCtrlC(20)).resolves.toEqual(["feed 1b", "feed 03"]);
  });
});
