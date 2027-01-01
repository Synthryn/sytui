import { describe, expect, it, vi } from "vitest";

import { NodeHostReader } from "../../src/host/host-node-read.ts";
import { admitNativeMessages } from "../../src/host/native-messages.ts";
import { defaultTeardownScheduler } from "../../src/host/terminal-assembly.ts";
import {
  TerminalInputDecoder,
  SerializedWriter,
  TerminalSession,
  type NodeTerminalHandleReadResult,
  type NodeTerminalNativeInputResult,
} from "../../src/host/index.ts";
import { NEVER, deferred, queuedReads, sink } from "./native-input-deadline-support.ts";

function full(): never {
  throw new Error("SYTUI_NAPI_INVALID_STATE: native pending work queue is full");
}

function recovering(): never {
  throw new Error("SYTUI_NAPI_OUTPUT_RECOVERING: native terminal output is desynchronized");
}

describe("native input that native refuses for now", () => {
  it("waits when an Escape's time runs out and when input ends", async () => {
    admitNativeMessages(
      {
        queueFull: "native pending work queue is full",
        residentLimit: "native resident limit",
        incompleteDisposal: "native disposal incomplete",
      },
      "test",
    );
    let state = { pending: false, generation: "0", origin: "1", timeoutMs: 10 };
    let now = 1;
    const session = new TerminalSession({
      parser: new TerminalInputDecoder({ routeGeneration: "1" }),
      routeGeneration: "1",
      writer: new SerializedWriter(sink()),
    });
    const ended = deferred<NodeTerminalHandleReadResult>();
    const host = new NodeHostReader({
      handle: {
        open: () => ({ outcome: "opened" }),
        read: queuedReads(
          [{ outcome: "input", input: Uint8Array.of(0x1b) }, ended.promise],
          Promise.resolve({ outcome: "eof" }),
        ),
        close: () => ({ outcome: "closed" }),
      },
      onLateIssue: () => undefined,
      readCancellation: NEVER,
      readClock: () => now,
      scheduler: defaultTeardownScheduler(),
      session,
      state: () => "active",
      teardownTimeoutMs: 100,
    });
    const escape = { type: "key" as const, key: "escape", modifiers: [], routeGeneration: "1" };
    const advanceInput = vi
      .fn<(generation: string) => Promise<NodeTerminalNativeInputResult>>()
      .mockImplementationOnce(full)
      .mockImplementationOnce(recovering)
      .mockImplementation(() => {
        state = { pending: false, generation: "2", origin: "1", timeoutMs: 10 };
        return Promise.resolve({ events: [escape], receipts: [] });
      });
    const eof = vi
      .fn<() => Promise<NodeTerminalNativeInputResult>>()
      .mockImplementationOnce(recovering)
      .mockResolvedValue({ events: [], receipts: [] });
    host.attachNativeInputIngress({
      feedInput: () => {
        state = { pending: true, generation: "1", origin: "1", timeoutMs: 10 };
      },
      pendingDeadline: () => state,
      advanceInput,
      eof,
      resize: () => undefined,
    });
    await session.open();
    await host.read();
    now = 11;

    await expect(host.read()).resolves.toMatchObject({ outcome: "events", events: [escape] });
    ended.resolve({ outcome: "eof" });
    await expect(host.read()).resolves.toMatchObject({ outcome: "eof", error: null });
    host.beginClose();
    await session.close();
  });
});
