import { describe, expect, it } from "vitest";

import type { NativeMotionValue, NativeSessionHandle } from "../src/index.ts";
import type { NativeMotionCancelIntent, NativeMotionStartIntent, SliceHandle } from "@sytui/jsx";
import { NativeMotionOrchestrator } from "../src/native-motion-orchestrator.ts";

const oldHandle: SliceHandle = Object.freeze({ session: 7n, node: 2n, generation: 1n });
const newHandle: SliceHandle = Object.freeze({ session: 7n, node: 2n, generation: 2n });

function lifecycleStart(handle: SliceHandle): NativeMotionStartIntent {
  return {
    kind: "start",
    identity: "root/key:motion",
    handle,
    from: new Map([["opacity", { kind: "integer", value: 0n }]]),
    to: new Map([["opacity", { kind: "integer", value: 255n }]]),
    motion: {
      policy: "full",
      transitions: [
        {
          properties: [
            {
              id: 140,
              name: "opacity",
              mode: "interpolated",
              valueKind: "fixed-point",
              invalidation: "paint",
            },
          ],
          timing: {
            durationMs: 200,
            delayMs: 0,
            easing: "linear",
            cubicBezier: null,
            steps: null,
            repeat: 1,
            infinite: false,
            fill: "none",
            direction: "normal",
            playState: "running",
          },
          status: "enabled",
          diagnostics: [],
        },
      ],
      keyframes: [],
      animations: [],
      diagnostics: [],
    },
    lifecycle: "enter",
  };
}

function motionSession(cancellations: string[]): NativeSessionHandle {
  let transaction = 0;
  let wakeHandler: (() => void) | null = null;
  const session: NativeSessionHandle = {
    dispose: () => undefined,
    close: () => undefined,
    isDisposed: () => false,
    commit: () => ({ accepted: true, transaction: String(++transaction), queued: 1, woke: true }),
    drainEvents: () => [],
    pendingEvents: () => 0,
    feedInput: () => 0,
    drainInputEvents: () => new Uint8Array(),
    pendingInputEvents: () => 0,
    resize: () => ({ columns: 80, rows: 24, sequence: "1", woke: false }),
    drainOutput: () => new Uint8Array(),
    pendingOutput: () => 0,
    lastFrameRevision: () => null,
    diagnostics: () => ({
      disposed: false,
      pendingEvents: 0,
      pendingInputEvents: 0,
      pendingOutputBytes: 0,
      wakeCount: 0,
      lastFrameRevision: null,
    }),
    setWakeHandler: (handler) => {
      wakeHandler = handler;
    },
    wakeCount: () => 0,
    startMotion: (request) => {
      const track = request.tracks[0];
      if (track === undefined) throw new Error("motion track is missing");
      const value: NativeMotionValue = { ...track.from, property: track.property };
      return {
        identity: request.identity,
        generation: "1",
        frame: {
          identity: request.identity,
          generation: "1",
          sequence: "1",
          timeMicros: "0",
          phase: "active",
          progress: 0,
          easedProgress: 0,
          finalFrame: false,
          values: [value],
        },
        active: true,
        nextWakeMicros: "1000",
      };
    },
    pollMotion: () => [],
    nextMotionWake: () => "1000",
    motionWakeDelayMicros: () => "1000",
    pendingMotion: () => 1,
    commitMotionFrame: (_identity, _generation, _sequence, frameTransaction, accepted) => ({
      accepted,
      active: accepted,
      cancelled: !accepted,
      transaction: frameTransaction,
      nextWakeMicros: accepted ? "1000" : null,
    }),
    cancelMotion: (identity, generation) => {
      cancellations.push(`${identity}:${generation}`);
      wakeHandler?.();
      return true;
    },
  };
  return session;
}

describe("native lifecycle motion ownership", () => {
  it("does not let an obsolete generation cancel a replacement owner", () => {
    const cancellations: string[] = [];
    const session = motionSession(cancellations);
    let transaction = 0n;
    const orchestrator = new NativeMotionOrchestrator({
      session,
      allocator: { allocate: () => ++transaction },
      scheduleWake: () => () => undefined,
      isClosed: () => false,
      commit: () => ({ accepted: true, transaction: "1", queued: 1, woke: true }),
      recordAdmission: () => undefined,
      assertCapacity: () => undefined,
      onError: () => undefined,
      onFatal: () => undefined,
    });
    const staleCancel: NativeMotionCancelIntent = {
      kind: "cancel",
      identity: "root/key:motion",
      handle: oldHandle,
    };

    orchestrator.settleIntents("1", [lifecycleStart(newHandle), staleCancel]);
    expect(cancellations).toEqual([]);

    orchestrator.settleIntents("2", [
      { kind: "cancel", identity: "root/key:motion", handle: newHandle },
    ]);
    expect(cancellations).toEqual(["2:1"]);
  });
});
