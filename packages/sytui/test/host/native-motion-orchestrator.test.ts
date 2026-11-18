import { describe, expect, it } from "vitest";

import type {
  NativeCommitAdmissionKind,
  NativeCommitContext,
  NativeCommitSubmission,
  NativeMotionValue,
  NativeSessionHandle,
} from "../../src/host/index.ts";
import type {
  NativeMotionCancelIntent,
  NativeMotionStartIntent,
  SliceHandle,
} from "../../src/jsx/index.ts";
import { at } from "../../src/runtime/indexed.ts";
import { loadNativeBinding } from "../../src/host/native-loader.ts";
import { NativeMotionOrchestrator } from "../../src/host/native-motion-orchestrator.ts";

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
      frameWarnings: [],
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
  it("refreshes the scene context and excludes one-shot recovery flags", () => {
    const initialContext: NativeCommitContext = {
      sessionGeneration: "1",
      sceneRevision: "3",
      rootEpoch: "3",
      columns: 80,
      rows: 40,
      frame: "root-frame-3",
      targetBindings: [{ publicNode: "11", nativeNode: "22", generation: "1" }],
      fullFrame: true,
      recoveryOfTransaction: "9",
    };
    const updatedContext: NativeCommitContext = {
      sessionGeneration: "1",
      sceneRevision: "4",
      rootEpoch: "4",
      columns: 80,
      rows: 40,
      frame: "root-frame-4",
      targetBindings: [{ publicNode: "11", nativeNode: "23", generation: "2" }],
    };
    let currentContext = initialContext;
    const submissions: Array<NativeCommitSubmission | Uint8Array> = [];
    const admissions: NativeCommitAdmissionKind[] = [];
    let transaction = 0n;
    const orchestrator = new NativeMotionOrchestrator({
      session: motionSession([]),
      allocator: { allocate: () => ++transaction },
      scheduleWake: () => () => undefined,
      isClosed: () => false,
      commit: (current) => {
        submissions.push(current);
        return {
          accepted: true,
          transaction: String(submissions.length),
          queued: 1,
          woke: true,
        };
      },
      getCommitContext: () => currentContext,
      recordAdmission: (_acknowledgement, _reason, current, kind) => {
        admissions.push(kind);
        expect(current).toEqual(submissions.at(-1));
      },
      assertCapacity: () => undefined,
      onError: () => undefined,
      onFatal: () => undefined,
    });

    orchestrator.settleIntents("1", [lifecycleStart(oldHandle)]);
    currentContext = updatedContext;
    orchestrator.settleIntents("2", [lifecycleStart(newHandle)]);

    expect(submissions).toHaveLength(2);
    expect(submissions[0]).toHaveProperty("bytes");
    expect(submissions[0]).toMatchObject({
      context: {
        sessionGeneration: "1",
        sceneRevision: "3",
        rootEpoch: "3",
        columns: 80,
        rows: 40,
        frame: "root-frame-3",
        targetBindings: [{ publicNode: "11", nativeNode: "22", generation: "1" }],
      },
    });
    expect(submissions[0]).not.toHaveProperty("context.fullFrame");
    expect(submissions[0]).not.toHaveProperty("context.recoveryOfTransaction");
    expect(submissions[1]).toMatchObject({ context: updatedContext });
    expect(admissions).toEqual(["motion", "motion"]);
  });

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

  it("defers a motion frame refused for native queue room instead of failing", () => {
    const refusal = new Error(
      `SYTUI_NAPI_INVALID_STATE: ${loadNativeBinding().messages.queueFull} (5 > 4)`,
    );
    const wakes: Array<() => void> = [];
    const fatal: unknown[] = [];
    const admissions: NativeCommitAdmissionKind[] = [];
    let attempts = 0;
    let transaction = 0n;
    const commits = [
      (): never => {
        throw refusal;
      },
      () => ({ accepted: true, transaction: "1", queued: 1, woke: true }),
    ];
    const orchestrator = new NativeMotionOrchestrator({
      session: motionSession([]),
      allocator: { allocate: () => ++transaction },
      scheduleWake: (_delayMs, task) => {
        wakes.push(task);
        return () => undefined;
      },
      isClosed: () => false,
      commit: () => {
        attempts += 1;
        return at(commits, attempts - 1)();
      },
      recordAdmission: (_acknowledgement, _reason, _submission, kind) => {
        admissions.push(kind);
      },
      assertCapacity: () => undefined,
      onError: (error) => fatal.push(error),
      onFatal: (error) => fatal.push(error),
    });

    orchestrator.settleIntents("1", [lifecycleStart(oldHandle)]);
    expect(admissions).toEqual([]);
    expect(wakes).toHaveLength(1);
    wakes[0]?.();

    expect(attempts).toBe(2);
    expect(admissions).toEqual(["motion"]);
    expect(fatal).toEqual([]);
  });
});
