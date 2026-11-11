import { describe, expect, it } from "vitest";

import {
  createNativeOrchestrator,
  type NativeCommitContext,
  type NativeMotionFrame,
  type NativeOrchestratorSource,
  type NativeOrchestratorSourceCommit,
  type NativeSessionHandle,
} from "../../src/host/index.ts";
import { loadNativeBinding } from "../../src/host/native-loader.ts";
import type { NativeMotionStartIntent } from "../../src/jsx/index.ts";

class MotionSource implements NativeOrchestratorSource {
  #listener: ((commit: NativeOrchestratorSourceCommit) => void) | null = null;

  subscribe(listener: (commit: NativeOrchestratorSourceCommit) => void): () => void {
    this.#listener = listener;
    return () => {
      this.#listener = null;
    };
  }

  emit(): void {
    this.#listener?.({ revision: 1n, changes: [{ kind: "source" }] });
  }

  whenIdle(): Promise<void> {
    return Promise.resolve();
  }

  dispose(): void {
    this.#listener = null;
  }
}

function required<Value>(value: Value | undefined, name: string): Value {
  if (value === undefined) throw new Error(`expected ${name}`);
  return value;
}

function motionIntent(): NativeMotionStartIntent {
  return {
    kind: "start",
    identity: "root/key:motion",
    handle: { session: 7n, node: 2n, generation: 1n },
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
  };
}

const QUEUE_FULL = loadNativeBinding().messages.queueFull;

