import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NodeHostReader } from "../../src/host/host-node-read.ts";
import { feedEscapeWindowSegments } from "../../src/host/native-input-parts.ts";
import { settledInput } from "../../src/host/native-input-deadline.ts";
import { inputArrivalRanges } from "../../src/host/stdio-utils.ts";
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

/**
 * Reads `chunks` as an app does that was at work all along, and says what reached the parser. Each
 * chunk comes `afterMs` after the one before it, and the event loop turned meanwhile or did not.
 */
async function feedsFor(
  chunks: readonly string[],
  { afterMs, blocked }: { readonly afterMs: number; readonly blocked: boolean },
): Promise<string[]> {
  const framing = new StdioInputFraming({ now: () => Date.now() });
  const pass = blocked
    ? () => void vi.setSystemTime(Date.now() + afterMs)
    : () => vi.advanceTimersByTimeAsync(afterMs);
  for (const [index, chunk] of chunks.entries()) {
    await (index === 0 ? undefined : pass());
    framing.acceptChunk(Buffer.from(chunk), "open");
  }
  const operations: string[] = [];
  const deadline = { generation: null, atMs: null };
  let held = "";
  const ingress = {
    feedInput: (bytes: Uint8Array) => {
      held += Buffer.from(bytes).toString();
      operations.push(JSON.stringify(Buffer.from(bytes).toString()));
    },
    pendingDeadline: () => ({
      pending: held.endsWith("\u001b"),
      generation: "1",
      origin: "1",
      timeoutMs: 50,
    }),
    resize: () => undefined,
  };
  while (framing.hasQueuedInput) {
    const read = await framing.read("open");
    const input = (read as { readonly input: Uint8Array }).input;
    await feedEscapeWindowSegments(input, inputArrivalRanges(input), Date.now(), {
      admit: (feed) => feed(),
      advance: () => {
        operations.push("Escape");
        held = "";
        return Promise.resolve(undefined);
      },
      canContinue: () => true,
      deadline,
      ingress,
    });
  }
  framing.close();
  return operations;
}

const SPLIT_KEYS = Object.entries({
  arrow: "\u001b[A",
  "Alt and a letter": "\u001ba",
  "a mouse report": "\u001b[<0;3;1M",
  "the start of a paste": "\u001b[200~",
  "a Kitty key": "\u001b[97;5u",
}).flatMap(([name, key]) =>
  Array.from({ length: key.length - 1 }, (_, index) => ({ name, key, at: index + 1 })),
);

describe("a key that arrives in two halves", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it.each(SPLIT_KEYS)("stays one key in a busy app: $name, split at $at", async ({ key, at }) => {
    const fed = await feedsFor([key.slice(0, at), key.slice(at)], { afterMs: 300, blocked: true });
    expect(fed).not.toContain("Escape");
    expect(fed.map((part) => JSON.parse(part) as string).join("")).toBe(key);
  });

  it("stays one key in three parts", async () => {
    const fed = await feedsFor(["\u001b", "[", "A"], { afterMs: 300, blocked: true });
    expect(fed).not.toContain("Escape");
  });

  it.each(["[", "x"])(
    "is an Escape and %j when the terminal was empty between them",
    async (next) => {
      const fed = await feedsFor(["\u001b", next], { afterMs: 200, blocked: false });
      expect(fed).toEqual([JSON.stringify("\u001b"), "Escape", JSON.stringify(next)]);
    },
  );

  it("is looked for only until the app waits for input again", async () => {
    const framing = new StdioInputFraming({ now: () => Date.now() });
    framing.acceptChunk(Buffer.from("\u001b"), "open");
    await framing.read("open");
    expect(vi.getTimerCount()).toBe(1);
    void framing.read("open");
    expect(vi.getTimerCount()).toBe(0);
    framing.close();
  });

  it("leaves a Ctrl+C alone that was read late", async () => {
    const fed = await feedsFor(["\u001b", "\u0003"], { afterMs: 300, blocked: true });
    expect(fed).toEqual([JSON.stringify("\u001b"), "Escape", JSON.stringify("\u0003")]);
  });
});

describe("an Escape wait that ends while the app is late", () => {
  it("takes what the event loop reads next, though the turn it was given is over at once", async () => {
    const read = { outcome: "input", input: Buffer.from("[A") } as const;
    // An immediate runs right after the event loop read the terminal.
    const operation = new Promise<{ kind: string; value: typeof read }>((resolve) => {
      setImmediate(() => resolve({ kind: "fulfilled", value: read }));
    });
    const turn = { expired: Promise.resolve(), cancel: () => undefined };
    await expect(settledInput(operation, () => turn)).resolves.toEqual({
      kind: "fulfilled",
      value: read,
    });
  });
});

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
