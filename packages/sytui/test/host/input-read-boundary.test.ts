import { describe, expect, it, vi } from "vitest";

import { NodeHostReader } from "../../src/host/host-node-read.ts";
import {
  TerminalInputDecoder,
  SerializedWriter,
  TerminalSession,
  type NodeHostReadReceipt,
  type NodeHostTeardownScheduler,
  type NodeTerminalHandle,
  type NodeTerminalHandleReadResult,
  type WriterSink,
} from "../../src/host/index.ts";

const NEVER = new Promise<void>(() => undefined);

function reader(
  reads: readonly NodeTerminalHandleReadResult[],
  readCancellation: Promise<void> = NEVER,
): {
  readonly host: NodeHostReader;
  readonly session: TerminalSession;
} {
  const parser = new TerminalInputDecoder({ routeGeneration: "1" });
  const sink: WriterSink = {
    write(bytes, offset) {
      return { status: "accepted", acceptedBytes: bytes.byteLength - offset };
    },
    close() {
      return undefined;
    },
  };
  const session = new TerminalSession({
    initialModes: [],
    parser,
    routeGeneration: "1",
    writer: new SerializedWriter(sink),
  });
  const pending = [...reads];
  const handle: NodeTerminalHandle = {
    open: () => ({ outcome: "opened" }),
    read: () => pending.shift() ?? { outcome: "eof" },
    close: () => ({ outcome: "closed" }),
  };
  const scheduler: NodeHostTeardownScheduler = {
    schedule: () => ({ expired: NEVER, cancel: () => undefined }),
  };
  const host = new NodeHostReader({
    handle,
    onLateIssue: () => undefined,
    readCancellation,
    readClock: () => 1,
    scheduler,
    session,
    state: () => "active",
    teardownTimeoutMs: 100,
  });
  return { host, session };
}

describe("SyTUI classic input read boundary", () => {
  it("leaves nothing on the close signal for a read that came back", async () => {
    const closing = new Promise<void>(() => undefined);
    const waits = vi.spyOn(closing, "then");
    const typed = Array.from({ length: 20 }, () => ({
      outcome: "input" as const,
      input: Uint8Array.of(0x61),
    }));
    const fixture = reader(typed, closing);
    await fixture.session.open();
    for (const _ of typed) expect((await fixture.host.read()).outcome).toBe("events");
    expect(waits).toHaveBeenCalledTimes(1);
    await fixture.session.close();
  });

  it("returns what was read when the host closes at the same moment", async () => {
    const fixture = reader([{ outcome: "input", input: Uint8Array.of(0x61) }], Promise.resolve());
    await fixture.session.open();
    expect((await fixture.host.read()).outcome).toBe("events");
    await fixture.session.close();
  });

  it("returns one receipt for a split Escape-prefixed control byte", async () => {
    const fixture = reader([
      { outcome: "input", input: Uint8Array.of(0x1b) },
      { outcome: "input", input: Uint8Array.of(0x0e) },
      { outcome: "eof" },
    ]);
    await fixture.session.open();

    const receipt: NodeHostReadReceipt = await fixture.host.read();
    expect(receipt).toEqual({
      outcome: "events",
      events: [
        expect.objectContaining({
          type: "key",
          key: "n",
          modifiers: ["alt", "ctrl"],
          routeGeneration: "1",
        }),
      ],
      error: null,
    });
    await expect(fixture.host.read()).resolves.toMatchObject({
      outcome: "eof",
      events: [{ type: "eof", routeGeneration: "1" }],
    });
    await fixture.session.close();
  });
});