function motionSession(
  contexts: NativeCommitContext[],
  commitLog: string[] = [],
  refuseCall: (call: number) => boolean = () => false,
): NativeSessionHandle {
  let calls = 0;
  const transactions = ["10", "1", "11", "2"];
  const events: Array<{
    readonly kind: "commit";
    readonly transaction: string;
    readonly nodeCount: number;
  }> = [];
  let wakeHandler: (() => void) | null = null;
  let nextFrame: NativeMotionFrame | undefined;
  let active = false;
  let disposed = false;
  const session: NativeSessionHandle = {
    dispose: () => {
      disposed = true;
    },
    close: () => {
      disposed = true;
    },
    isDisposed: () => disposed,
    commit: () => {
      if (refuseCall(calls++)) {
        commitLog.push("refused");
        throw new Error(`SYTUI_NAPI_INVALID_STATE: ${QUEUE_FULL} (5 > 4)`);
      }
      const transaction = required(transactions.shift(), "native transaction");
      commitLog.push(transaction);
      events.push({ kind: "commit", transaction, nodeCount: 0 });
      wakeHandler?.();
      return { accepted: true, transaction, queued: 1, woke: true };
    },
    commitWithContext: (bytes, context) => {
      contexts.push(context);
      return session.commit(bytes);
    },
    drainEvents: (maximum) => events.splice(0, maximum),
    pendingEvents: () => events.length,
    feedInput: () => 0,
    drainInputEvents: () => new Uint8Array(),
    pendingInputEvents: () => 0,
    resize: (columns, rows) => ({ columns, rows, sequence: "1", woke: false }),
    drainOutput: () => new Uint8Array(),
    pendingOutput: () => 0,
    lastFrameRevision: () => null,
    diagnostics: () => ({
      disposed: false,
      pendingEvents: events.length,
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
      const track = required(request.tracks[0], "motion track");
      const frame: NativeMotionFrame = {
        identity: request.identity,
        generation: "1",
        sequence: "1",
        timeMicros: "0",
        phase: "active",
        progress: 0,
        easedProgress: 0,
        finalFrame: false,
        values: [{ ...track.from, property: track.property }],
      };
      nextFrame = { ...frame, sequence: "2", timeMicros: "1000" };
      active = true;
      return {
        identity: request.identity,
        generation: "1",
        frame,
        active: true,
        nextWakeMicros: "1000",
      };
    },
    pollMotion: () => {
      const frame = nextFrame;
      nextFrame = undefined;
      return frame === undefined ? [] : [frame];
    },
    nextMotionWake: () => null,
    motionWakeDelayMicros: () => (active ? "1000" : null),
    pendingMotion: () => (active ? 1 : 0),
    commitMotionFrame: (_identity, _generation, sequence, transaction, accepted) => {
      active = accepted && sequence === "1";
      return {
        accepted,
        active,
        cancelled: !accepted,
        transaction,
        nextWakeMicros: active ? "1000" : null,
      };
    },
    cancelMotion: () => true,
  };
  return session;
}

function commitContext(revision: string): NativeCommitContext {
  return {
    sessionGeneration: "1",
    sceneRevision: revision,
    rootEpoch: revision,
    columns: 80,
    rows: 40,
    frame: `root-frame-${revision}`,
    targetBindings: [],
  };
}

/** Collect only wakes scheduled with `delay`; all others are never fired. */
function retryWakeScheduler(
  delay: number,
  retries: Array<() => void>,
): (wakeDelay: number, task: () => void) => () => void {
  return (wakeDelay, task) => {
    if (wakeDelay === delay) retries.push(task);
    return () => undefined;
  };
}

describe("native orchestrator motion commit context", () => {
  it("refreshes semantic context after reconciliation and strips one-shot flags", async () => {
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
    const source = new MotionSource();
    const contexts: NativeCommitContext[] = [];
    const contextQueue = [initialContext, updatedContext];
    const intentQueue = [[motionIntent()], [] as NativeMotionStartIntent[]];
    const byteQueue = [Uint8Array.of(7), Uint8Array.of(8)];
    let motionWake: (() => void) | undefined;
    const orchestrator = createNativeOrchestrator({
      source,
      session: motionSession(contexts),
      scheduleMotionWake: (_delay, task) => {
        motionWake = task;
        return () => {
          motionWake = undefined;
        };
      },
      reconciler: {
        reconcile: () => ({
          submission: {
            bytes: required(byteQueue.shift(), "reconciliation bytes"),
            context: required(contextQueue.shift(), "reconciliation context"),
          },
          motionIntents: required(intentQueue.shift(), "motion intents"),
        }),
        dispose: () => undefined,
      },
    });

    await orchestrator.flush();
    source.emit();
    await orchestrator.flush();
    required(motionWake, "motion wake")();

    expect(contexts.map(({ sceneRevision }) => sceneRevision)).toEqual(["3", "3", "4", "4"]);
    expect(contexts[1]).not.toHaveProperty("fullFrame");
    expect(contexts[1]).not.toHaveProperty("recoveryOfTransaction");
    await orchestrator.disposeAsync();
  });

  it("holds a reconcile commit until a deferred motion frame is admitted", async () => {
    const source = new MotionSource();
    const commitLog: string[] = [];
    const retries: Array<() => void> = [];
    const contextQueue = [commitContext("3"), commitContext("4")];
    const intentQueue = [[motionIntent()], [] as NativeMotionStartIntent[]];
    const byteQueue = [Uint8Array.of(7), Uint8Array.of(8)];
    const orchestrator = createNativeOrchestrator({
      source,
      // Call 0 is the first reconcile commit, call 1 its motion start frame.
      session: motionSession([], commitLog, (call) => call === 1),
      scheduleMotionWake: retryWakeScheduler(4, retries),
      reconciler: {
        reconcile: () => ({
          submission: {
            bytes: required(byteQueue.shift(), "reconciliation bytes"),
            context: required(contextQueue.shift(), "reconciliation context"),
          },
          motionIntents: required(intentQueue.shift(), "motion intents"),
        }),
        dispose: () => undefined,
      },
    });

    await orchestrator.flush();
    expect(commitLog).toEqual(["10", "refused"]);
    source.emit();
    // Real timers: the reconcile backpressure wait is a platform timer, and no event
    // signals "deferred again"; a fixed wait spans several of its retry rounds.
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(commitLog).toEqual(["10", "refused"]);

    required(retries.shift(), "motion retry")();
    await orchestrator.flush();
    expect(commitLog).toEqual(["10", "refused", "1", "11"]);
    await orchestrator.disposeAsync();
  });
});
