import { describe, expect, it } from "vitest";

import type { NativeSessionHandle } from "../src/host/index.ts";
import {
  drainNativeFacadeOutput,
  NativeOutputCompletionQueue,
} from "../src/native-facade-output.ts";

const NATIVE_ANSI = Uint8Array.from([
  0x1b, 0x5b, 0x30, 0x3b, 0x33, 0x38, 0x3b, 0x32, 0x3b, 0x31, 0x32, 0x38, 0x3b, 0x30, 0x3b, 0x30,
  0x6d, 0x72, 0x65, 0x64,
]);

describe("native facade output", () => {
  it("forwards native ANSI bytes without TypeScript rewriting", async () => {
    const session = nativeSession(() => NATIVE_ANSI);
    const writes: Uint8Array[] = [];

    await drainNativeFacadeOutput({
      onOutput: (bytes) => {
        writes.push(bytes);
        return nativeReceipt(bytes);
      },
      outputSequence: 0,
      session,
      setOutputSequence: () => undefined,
    });

    expect(writes).toHaveLength(1);
    expect(writes[0]).toBe(NATIVE_ANSI);
  });

  it("settles queued applied watermarks before the later output watermark", () => {
    const queue = new NativeOutputCompletionQueue();
    const first = { transaction: "1", frame: "frame-1", rootEpoch: "1" };
    const second = { transaction: "2", frame: "frame-2", rootEpoch: "1" };
    const settled: string[] = [];

    queue.remember(first);
    queue.settle(second, (watermark) => settled.push(watermark.transaction));

    expect(settled).toEqual(["1", "2"]);
  });
});

function nativeSession(drain: () => Uint8Array): NativeSessionHandle {
  let pending = true;
  return {
    close: () => undefined,
    commit: () => ({ accepted: true, queued: 0, transaction: "1", woke: false }),
    diagnostics: () => ({
      disposed: false,
      lastFrameRevision: null,
      frameWarnings: [],
      pendingEvents: 0,
      pendingInputEvents: 0,
      pendingOutputBytes: 0,
      wakeCount: 0,
    }),
    dispose: () => undefined,
    drainEvents: () => [],
    drainInputEvents: () => new Uint8Array(),
    drainOutput: () => {
      pending = false;
      return drain();
    },
    feedInput: () => 0,
    isDisposed: () => false,
    lastFrameRevision: () => null,
    pendingEvents: () => 0,
    pendingInputEvents: () => 0,
    pendingOutput: () => (pending ? 1 : 0),
    resize: () => ({ columns: 80, rows: 24, sequence: "1", woke: false }),
    setWakeHandler: () => undefined,
    wakeCount: () => 0,
  };
}

function nativeReceipt(bytes: Uint8Array) {
  return {
    probeError: null,
    probeReadiness: "not-requested" as const,
    session: {
      transactionId: "native-1",
      targetFrameId: "native-1",
      outcome: "completed" as const,
      acceptedByteOffset: bytes.byteLength,
      baselineFrameId: "native-1",
      recoveryState: "none" as const,
      state: "active" as const,
      writer: {
        transactionId: "native-1",
        outcome: "completed" as const,
        acceptedByteOffset: bytes.byteLength,
        writerState: "idle" as const,
        error: null,
      },
    },
  };
}
