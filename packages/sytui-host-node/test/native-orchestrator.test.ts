import { describe, expect, it, vi } from "vitest";
import type { MotionCompilation } from "@sytui/core";
import type {
  NativeMotionCancelIntent,
  NativeMotionStartIntent,
  MutationTransactionAllocator,
  SlicePropertyValue,
} from "@sytui/jsx";

import {
  createNativeOrchestrator,
  normalizeNativeOrchestratorReconcileResult,
  type NativeOrchestratorReconcileReason,
  type NativeOrchestratorReconcileResult,
  NativeCallbackRegistry,
  type NativeCommitContext,
  type NativeOrchestratorSourceCommit,
  type NativeOrchestratorSource,
  type NativeSessionHandle,
  type NativeSemanticEvent,
  type SemanticEventTarget,
} from "../src/index.ts";
import type { NativeCommitSubmission } from "../src/native.ts";
import type { NativeMotionFrame } from "../src/native-motion-session.ts";
import { MAX_NATIVE_MUTATION_BATCH_BYTES } from "../src/native-recovery-snapshot.ts";

const target: SemanticEventTarget = { session: 7n, node: 11n, generation: 1n };
const cancelMotionIntent: NativeMotionCancelIntent = Object.freeze({
  kind: "cancel",
  identity: "root",
  handle: target,
});
const cancelMotionIntents = Object.freeze([cancelMotionIntent]);
const outputDesynchronizedRejection =
  "SYTUI_NAPI_INVALID_STATE: native terminal output is desynchronized; submit a full-frame recovery commit";

function motionReconcileResult(
  submission: NativeCommitSubmission | Uint8Array | null,
): NativeOrchestratorReconcileResult {
  return Object.freeze({ submission, motionIntents: cancelMotionIntents });
}

function mutableMotionStartFixture(bytes: Uint8Array = Uint8Array.of(1, 2, 3)) {
  const handle = { ...target };
  const from = new Map<string, SlicePropertyValue>([["payload", { kind: "bytes", value: bytes }]]);
  const to = new Map<string, SlicePropertyValue>([
    ["payload", { kind: "bytes", value: Uint8Array.of(4, 5, 6) }],
  ]);
  const property = {
    id: 140,
    name: "opacity",
    mode: "interpolated" as const,
    valueKind: "fixed-point",
    invalidation: "paint",
  };
  const transitionProperties = [property];
  const cubicBezier = { x1: 1_000, y1: 2_000, x2: 3_000, y2: 4_000 };
  const timing = {
    durationMs: 200,
    delayMs: 10,
    easing: "cubic-bezier",
    cubicBezier,
    steps: null,
    repeat: 1,
    infinite: false,
    fill: "both",
    direction: "normal",
    playState: "running",
  };
  const transitionDiagnostics = [
    { code: "SYTUI_MOTION_TEST", property: "opacity", detail: "retained" },
  ];
  const transitions = [
    {
      properties: transitionProperties,
      timing,
      status: "enabled" as const,
      diagnostics: transitionDiagnostics,
    },
  ];
  const diagnostics = [{ code: "SYTUI_MOTION_ROOT_TEST", property: null, detail: "root retained" }];
  const motion = {
    policy: "full" as const,
    transitions,
    keyframes: [],
    animations: [],
    diagnostics,
  } satisfies MotionCompilation;
  const intent = {
    kind: "start" as const,
    identity: "root",
    handle,
    from,
    to,
    motion,
  } satisfies NativeMotionStartIntent;
  return {
    bytes,
    cubicBezier,
    diagnostics,
    from,
    handle,
    intent,
    timing,
    to,
    transitionDiagnostics,
    transitionProperties,
    transitions,
  };
}

function mutateMotionStartFixture(fixture: ReturnType<typeof mutableMotionStartFixture>): void {
  fixture.intent.identity = "changed";
  fixture.handle.node = 99n;
  fixture.from.clear();
  fixture.to.clear();
  fixture.bytes[0] = 9;
  fixture.transitionProperties.length = 0;
  fixture.timing.durationMs = 999;
  fixture.cubicBezier.x1 = 9;
  fixture.transitionDiagnostics.length = 0;
  fixture.transitions.length = 0;
  fixture.diagnostics.length = 0;
}

function requiredStartIntent(result: NativeOrchestratorReconcileResult): NativeMotionStartIntent {
  const intent = result.motionIntents[0];
  if (intent?.kind !== "start") throw new Error("expected a motion start intent");
  return intent;
}

function requiredReconcileResult(
  result: NativeOrchestratorReconcileResult | undefined,
): NativeOrchestratorReconcileResult {
  if (result === undefined) throw new Error("expected a reconcile result");
  return result;
}

function requiredBytesProperty(
  values: ReadonlyMap<string, SlicePropertyValue>,
  name: string,
): Uint8Array {
  const value = values.get(name);
  if (value?.kind !== "bytes") throw new Error("expected a byte property value");
  return value.value;
}

function requiredPropertyValue(
  values: ReadonlyMap<string, SlicePropertyValue>,
  name: string,
): SlicePropertyValue {
  const value = values.get(name);
  if (value === undefined) throw new Error("expected a property value");
  return value;
}

function admissionLabel(
  acknowledgement: { readonly transaction: string },
  recoveryFor: string | undefined,
): string {
  return recoveryFor === undefined
    ? `admitted:${acknowledgement.transaction}`
    : `recovery-admitted:${acknowledgement.transaction}`;
}

function failureLabel(error: unknown): string {
  return error instanceof Error ? error.message : "unknown";
}

function recordSourceReason(
  reasons: NativeOrchestratorSourceCommit[],
  reason: NativeOrchestratorReconcileReason,
): Uint8Array {
  if (reason.kind === "source") reasons.push(reason.commit);
  return Uint8Array.of(1);
}

function requireError(value: unknown): Error {
  if (value instanceof Error) return value;
  throw new Error("expected an error failure");
}

function hostileObserverError(): unknown {
  return new Proxy(
    {},
    {
      getPrototypeOf: () => {
        throw new Error("prototype inspection failed");
      },
      get: () => {
        throw new Error("string coercion failed");
      },
    },
  );
}

function coercionTrackingThrownValue(): {
  readonly thrown: unknown;
  readonly attempts: () => number;
} {
  let attempts = 0;
  const thrown: Record<PropertyKey, unknown> = {};
  Object.setPrototypeOf(thrown, null);
  Object.defineProperties(thrown, {
    [Symbol.toPrimitive]: {
      configurable: false,
      get: () => {
        attempts += 1;
        throw new Error("coercion must not run");
      },
    },
    toString: {
      configurable: false,
      value: () => {
        attempts += 1;
        throw new Error("coercion must not run");
      },
    },
  });
  return { thrown, attempts: () => attempts };
}

function committedSubmissionBytes(submission: NativeCommitSubmission | Uint8Array): Uint8Array {
  return "bytes" in submission ? submission.bytes : submission;
}

function requiredSubmissionBytes(
  submission: NativeCommitSubmission | Uint8Array | undefined,
): Uint8Array {
  if (submission === undefined) throw new Error("expected an admitted submission");
  return committedSubmissionBytes(submission);
}

function messageTrackingThrownValue(): {
  readonly thrown: unknown;
  readonly attempts: () => number;
} {
  let attempts = 0;
  const thrown = new Proxy(new Error("observer failure"), {
    get(_errorTarget, property) {
      if (property === "message") {
        attempts += 1;
        throw new Error("message access must not run");
      }
      return undefined;
    },
  });
  return { thrown, attempts: () => attempts };
}

function encodedKey(token: bigint): Uint8Array {
  const text = new TextEncoder().encode("Enter");
  const bytes = new Uint8Array(10 + 1 + 8 + 1 + 24 + 1 + 8 + 4 + text.length + 1 + 2 + 1);
  const view = new DataView(bytes.buffer);
  bytes.set([0x53, 0x59, 0x54, 0x45]);
  view.setUint16(6, 1, true);
  view.setUint16(8, 1, true);
  let offset = 10;
  bytes[offset] = 1;
  offset += 1;
  view.setBigUint64(offset, token, true);
  offset += 8;
  bytes[offset] = 1;
  offset += 1;
  view.setBigUint64(offset, target.session, true);
  offset += 8;
  view.setBigUint64(offset, target.node, true);
  offset += 8;
  view.setBigUint64(offset, target.generation, true);
  offset += 8;
  bytes[offset] = 1;
  offset += 1;
  view.setBigUint64(offset, token, true);
  offset += 8;
  view.setUint32(offset, text.length, true);
  offset += 4;
  bytes.set(text, offset);
  offset += text.length;
  bytes[offset] = 0;
  offset += 1;
  view.setUint16(offset, 0, true);
  offset += 2;
  bytes[offset] = 0;
  return bytes;
}

class FakeSource implements NativeOrchestratorSource {
  #listener: ((commit: NativeOrchestratorSourceCommit) => void) | null = null;
  disposed = false;

  subscribe(listener: (commit: NativeOrchestratorSourceCommit) => void): () => void {
    this.#listener = listener;
    return () => {
      this.#listener = null;
    };
  }

  emit(revision: bigint): void {
    this.#listener?.({ revision, changes: [{ kind: "source" }] });
  }

  emitCommit(commit: NativeOrchestratorSourceCommit): void {
    this.#listener?.(commit);
  }

  whenIdle(): Promise<void> {
    return Promise.resolve();
  }

  dispose(): void {
    this.disposed = true;
    this.#listener = null;
  }
}

function fakeSession(
  options: {
    readonly appliedCommits?: boolean;
    readonly delayCommits?: boolean;
    readonly delayFirstCommit?: boolean;
    readonly transactionForCommit?: (commitNumber: number) => string;
    readonly prependCommitEvent?: (commitNumber: number) => boolean;
    readonly preserveEventsOnDrainError?: boolean;
    readonly drainErrorTransaction?: string;
    readonly drainError?: Error;
    readonly drainErrorRequiresRecovery?: boolean;
  } = {},
): {
  readonly session: NativeSessionHandle;
  readonly commits: Uint8Array[];
  readonly commitDrainSizes: number[];
  readonly resizes: Array<readonly [number, number]>;
  readonly disposeCalls: () => number;
  setOutputRecoveryTransaction(transaction: string | null): void;
  setDrainErrorTransaction(transaction: string | null): void;
  enqueue(event: NativeSemanticEvent): void;
  enqueueInput(bytes: Uint8Array): void;
  releaseDelayedCommits(): void;
} {
  let disposed = false;
  let disposeCalls = 0;
  let wakeHandler: (() => void) | null = null;
  const events: NativeSemanticEvent[] = [];
  const delayedEvents: NativeSemanticEvent[] = [];
  const input: Uint8Array[] = [];
  const commits: Uint8Array[] = [];
  const commitDrainSizes: number[] = [];
  const resizes: Array<readonly [number, number]> = [];
  let failedCommitTransaction: string | null = null;
  let failedCommitRequiresRecovery = false;
  let outputRecoveryTransaction: string | null = null;
  let drainErrorTransaction = options.drainErrorTransaction ?? null;
  const commit = (bytes: Uint8Array) => {
    commits.push(new Uint8Array(bytes));
    const transaction = options.transactionForCommit?.(commits.length) ?? String(commits.length);
    const event: NativeSemanticEvent = {
      kind: "commit",
      transaction,
      nodeCount: 0,
      ...(options.appliedCommits
        ? {
            applied: {
              transaction,
              sessionGeneration: "1",
              sceneRevision: "0",
              rootEpoch: "0",
              columns: 80,
              rows: 24,
            },
          }
        : {}),
    };
    if (
      options.delayCommits === true ||
      (options.delayFirstCommit === true && commits.length === 1)
    )
      delayedEvents.push(event);
    else {
      if (options.prependCommitEvent?.(commits.length) === true) events.unshift(event);
      else events.push(event);
      wakeHandler?.();
    }
    return { accepted: true, transaction, queued: 1, woke: true };
  };
  const session: NativeSessionHandle = {
    dispose: () => {
      disposeCalls += 1;
      disposed = true;
      events.length = 0;
      delayedEvents.length = 0;
      input.length = 0;
    },
    close: () => {
      disposed = true;
      events.length = 0;
      delayedEvents.length = 0;
      input.length = 0;
    },
    isDisposed: () => disposed,
    commit,
    commitWithContext: (bytes: Uint8Array, _context: NativeCommitContext) => commit(bytes),
    drainEvents: (maximum) => {
      if (drainErrorTransaction !== null) {
        failedCommitTransaction = drainErrorTransaction;
        failedCommitRequiresRecovery = options.drainErrorRequiresRecovery ?? true;
        outputRecoveryTransaction = drainErrorTransaction;
        drainErrorTransaction = null;
        if (options.preserveEventsOnDrainError !== true) events.length = 0;
        delayedEvents.length = 0;
        throw options.drainError ?? new Error("native output failed");
      }
      const drained = events.splice(0, maximum);
      commitDrainSizes.push(drained.length);
      if (
        outputRecoveryTransaction !== null &&
        drained.some((event) => event.transaction !== outputRecoveryTransaction)
      ) {
        outputRecoveryTransaction = null;
      }
      return drained;
    },
    failedCommitTransaction: () => {
      const transaction = failedCommitTransaction;
      failedCommitTransaction = null;
      failedCommitRequiresRecovery = false;
      return transaction;
    },
    failedCommitRequiresRecovery: () => failedCommitRequiresRecovery,
    outputRecoveryTransaction: () => outputRecoveryTransaction,
    pendingEvents: () => events.length + delayedEvents.length,
    pendingReadyEvents: () => events.length,
    feedInput: () => 0,
    drainInputEvents: (maximum) => input.splice(0, maximum)[0] ?? new Uint8Array(),
    pendingInputEvents: () => input.length,
    resize: (columns, rows) => {
      resizes.push([columns, rows]);
      return { columns, rows, sequence: String(resizes.length), woke: false };
    },
    drainOutput: () => new Uint8Array(),
    pendingOutput: () => 0,
    lastFrameRevision: () => null,
    diagnostics: () => ({
      disposed,
      pendingEvents: events.length + delayedEvents.length,
      pendingInputEvents: input.length,
      pendingOutputBytes: 0,
      wakeCount: 1,
      lastFrameRevision: null,
    }),
    setWakeHandler: (handler) => {
      wakeHandler = handler;
    },
    wakeCount: () => 1,
  };
  return {
    session,
    commits,
    commitDrainSizes,
    resizes,
    disposeCalls: () => disposeCalls,
    setOutputRecoveryTransaction: (transaction) => {
      outputRecoveryTransaction = transaction;
    },
    setDrainErrorTransaction: (transaction) => {
      drainErrorTransaction = transaction;
    },
    enqueue: (event) => {
      events.push(event);
      wakeHandler?.();
    },
    enqueueInput: (bytes) => {
      input.push(bytes);
      wakeHandler?.();
    },
    releaseDelayedCommits: () => {
      events.push(...delayedEvents.splice(0));
      if (events.length > 0) wakeHandler?.();
    },
  };
}

function requiredTestValue<Value>(value: Value | undefined, name: string): Value {
  if (value === undefined) throw new Error(`expected ${name}`);
  return value;
}

function motionTransactionForCommit(number: number): string {
  return (["10", "1", "11", "2"] as const)[number - 1] ?? "invalid";
}

function motionContextSession(
  session: NativeSessionHandle,
  admittedContexts: NativeCommitContext[],
): NativeSessionHandle {
  let frame: NativeMotionFrame | undefined;
  let active = false;
  return {
    ...session,
    commitWithContext: (bytes, context) => {
      admittedContexts.push(context);
      return session.commit(bytes);
    },
    startMotion: (request) => {
      const track = requiredTestValue(request.tracks[0], "motion track");
      const initialFrame: NativeMotionFrame = {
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
      frame = { ...initialFrame, sequence: "2", timeMicros: "1000" };
      active = true;
      return {
        identity: request.identity,
        generation: "1",
        frame: initialFrame,
        active: true,
        nextWakeMicros: "1000",
      };
    },
    pollMotion: () => {
      const next = frame;
      frame = undefined;
      return next === undefined ? [] : [next];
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
}

describe("native orchestrator", () => {
  it("retains immutable motion intents while normalizing legacy results", () => {
    const producerSubmission = Uint8Array.of(7);
    const producerIntents = [...cancelMotionIntents];
    const envelope: {
      submission: NativeCommitSubmission | Uint8Array | null;
      motionIntents: NativeMotionCancelIntent[];
    } = { submission: producerSubmission, motionIntents: producerIntents };

    const normalizedEnvelope = normalizeNativeOrchestratorReconcileResult(envelope);
    envelope.submission = null;
    producerIntents.length = 0;
    producerSubmission[0] = 9;

    expect(normalizedEnvelope).not.toBe(envelope);
    expect(Object.isFrozen(normalizedEnvelope)).toBe(true);
    expect(normalizedEnvelope.submission).toEqual(Uint8Array.of(7));
    expect(normalizedEnvelope.submission).not.toBe(producerSubmission);
    expect(normalizedEnvelope.motionIntents).toEqual(cancelMotionIntents);
    expect(normalizedEnvelope.motionIntents).not.toBe(producerIntents);
    expect(Object.isFrozen(normalizedEnvelope.motionIntents)).toBe(true);

    const legacyBytes = Uint8Array.of(7);
    const nativeSubmission = Object.freeze({ bytes: Uint8Array.of(8) });
    const normalizedBytes = normalizeNativeOrchestratorReconcileResult(legacyBytes);
    const normalizedSubmission = normalizeNativeOrchestratorReconcileResult(nativeSubmission);
    const normalizedNull = normalizeNativeOrchestratorReconcileResult(null);
    expect(normalizedBytes.submission).toEqual(legacyBytes);
    expect(normalizedBytes.submission).not.toBe(legacyBytes);
    expect(normalizedSubmission.submission).toEqual(nativeSubmission);
    expect(normalizedSubmission.submission).not.toBe(nativeSubmission);
    expect(normalizedNull.submission).toBeNull();

    const legacyResults = [normalizedBytes, normalizedSubmission, normalizedNull];
    const emptyIntents: unknown[] = [];
    for (const normalized of legacyResults) {
      expect(Object.isFrozen(normalized)).toBe(true);
      expect(normalized.motionIntents).toEqual([]);
      expect(Object.isFrozen(normalized.motionIntents)).toBe(true);
      emptyIntents.push(normalized.motionIntents);
    }
    expect(new Set(emptyIntents).size).toBe(1);
  });

  it("deeply detaches start intents from producer-owned motion state", () => {
    const producer = mutableMotionStartFixture();
    const producerIntents = [producer.intent];
    const normalized = normalizeNativeOrchestratorReconcileResult({
      submission: Uint8Array.of(7),
      motionIntents: producerIntents,
    });

    mutateMotionStartFixture(producer);
    producerIntents.length = 0;

    const intent = requiredStartIntent(normalized);
    expect(intent).not.toBe(producer.intent);
    expect(intent).toMatchObject({
      identity: "root",
      handle: target,
      motion: {
        policy: "full",
        transitions: [
          {
            properties: [{ id: 140, name: "opacity" }],
            timing: {
              durationMs: 200,
              cubicBezier: { x1: 1_000, y1: 2_000, x2: 3_000, y2: 4_000 },
            },
            diagnostics: [{ code: "SYTUI_MOTION_TEST", detail: "retained" }],
          },
        ],
        diagnostics: [{ code: "SYTUI_MOTION_ROOT_TEST", detail: "root retained" }],
      },
    });
    expect(intent.handle).not.toBe(producer.handle);
    expect(intent.from).not.toBe(producer.from);
    expect(intent.to).not.toBe(producer.to);
    expect(requiredBytesProperty(intent.from, "payload")).toEqual(Uint8Array.of(1, 2, 3));
    expect(requiredBytesProperty(intent.from, "payload")).not.toBe(producer.bytes);
    expect(Object.isFrozen(intent)).toBe(true);
    expect(Object.isFrozen(intent.handle)).toBe(true);
    expect(Object.isFrozen(intent.from)).toBe(true);
    expect(Object.isFrozen(intent.motion)).toBe(true);
    expect(Object.isFrozen(intent.motion.transitions)).toBe(true);
    expect(Object.isFrozen(intent.motion.transitions[0]?.timing)).toBe(true);
  });

  it("rejects malformed intent discriminants and nested motion state", () => {
    const invalidKind = mutableMotionStartFixture();
    const invalidHandle = mutableMotionStartFixture();
    const invalidBytes = mutableMotionStartFixture();
    const invalidTiming = mutableMotionStartFixture();
    const invalidDelay = mutableMotionStartFixture();
    const invalidRepeat = mutableMotionStartFixture();
    const invalidInfinite = mutableMotionStartFixture();
    const invalidEasing = mutableMotionStartFixture();
    const invalidEasingMetadata = mutableMotionStartFixture();
    const invalidCurve = mutableMotionStartFixture();
    const invalidFill = mutableMotionStartFixture();
    const invalidDirection = mutableMotionStartFixture();
    const invalidPlayState = mutableMotionStartFixture();
    Reflect.set(invalidKind.intent, "kind", "unknown");
    invalidHandle.handle.node = 0n;
    Reflect.set(requiredPropertyValue(invalidBytes.from, "payload"), "value", [1, 2, 3]);
    invalidTiming.timing.durationMs = 32_769;
    invalidDelay.timing.delayMs = -1;
    invalidRepeat.timing.repeat = 32_769;
    invalidInfinite.timing.infinite = true;
    invalidEasing.timing.easing = "spring";
    invalidEasingMetadata.timing.easing = "linear";
    invalidCurve.cubicBezier.x1 = 10_001;
    invalidFill.timing.fill = "invalid";
    invalidDirection.timing.direction = "invalid";
    invalidPlayState.timing.playState = "invalid";

    for (const intent of [
      invalidKind.intent,
      invalidHandle.intent,
      invalidBytes.intent,
      invalidTiming.intent,
      invalidDelay.intent,
      invalidRepeat.intent,
      invalidInfinite.intent,
      invalidEasing.intent,
      invalidEasingMetadata.intent,
      invalidCurve.intent,
      invalidFill.intent,
      invalidDirection.intent,
      invalidPlayState.intent,
    ]) {
      expect(() =>
        normalizeNativeOrchestratorReconcileResult({
          submission: Uint8Array.of(7),
          motionIntents: [intent],
        }),
      ).toThrow(/native reconciler returned invalid motion intents/u);
    }
  });

  it("shares the injected allocator with reconciliation without allocating during normalization", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const allocator: MutationTransactionAllocator = {
      allocate: vi.fn<() => bigint>(() => 1n),
    };
    let contextAllocator: MutationTransactionAllocator | undefined;
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      transactionAllocator: allocator,
      reconciler: {
        reconcile: (_reason, context) => {
          contextAllocator = context.transactionAllocator;
          return normalizeNativeOrchestratorReconcileResult(null);
        },
        dispose: () => undefined,
      },
    });

    await orchestrator.flush();

    expect(orchestrator.transactionAllocator).toBe(allocator);
    expect(contextAllocator).toBe(allocator);
    expect(allocator.allocate).not.toHaveBeenCalled();
    orchestrator.dispose();
  });

  it("hands non-empty motion intents to their owner before native admission", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const producerSubmission = Uint8Array.of(7);
    const producer = mutableMotionStartFixture();
    const producerIntents = [producer.intent];
    const producerEnvelope: {
      submission: NativeCommitSubmission | Uint8Array | null;
      motionIntents: NativeMotionStartIntent[];
    } = { submission: producerSubmission, motionIntents: producerIntents };
    let handoff: NativeOrchestratorReconcileResult | undefined;
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      reconciler: {
        reconcile: () => producerEnvelope,
        dispose: () => undefined,
      },
      onMotionIntents: (result) => {
        producerEnvelope.submission = null;
        mutateMotionStartFixture(producer);
        producerIntents.length = 0;
        producerSubmission[0] = 9;
        handoff = result;
        expect(fixture.commits).toEqual([]);
      },
    });

    await orchestrator.flush();

    expect(handoff).toBeDefined();
    expect(Object.isFrozen(handoff)).toBe(true);
    expect(handoff?.motionIntents).not.toBe(producerIntents);
    expect(Object.isFrozen(handoff?.motionIntents)).toBe(true);
    expect(handoff?.submission).toEqual(Uint8Array.of(7));
    const intent = requiredStartIntent(requiredReconcileResult(handoff));
    expect(intent).toMatchObject({
      identity: "root",
      handle: target,
      motion: { transitions: [{ timing: { durationMs: 200 } }] },
    });
    expect(requiredBytesProperty(intent.from, "payload")).toEqual(Uint8Array.of(1, 2, 3));
    expect(orchestrator.lastError).toBeNull();
    expect(fixture.commits).toEqual([Uint8Array.of(7)]);
    orchestrator.dispose();
  });

  it("preserves the current semantic context on motion-frame commits", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({ transactionForCommit: motionTransactionForCommit });
    const initialContext: NativeCommitContext = {
      sessionGeneration: "1",
      sceneRevision: "3",
      rootEpoch: "3",
      columns: 80,
      rows: 40,
      targetBindings: [{ publicNode: "11", nativeNode: "22", generation: "1" }],
    };
    const updatedContext: NativeCommitContext = {
      sessionGeneration: "1",
      sceneRevision: "4",
      rootEpoch: "4",
      columns: 80,
      rows: 40,
      targetBindings: [{ publicNode: "11", nativeNode: "23", generation: "2" }],
    };
    const reconciledContexts = [initialContext, updatedContext];
    const reconciledBytes = [Uint8Array.of(7), Uint8Array.of(8)];
    const motionStart = mutableMotionStartFixture().intent;
    const motionIntent: NativeMotionStartIntent = {
      ...motionStart,
      from: new Map([["opacity", { kind: "integer", value: 0n }]]),
      to: new Map([["opacity", { kind: "integer", value: 255n }]]),
    };
    const admittedContexts: NativeCommitContext[] = [];
    const session = motionContextSession(fixture.session, admittedContexts);
    const reconciledIntents = [[motionIntent], [] as NativeMotionStartIntent[]];
    let motionWake: (() => void) | undefined;
    const orchestrator = createNativeOrchestrator({
      source,
      session,
      scheduleMotionWake: (_delay, task) => {
        motionWake = task;
        return () => (motionWake = undefined);
      },
      reconciler: {
        reconcile: () => ({
          submission: {
            bytes: requiredTestValue(reconciledBytes.shift(), "reconciliation bytes"),
            context: requiredTestValue(reconciledContexts.shift(), "reconciliation context"),
          },
          motionIntents: requiredTestValue(reconciledIntents.shift(), "motion intents"),
        }),
        dispose: () => undefined,
      },
    });

    await orchestrator.flush();
    source.emit(1n);
    await orchestrator.flush();
    requiredTestValue(motionWake, "motion wake")();

    expect(admittedContexts).toEqual([
      initialContext,
      initialContext,
      updatedContext,
      updatedContext,
    ]);
    expect(admittedContexts[1]).not.toBe(admittedContexts[0]);
    expect(admittedContexts[3]).not.toBe(admittedContexts[2]);
    orchestrator.dispose();
  });

  it("copies shared-backed property bytes before owner handoff", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const sharedBytes = new Uint8Array(new SharedArrayBuffer(3));
    sharedBytes.set([1, 2, 3]);
    const producer = mutableMotionStartFixture(sharedBytes);
    let handoff: NativeOrchestratorReconcileResult | undefined;
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      reconciler: {
        reconcile: () => ({
          submission: Uint8Array.of(7),
          motionIntents: [producer.intent],
        }),
        dispose: () => undefined,
      },
      onMotionIntents: (result) => {
        handoff = result;
        sharedBytes.fill(9);
      },
    });

    await orchestrator.flush();

    const ownedBytes = requiredBytesProperty(
      requiredStartIntent(requiredReconcileResult(handoff)).from,
      "payload",
    );
    expect(ownedBytes).toEqual(Uint8Array.of(1, 2, 3));
    expect(ownedBytes.buffer).toBeInstanceOf(ArrayBuffer);
    expect(ownedBytes.buffer).not.toBe(sharedBytes.buffer);
    expect(fixture.commits).toEqual([Uint8Array.of(7)]);
    orchestrator.dispose();
  });

  it("rejects non-empty motion intents when no owner accepts the handoff", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const reconcilerDispose = vi.fn<() => void>();
    let reconciliations = 0;
    const allocator: MutationTransactionAllocator = {
      allocate: vi.fn<() => bigint>(() => 1n),
    };
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      transactionAllocator: allocator,
      reconciler: {
        reconcile: (_reason, context) => {
          reconciliations += 1;
          context.transactionAllocator.allocate();
          return motionReconcileResult(Uint8Array.of(7));
        },
        dispose: reconcilerDispose,
      },
    });

    const failure = requireError(await orchestrator.flush().catch((error: unknown) => error));

    expect(fixture.commits).toEqual([]);
    expect(failure).toBe(orchestrator.lastError);
    expect(failure.message).toBe("native reconciler returned motion intents without an owner");
    await expect(orchestrator.whenIdle()).rejects.toBe(failure);
    await expect(orchestrator.flush()).rejects.toBe(failure);
    source.emit(2n);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(orchestrator.closed).toBe(true);
    expect(reconciliations).toBe(1);
    expect(allocator.allocate).toHaveBeenCalledOnce();
    expect(reconcilerDispose).toHaveBeenCalledOnce();
    expect(source.disposed).toBe(true);
    expect(fixture.disposeCalls()).toBe(1);
  });

  it("rejects motion intents without a submission before owner handoff", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const onMotionIntents = vi.fn<(result: NativeOrchestratorReconcileResult) => void>();
    const reconcilerDispose = vi.fn<() => void>();
    let reconciliations = 0;
    const allocator: MutationTransactionAllocator = {
      allocate: vi.fn<() => bigint>(() => 1n),
    };
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      transactionAllocator: allocator,
      reconciler: {
        reconcile: (_reason, context) => {
          reconciliations += 1;
          context.transactionAllocator.allocate();
          return motionReconcileResult(null);
        },
        dispose: reconcilerDispose,
      },
      onMotionIntents,
    });

    const failure = requireError(await orchestrator.flush().catch((error: unknown) => error));

    expect(onMotionIntents).not.toHaveBeenCalled();
    expect(fixture.commits).toEqual([]);
    expect(failure).toBe(orchestrator.lastError);
    expect(failure.message).toBe("native reconciler returned motion intents without a submission");
    await expect(orchestrator.whenIdle()).rejects.toBe(failure);
    await expect(orchestrator.flush()).rejects.toBe(failure);
    source.emit(2n);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(orchestrator.closed).toBe(true);
    expect(reconciliations).toBe(1);
    expect(allocator.allocate).toHaveBeenCalledOnce();
    expect(reconcilerDispose).toHaveBeenCalledOnce();
    expect(source.disposed).toBe(true);
    expect(fixture.disposeCalls()).toBe(1);
  });

  it("preserves a motion owner failure and rejects its submission", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const failure = new Error("motion owner failed");
    const reconcilerDispose = vi.fn<() => void>();
    let reconciliations = 0;
    const allocator: MutationTransactionAllocator = {
      allocate: vi.fn<() => bigint>(() => 1n),
    };
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      transactionAllocator: allocator,
      reconciler: {
        reconcile: (_reason, context) => {
          reconciliations += 1;
          context.transactionAllocator.allocate();
          return motionReconcileResult(Uint8Array.of(7));
        },
        dispose: reconcilerDispose,
      },
      onMotionIntents: () => {
        throw failure;
      },
    });

    const rejected = await orchestrator.flush().catch((error: unknown) => error);

    expect(fixture.commits).toEqual([]);
    expect(rejected).toBe(failure);
    expect(orchestrator.lastError).toBe(failure);
    await expect(orchestrator.whenIdle()).rejects.toBe(failure);
    await expect(orchestrator.flush()).rejects.toBe(failure);
    source.emit(2n);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(orchestrator.closed).toBe(true);
    expect(reconciliations).toBe(1);
    expect(allocator.allocate).toHaveBeenCalledOnce();
    expect(reconcilerDispose).toHaveBeenCalledOnce();
    expect(source.disposed).toBe(true);
    expect(fixture.disposeCalls()).toBe(1);
  });

  it("rejects invalid raw-JS session ownership before subscription or wake-handler installation", () => {
    const fixture = fakeSession();
    let wakeHandlerCalls = 0;
    const session = {
      ...fixture.session,
      setWakeHandler: (): void => {
        wakeHandlerCalls += 1;
      },
    };
    let subscribeCalls = 0;
    const source: NativeOrchestratorSource = {
      subscribe: () => {
        subscribeCalls += 1;
        return () => undefined;
      },
      whenIdle: () => Promise.resolve(),
      dispose: () => undefined,
    };
    const rawOptions = {
      session,
      sessionOwnership: "not-a-real-owner",
      source,
      reconciler: {
        reconcile: () => null,
        dispose: () => undefined,
      },
    };

    const construct = (): void => {
      Reflect.apply(createNativeOrchestrator, undefined, [rawOptions]);
    };
    expect(construct).toThrowError(
      new TypeError('native sessionOwnership must be "app" or "caller"'),
    );
    expect(wakeHandlerCalls).toBe(0);
    expect(subscribeCalls).toBe(0);
    expect(fixture.disposeCalls()).toBe(0);
  });

  it("rolls back native ownership when source subscription fails", async () => {
    const sourceDispose = vi.fn<() => void>();
    const source: NativeOrchestratorSource = {
      subscribe: () => {
        throw new Error("source subscription failed");
      },
      whenIdle: () => Promise.resolve(),
      dispose: sourceDispose,
    };
    const fixture = fakeSession();
    const reconcilerDispose = vi.fn<() => void>();
    const reconciler = { dispose: reconcilerDispose, reconcile: () => null };
    let flushCalls = 0;

    expect(() =>
      createNativeOrchestrator({
        source,
        session: fixture.session,
        reconciler,
        beforeSessionDispose: () => {
          flushCalls += 1;
        },
      }),
    ).toThrow("source subscription failed");

    await Promise.resolve();
    expect(fixture.session.isDisposed()).toBe(true);
    expect(sourceDispose).toHaveBeenCalledTimes(1);
    expect(reconcilerDispose).toHaveBeenCalledTimes(1);
    expect(flushCalls).toBe(0);
  });

  it("coalesces initial and source work into one commit per reconciliation", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const reasons: string[] = [];
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      reconciler: {
        reconcile: (reason) => {
          reasons.push(reason.kind);
          return new Uint8Array([reasons.length]);
        },
        dispose: () => undefined,
      },
    });

    await orchestrator.flush();
    fixture.enqueue({ kind: "commit", transaction: "ack", nodeCount: 0 });
    await orchestrator.flush();
    expect(reasons).toEqual(["initial"]);
    source.emit(1n);
    source.emit(2n);
    await orchestrator.flush();

    expect(reasons).toEqual(["initial", "source"]);
    expect(fixture.commits).toEqual([new Uint8Array([1]), new Uint8Array([2])]);
    orchestrator.dispose();
    expect(source.disposed).toBe(true);
  });

  it("snapshots source reconciliation reasons before scheduling", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const sourceChange = { kind: "source" as const, source: "before" };
    const sourceChanges: Array<NativeOrchestratorSourceCommit["changes"][number]> = [sourceChange];
    const sourceCommit = {
      revision: 2n,
      changes: sourceChanges,
    } satisfies NativeOrchestratorSourceCommit;
    const sourceReasons: NativeOrchestratorSourceCommit[] = [];
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      reconciler: {
        reconcile: (reason) => recordSourceReason(sourceReasons, reason),
        dispose: () => undefined,
      },
    });

    await orchestrator.flush();
    source.emitCommit(sourceCommit);
    sourceChange.source = "after";
    sourceChanges.push({ kind: "stream", source: "after" });
    await orchestrator.flush();

    expect(sourceReasons).toEqual([
      {
        revision: 2n,
        changes: [{ kind: "source", source: "before" }],
      },
    ]);
    expect(Object.isFrozen(sourceReasons[0])).toBe(true);
    expect(Object.isFrozen(sourceReasons[0]?.changes)).toBe(true);
    expect(Object.isFrozen(sourceReasons[0]?.changes[0])).toBe(true);
    orchestrator.dispose();
  });

  it("waits for native worker completions before flush resolves", async () => {
    const source = new FakeSource();
    let disposed = false;
    let pending = 0;
    let wakeHandler: (() => void) | null = null;
    const events: NativeSemanticEvent[] = [];
    const session: NativeSessionHandle = {
      dispose: () => {
        disposed = true;
        pending = 0;
        events.length = 0;
      },
      close: () => {
        disposed = true;
        pending = 0;
        events.length = 0;
      },
      isDisposed: () => disposed,
      commit: () => {
        pending = 1;
        queueMicrotask(() => {
          pending = 0;
          events.push({ kind: "commit", transaction: "1", nodeCount: 0 });
          wakeHandler?.();
        });
        return { accepted: true, transaction: "1", queued: 1, woke: true };
      },
      drainEvents: (maximum) => events.splice(0, maximum),
      pendingEvents: () => pending + events.length,
      pendingReadyEvents: () => events.length,
      feedInput: () => 0,
      drainInputEvents: () => new Uint8Array(),
      pendingInputEvents: () => 0,
      pendingReadyInputEvents: () => 0,
      resize: () => ({ columns: 80, rows: 24, sequence: "1", woke: false }),
      drainOutput: () => new Uint8Array(),
      pendingOutput: () => 0,
      lastFrameRevision: () => null,
      diagnostics: () => ({
        disposed,
        pendingEvents: pending + events.length,
        pendingInputEvents: 0,
        pendingOutputBytes: 0,
        wakeCount: 1,
        lastFrameRevision: null,
      }),
      setWakeHandler: (handler) => {
        wakeHandler = handler;
      },
      wakeCount: () => 1,
    };
    const orchestrator = createNativeOrchestrator({
      source,
      session,
      reconciler: {
        reconcile: () => new Uint8Array([1]),
        dispose: () => undefined,
      },
    });

    await orchestrator.flush();

    expect(session.pendingEvents()).toBe(0);
    orchestrator.dispose();
  });

  it("waits for native worker completions before whenIdle resolves", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({ delayCommits: true });
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      reconciler: {
        reconcile: () => new Uint8Array([1]),
        dispose: () => undefined,
      },
    });

    const idle = orchestrator.whenIdle();
    let settled = false;
    void idle.then(
      () => {
        settled = true;
        return undefined;
      },
      () => {
        settled = true;
        return undefined;
      },
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);

    fixture.releaseDelayedCommits();
    await idle;
    expect(fixture.session.pendingEvents()).toBe(0);
    orchestrator.dispose();
  });

  it("coalesces high-concurrency flush calls onto one native reconciliation", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const reconcile = vi.fn<() => Uint8Array>(() => Uint8Array.of(1));
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      reconciler: {
        reconcile,
        dispose: () => undefined,
      },
    });

    await Promise.all(Array.from({ length: 1024 }, () => orchestrator.flush()));

    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(fixture.commits).toHaveLength(1);
    expect(fixture.session.pendingEvents()).toBe(0);
    orchestrator.dispose();
  });

  it("routes callback input through the native slice and resizes once", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const reasons: string[] = [];
    const scheduled: Array<() => void> = [];
    const registry = new NativeCallbackRegistry({
      scheduleMacrotask: (task) => scheduled.push(task),
    });
    const registration = registry.register(target, () => source.emit(3n));
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      callbackRegistry: registry,
      columns: 80,
      rows: 24,
      reconciler: {
        reconcile: (reason) => {
          reasons.push(reason.kind);
          return new Uint8Array([reasons.length]);
        },
        dispose: () => undefined,
      },
    });

    await orchestrator.flush();
    fixture.enqueueInput(encodedKey(registration.token));
    await orchestrator.wake();
    scheduled.shift()?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
    await orchestrator.flush();

    expect(reasons).toEqual(["initial", "source"]);
    expect(fixture.commits).toHaveLength(2);
    expect(fixture.resizes).toEqual([[80, 24]]);
    orchestrator.dispose();
  });

  it("does not commit after disposal while reconciliation is pending", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const controller = new AbortController();
    let release: (() => void) | undefined;
    const blocked = new Promise<Uint8Array>((resolve) => {
      release = () => resolve(new Uint8Array([9]));
    });
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      signal: controller.signal,
      reconciler: {
        reconcile: () => blocked,
        dispose: () => undefined,
      },
    });

    const idle = orchestrator.flush();
    await Promise.resolve();
    controller.abort();
    release?.();
    await idle;

    expect(fixture.commits).toHaveLength(0);
    expect(fixture.session.isDisposed()).toBe(true);
  });

  it("drops a reconciled commit invalidated before native admission", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    let invalidated = true;
    const submission = Uint8Array.of(7);
    const shouldAdmit = vi.fn<() => boolean>(() => !invalidated);
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      shouldAdmitCommit: shouldAdmit,
      reconciler: {
        reconcile: () => submission,
        dispose: () => undefined,
      },
    });

    await orchestrator.flush();
    expect(fixture.commits).toHaveLength(0);

    invalidated = false;
    source.emit(2n);
    await orchestrator.flush();
    expect(shouldAdmit).toHaveBeenCalledTimes(2);
    expect(fixture.commits).toEqual([Uint8Array.of(7)]);
    orchestrator.dispose();
  });

  it("canonicalizes a reconciled submission before admission and native commit", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const original = {
      bytes: Uint8Array.of(7),
      context: {
        sessionGeneration: "session-before",
        sceneRevision: "scene-before",
        rootEpoch: "root-before",
        columns: 80,
        rows: 24,
      },
    };
    let admittedBytes: Uint8Array | undefined;
    let committedBytes: Uint8Array | undefined;
    let retainedBytes: Uint8Array | undefined;
    const shouldAdmit = vi.fn<(submission: NativeCommitSubmission | Uint8Array) => boolean>(
      (submission) => {
        admittedBytes = committedSubmissionBytes(submission);
        admittedBytes[0] = 9;
        original.bytes[0] = 9;
        original.context.sceneRevision = "scene-after";
        return true;
      },
    );
    const orchestrator = createNativeOrchestrator({
      source,
      session: {
        ...fixture.session,
        commit: (bytes) => {
          committedBytes = bytes;
          const acknowledgement = fixture.session.commit(bytes);
          bytes[0] = 8;
          return acknowledgement;
        },
        commitWithContext: (bytes, _context) => {
          committedBytes = bytes;
          const acknowledgement = fixture.session.commit(bytes);
          bytes[0] = 8;
          return acknowledgement;
        },
      },
      shouldAdmitCommit: shouldAdmit,
      onCommitAdmitted: (_acknowledgement, submission) => {
        retainedBytes = requiredSubmissionBytes(submission);
      },
      reconciler: {
        reconcile: () => original,
        dispose: () => undefined,
      },
    });

    await orchestrator.flush();

    expect(shouldAdmit).toHaveBeenCalledTimes(1);
    expect(admittedBytes).not.toBe(committedBytes);
    expect(admittedBytes).toEqual(Uint8Array.of(9));
    expect(committedBytes).toEqual(Uint8Array.of(8));
    expect(retainedBytes).toEqual(Uint8Array.of(7));
    expect(fixture.commits).toEqual([Uint8Array.of(7)]);
    await orchestrator.disposeAsync();
  });

  it("rejects an accessor-backed reconciled submission before predicate or native commit", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const context = {
      sessionGeneration: "session",
      sceneRevision: "scene",
      rootEpoch: "root",
      columns: 80,
      rows: 24,
    };
    Object.defineProperty(context, "sceneRevision", {
      configurable: true,
      enumerable: true,
      get: () => "unexpected",
    });
    const shouldAdmit = vi.fn<() => boolean>(() => true);
    const errors: unknown[] = [];
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      shouldAdmitCommit: shouldAdmit,
      onError: (error) => {
        errors.push(error);
      },
      reconciler: {
        reconcile: () => ({ bytes: Uint8Array.of(1), context }),
        dispose: () => undefined,
      },
    });

    await orchestrator.flush();

    expect(shouldAdmit).not.toHaveBeenCalled();
    expect(fixture.commits).toHaveLength(0);
    expect(errors).toHaveLength(1);
    await orchestrator.disposeAsync();
  });

  it.each([
    {
      label: "malformed thrown value",
      thrown: Object.assign(new Error("malformed native commit failure"), { malformed: true }),
      expected: "malformed native commit failure",
    },
    {
      label: "unrelated native failure",
      thrown: new Error("unrelated native commit failure"),
      expected: "unrelated native commit failure",
    },
  ] as const)("fails closed without replay for a $label", async ({ thrown, expected }) => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const terminalFailures: unknown[] = [];
    let commitAttempts = 0;
    const session: NativeSessionHandle = {
      ...fixture.session,
      commit: () => {
        commitAttempts += 1;
        throw thrown;
      },
    };
    const orchestrator = createNativeOrchestrator({
      source,
      session,
      onTerminalFailure: (error) => {
        terminalFailures.push(error);
      },
      reconciler: {
        reconcile: () => Uint8Array.of(1),
        dispose: () => undefined,
      },
    });

    await expect(orchestrator.flush()).rejects.toThrow(expected);
    await expect(orchestrator.disposeAsync()).resolves.toBeUndefined();

    expect(commitAttempts).toBe(1);
    expect(orchestrator.closed).toBe(true);
    expect(terminalFailures).toHaveLength(1);
    expect(fixture.disposeCalls()).toBe(1);
    expect(source.disposed).toBe(true);
  });

  it("does not replay an unrelated commit exception when output recovery is live", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const terminalFailures: unknown[] = [];
    let commitAttempts = 0;
    const session: NativeSessionHandle = {
      ...fixture.session,
      commit: () => {
        commitAttempts += 1;
        fixture.setOutputRecoveryTransaction("failed");
        throw new Error("unrelated commit exception");
      },
    };
    const orchestrator = createNativeOrchestrator({
      source,
      session,
      onTerminalFailure: (error) => {
        terminalFailures.push(error);
      },
      reconciler: {
        reconcile: () => Uint8Array.of(1),
        dispose: () => undefined,
      },
    });

    await expect(orchestrator.flush()).rejects.toThrow("unrelated commit exception");
    await expect(orchestrator.disposeAsync()).resolves.toBeUndefined();

    expect(commitAttempts).toBe(1);
    expect(orchestrator.closed).toBe(true);
    expect(terminalFailures).toHaveLength(1);
    expect(fixture.disposeCalls()).toBe(1);
    expect(source.disposed).toBe(true);
  });

  it("queues only the exact pre-admission desynchronization rejection with live recovery", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const terminalFailures: unknown[] = [];
    let commitAttempts = 0;
    const session: NativeSessionHandle = {
      ...fixture.session,
      commit: () => {
        commitAttempts += 1;
        fixture.setOutputRecoveryTransaction("failed");
        throw new Error(outputDesynchronizedRejection);
      },
    };
    const orchestrator = createNativeOrchestrator({
      source,
      session,
      onTerminalFailure: (error) => {
        terminalFailures.push(error);
      },
      reconciler: {
        reconcile: () => Uint8Array.of(1),
        dispose: () => undefined,
      },
    });

    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(commitAttempts).toBe(1);
    expect(orchestrator.closed).toBe(false);
    expect(orchestrator.pending).toBe(true);
    expect(terminalFailures).toHaveLength(0);

    await expect(orchestrator.disposeAsync()).resolves.toBeUndefined();
    expect(fixture.disposeCalls()).toBe(1);
  });

  it("fails closed without replay when a context-bearing commit has no native context boundary", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const terminalFailures: unknown[] = [];
    const session: NativeSessionHandle = { ...fixture.session, commitWithContext: undefined };
    const orchestrator = createNativeOrchestrator({
      source,
      session,
      onTerminalFailure: (error) => {
        terminalFailures.push(error);
      },
      reconciler: {
        reconcile: () => ({
          bytes: Uint8Array.of(1),
          context: {
            sessionGeneration: "1",
            sceneRevision: "0",
            rootEpoch: "0",
            columns: 80,
            rows: 24,
          },
        }),
        dispose: () => undefined,
      },
    });

    await expect(orchestrator.flush()).rejects.toThrow(
      "native session cannot admit a context-bearing commit",
    );
    await expect(orchestrator.disposeAsync()).resolves.toBeUndefined();

    expect(fixture.commits).toHaveLength(0);
    expect(orchestrator.closed).toBe(true);
    expect(terminalFailures).toHaveLength(1);
    expect(fixture.disposeCalls()).toBe(1);
    expect(source.disposed).toBe(true);
  });

  it("fails closed before exceeding the applied-commit admission capacity", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({ appliedCommits: true });
    let releaseAcknowledgement: (() => void) | undefined;
    let acknowledgeStarted: (() => void) | undefined;
    const acknowledgementBlocked = new Promise<void>((resolve) => {
      releaseAcknowledgement = resolve;
    });
    const acknowledgementStarted = new Promise<void>((resolve) => {
      acknowledgeStarted = resolve;
    });
    const errors: unknown[] = [];
    let acknowledgements = 0;
    const reconcile = vi.fn<() => Uint8Array>();
    reconcile.mockImplementation(() => new Uint8Array([reconcile.mock.calls.length]));
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      maxPending: 1,
      onError: (error) => {
        errors.push(error);
      },
      onCommitAcknowledged: async () => {
        acknowledgements += 1;
        acknowledgeStarted?.();
        await acknowledgementBlocked;
      },
      reconciler: {
        reconcile,
        dispose: () => undefined,
      },
    });

    const initialFlush = orchestrator.flush();
    await acknowledgementStarted;
    source.emit(2n);
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(fixture.commits).toHaveLength(1);
    expect(orchestrator.closed).toBe(true);
    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toContain("admission capacity exhausted");

    releaseAcknowledgement?.();
    await expect(initialFlush).rejects.toThrow("admission capacity exhausted");
    expect(acknowledgements).toBe(1);
    await orchestrator.disposeAsync();
  });

  it("settles a failed native admission before admitting later work", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({ appliedCommits: true, drainErrorTransaction: "1" });
    const errors: unknown[] = [];
    const admissions: Array<readonly [string, string | undefined]> = [];
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      maxPending: 1,
      onCommitAdmitted: (acknowledgement, _submission, recoveryFor) => {
        admissions.push([acknowledgement.transaction, recoveryFor]);
      },
      onError: (error) => {
        errors.push(error);
      },
      onCommitFailure: () => Uint8Array.of(9),
      onCommitAcknowledged: () => undefined,
      reconciler: {
        reconcile: () => new Uint8Array([1]),
        dispose: () => undefined,
      },
    });

    await orchestrator.flush();
    expect(fixture.commits).toEqual([Uint8Array.of(1), Uint8Array.of(9)]);
    expect(admissions).toEqual([
      ["1", undefined],
      ["2", "1"],
    ]);
    expect(orchestrator.closed).toBe(false);

    source.emit(2n);
    await new Promise<void>((resolve) => setImmediate(resolve));
    await orchestrator.flush();

    expect(fixture.commits).toHaveLength(3);
    expect(orchestrator.closed).toBe(false);
    expect(errors).toHaveLength(0);
    await orchestrator.disposeAsync();
  });

  it("holds reconciliation, input, and resize behind an applied recovery witness", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({
      appliedCommits: true,
      drainErrorTransaction: "1",
    });
    const timeline: string[] = [];
    const reconcileReasons: string[] = [];
    const appliedReasons: string[] = [];
    const routedInput: number[] = [];
    let orchestrator: ReturnType<typeof createNativeOrchestrator> | undefined;
    orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onCommitAdmitted: (acknowledgement, _submission, recoveryFor) => {
        timeline.push(admissionLabel(acknowledgement, recoveryFor));
      },
      onCommitFailure: (_transaction, _recoveryRequired, error) => {
        timeline.push(`failure:${failureLabel(error)}`);
        source.emit(2n);
        fixture.enqueueInput(encodedKey(1n));
        orchestrator?.resize(100, 30, "physical");
        return Object.freeze({ submission: Uint8Array.of(9), recoveryFor: "1" });
      },
      onInput: (batch) => {
        routedInput.push(batch.events.length);
        timeline.push("input");
      },
      onResizeAcknowledged: (_acknowledgement, origin) => {
        timeline.push(`resize:${origin}`);
      },
      onCommitAcknowledged: (_acknowledgement, reason) => {
        appliedReasons.push(reason.kind);
        timeline.push(`applied:${_acknowledgement.transaction}`);
      },
      reconciler: {
        reconcile: (reason) => {
          reconcileReasons.push(reason.kind);
          return Uint8Array.of(reconcileReasons.length);
        },
        dispose: () => undefined,
      },
    });

    await orchestrator.flush();

    expect(fixture.commits).toEqual([Uint8Array.of(1), Uint8Array.of(9), Uint8Array.of(2)]);
    expect(routedInput).toEqual([1]);
    expect(fixture.resizes).toEqual([[100, 30]]);
    expect(reconcileReasons).toEqual(["initial", "source"]);
    expect(appliedReasons).toEqual(["initial", "source"]);
    expect(timeline.indexOf("applied:2")).toBeLessThan(timeline.indexOf("input"));
    expect(timeline.indexOf("applied:2")).toBeLessThan(timeline.indexOf("resize:physical"));
    expect(timeline).toContain("recovery-admitted:2");
    expect(orchestrator.closed).toBe(false);
    await orchestrator.disposeAsync();
  });

  it("publishes every successor in one recovery drain before replaying queued host work", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({
      appliedCommits: true,
      delayFirstCommit: true,
      drainErrorTransaction: "1",
      preserveEventsOnDrainError: true,
      prependCommitEvent: (commitNumber) => commitNumber === 3,
    });
    const timeline: string[] = [];
    let orchestrator: ReturnType<typeof createNativeOrchestrator> | undefined;
    let reconcileCount = 0;
    orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onCommitFailure: () => {
        timeline.push("failure");
        source.emit(3n);
        fixture.enqueueInput(encodedKey(1n));
        orchestrator?.resize(100, 30, "physical");
        return Object.freeze({ submission: Uint8Array.of(9), recoveryFor: "1" });
      },
      onInput: () => {
        timeline.push("input");
      },
      onResizeAcknowledged: () => {
        timeline.push("resize");
      },
      onCommitAcknowledged: (acknowledgement) => {
        timeline.push(`applied:${acknowledgement.transaction}`);
      },
      reconciler: {
        reconcile: (reason) => {
          reconcileCount += 1;
          timeline.push(`reconcile:${reason.kind}`);
          return Uint8Array.of(reconcileCount);
        },
        dispose: () => undefined,
      },
    });

    await new Promise<void>((resolve) => setImmediate(resolve));
    source.emit(2n);
    await new Promise<void>((resolve) => setImmediate(resolve));
    await orchestrator.flush();

    expect(fixture.commits).toEqual([
      Uint8Array.of(1),
      Uint8Array.of(2),
      Uint8Array.of(9),
      Uint8Array.of(3),
    ]);
    expect(fixture.commitDrainSizes).toContain(2);
    expect(timeline.indexOf("applied:3")).toBeLessThan(timeline.indexOf("applied:2"));
    expect(timeline.indexOf("applied:2")).toBeLessThan(timeline.indexOf("input"));
    expect(timeline.indexOf("applied:2")).toBeLessThan(timeline.indexOf("resize"));
    await orchestrator.disposeAsync();
  });

  it("keeps an in-flight source reconciliation reason when resize arrives during recovery", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({
      appliedCommits: true,
      delayFirstCommit: true,
      drainErrorTransaction: "1",
    });
    const reconcileReasons: string[] = [];
    let releaseSecond: ((value: Uint8Array) => void) | undefined;
    let secondStarted: (() => void) | undefined;
    const secondReconcileStarted = new Promise<void>((resolve) => {
      secondStarted = resolve;
    });
    const secondReconcile = new Promise<Uint8Array>((resolve) => {
      releaseSecond = resolve;
    });
    let orchestrator: ReturnType<typeof createNativeOrchestrator> | undefined;
    const reconciler = {
      reconcile: vi
        .fn<(reason: NativeOrchestratorReconcileReason) => Uint8Array | Promise<Uint8Array>>()
        .mockImplementationOnce((reason) => {
          reconcileReasons.push(reason.kind);
          return Uint8Array.of(reconcileReasons.length);
        })
        .mockImplementationOnce((reason) => {
          reconcileReasons.push(reason.kind);
          secondStarted?.();
          return secondReconcile;
        })
        .mockImplementation((reason) => {
          reconcileReasons.push(reason.kind);
          return Uint8Array.of(reconcileReasons.length);
        }),
      dispose: () => undefined,
    };
    orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onCommitFailure: () => {
        orchestrator?.resize(100, 30, "physical");
        releaseSecond?.(Uint8Array.of(2));
        return Object.freeze({ submission: Uint8Array.of(9), recoveryFor: "1" });
      },
      reconciler,
    });

    await new Promise<void>((resolve) => setImmediate(resolve));
    source.emit(2n);
    await secondReconcileStarted;
    fixture.releaseDelayedCommits();
    await orchestrator.wake();
    await orchestrator.flush();

    expect(reconcileReasons).toEqual(["initial", "source", "source"]);
    expect(fixture.commits).toEqual([
      Uint8Array.of(1),
      Uint8Array.of(9),
      Uint8Array.of(2),
      Uint8Array.of(3),
    ]);
    expect(fixture.resizes).toEqual([[100, 30]]);
    await orchestrator.disposeAsync();
  });

  it("queues a source reconciliation that races the native failure wake", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({ appliedCommits: true, delayFirstCommit: true });
    const commits: Uint8Array[] = [];
    const reconcilerCalls: string[] = [];
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onCommitFailure: () => Object.freeze({ submission: Uint8Array.of(9), recoveryFor: "1" }),
      onCommitAcknowledged: () => undefined,
      reconciler: {
        reconcile: (reason) => {
          reconcilerCalls.push(reason.kind);
          const bytes = Uint8Array.of(reconcilerCalls.length);
          commits.push(bytes);
          return bytes;
        },
        dispose: () => undefined,
      },
    });

    await new Promise<void>((resolve) => setImmediate(resolve));
    fixture.setOutputRecoveryTransaction("1");
    fixture.setDrainErrorTransaction("1");
    source.emit(2n);
    fixture.releaseDelayedCommits();
    await orchestrator.flush();

    expect(reconcilerCalls).toEqual(["initial", "source"]);
    expect(fixture.commits).toEqual([Uint8Array.of(1), Uint8Array.of(9), Uint8Array.of(2)]);
    expect(commits).toEqual([Uint8Array.of(1), Uint8Array.of(2)]);
    expect(orchestrator.closed).toBe(false);
    await orchestrator.disposeAsync();
  });

  it("drops an oversized submission before native admission", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({ appliedCommits: true, delayFirstCommit: true });
    const errors: unknown[] = [];
    const oversized = new Uint8Array(MAX_NATIVE_MUTATION_BATCH_BYTES + 1);
    const reconcile = vi
      .fn<() => Uint8Array>()
      .mockReturnValueOnce(Uint8Array.of(1))
      .mockReturnValue(oversized);
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onError: (error) => {
        errors.push(error);
      },
      onCommitFailure: () => Uint8Array.of(9),
      reconciler: {
        reconcile,
        dispose: () => undefined,
      },
    });

    await new Promise<void>((resolve) => setImmediate(resolve));
    source.emit(2n);
    await new Promise<void>((resolve) => setImmediate(resolve));
    fixture.setDrainErrorTransaction("1");
    fixture.releaseDelayedCommits();
    await orchestrator.flush();

    expect(fixture.commits).toEqual([Uint8Array.of(1), Uint8Array.of(9)]);
    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toContain("mutation batch limit");
    expect(orchestrator.closed).toBe(false);
    await orchestrator.disposeAsync();
  });

  it("preserves a source reason when resize races a live recovery barrier", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({ appliedCommits: true, delayFirstCommit: true });
    const reconcileReasons: string[] = [];
    let releaseSecond: ((value: Uint8Array) => void) | undefined;
    let secondStarted: (() => void) | undefined;
    const secondReconcileStarted = new Promise<void>((resolve) => {
      secondStarted = resolve;
    });
    const secondReconcile = new Promise<Uint8Array>((resolve) => {
      releaseSecond = resolve;
    });
    let orchestrator: ReturnType<typeof createNativeOrchestrator> | undefined;
    const reconciler = {
      reconcile: vi
        .fn<(reason: NativeOrchestratorReconcileReason) => Uint8Array | Promise<Uint8Array>>()
        .mockImplementationOnce((reason) => {
          reconcileReasons.push(reason.kind);
          return Uint8Array.of(reconcileReasons.length);
        })
        .mockImplementationOnce((reason) => {
          reconcileReasons.push(reason.kind);
          secondStarted?.();
          return secondReconcile;
        })
        .mockImplementation((reason) => {
          reconcileReasons.push(reason.kind);
          return Uint8Array.of(reconcileReasons.length);
        }),
      dispose: () => undefined,
    };
    orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onCommitFailure: () => Object.freeze({ submission: Uint8Array.of(9), recoveryFor: "1" }),
      reconciler,
    });

    await new Promise<void>((resolve) => setImmediate(resolve));
    source.emit(2n);
    await secondReconcileStarted;
    fixture.setOutputRecoveryTransaction("1");
    fixture.setDrainErrorTransaction("1");
    orchestrator.resize(100, 30, "physical");
    fixture.enqueue({ kind: "commit", transaction: "stale", nodeCount: 0 });
    releaseSecond?.(Uint8Array.of(2));
    await orchestrator.flush();

    expect(reconcileReasons).toEqual(["initial", "source", "source"]);
    expect(fixture.commits).toEqual([
      Uint8Array.of(1),
      Uint8Array.of(9),
      Uint8Array.of(2),
      Uint8Array.of(3),
    ]);
    expect(fixture.resizes).toEqual([[100, 30]]);
    await orchestrator.disposeAsync();
  });

  it("fails closed when a replay resize acknowledgement rejects after mixed successors queue", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({
      appliedCommits: true,
      delayFirstCommit: true,
      drainErrorTransaction: "1",
    });
    const reconcileReasons: string[] = [];
    const terminalFailures: unknown[] = [];
    const routedInput: number[] = [];
    let releaseSecond: ((value: Uint8Array) => void) | undefined;
    let secondStarted: (() => void) | undefined;
    const secondReconcileStarted = new Promise<void>((resolve) => {
      secondStarted = resolve;
    });
    const secondReconcile = new Promise<Uint8Array>((resolve) => {
      releaseSecond = resolve;
    });
    let resizeStarted: (() => void) | undefined;
    const resizeReplayStarted = new Promise<void>((resolve) => {
      resizeStarted = resolve;
    });
    let rejectResizeAcknowledgement: (() => void) | undefined;
    const resizeAcknowledgement = new Promise<never>((_resolve, reject) => {
      rejectResizeAcknowledgement = () => reject(new Error("replay resize acknowledgement failed"));
    });
    let orchestrator: ReturnType<typeof createNativeOrchestrator> | undefined;
    const reconciler = {
      reconcile: vi
        .fn<(reason: NativeOrchestratorReconcileReason) => Uint8Array | Promise<Uint8Array>>()
        .mockImplementationOnce((reason) => {
          reconcileReasons.push(reason.kind);
          return Uint8Array.of(1);
        })
        .mockImplementationOnce((reason) => {
          reconcileReasons.push(reason.kind);
          secondStarted?.();
          return secondReconcile;
        })
        .mockImplementation((reason) => {
          reconcileReasons.push(reason.kind);
          return Uint8Array.of(reconcileReasons.length);
        }),
      dispose: () => undefined,
    };
    orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onCommitFailure: () => {
        fixture.enqueueInput(encodedKey(1n));
        orchestrator?.resize(100, 30, "physical");
        releaseSecond?.(Uint8Array.of(2));
        return Object.freeze({ submission: Uint8Array.of(9), recoveryFor: "1" });
      },
      onInput: (batch) => {
        routedInput.push(batch.events.length);
      },
      onResizeAcknowledged: async () => {
        resizeStarted?.();
        await resizeAcknowledgement;
      },
      onTerminalFailure: (error) => {
        terminalFailures.push(error);
      },
      reconciler,
    });

    await new Promise<void>((resolve) => setImmediate(resolve));
    source.emit(2n);
    await secondReconcileStarted;
    fixture.releaseDelayedCommits();
    await resizeReplayStarted;

    source.emit(3n);
    fixture.enqueueInput(encodedKey(2n));
    orchestrator.resize(120, 40, "physical");
    rejectResizeAcknowledgement?.();

    await expect(orchestrator.whenIdle()).rejects.toThrow("replay resize acknowledgement failed");
    await expect(orchestrator.flush()).rejects.toThrow("replay resize acknowledgement failed");
    await expect(orchestrator.disposeAsync()).rejects.toThrow(
      "replay resize acknowledgement failed",
    );

    expect(reconcileReasons).toEqual(["initial", "source"]);
    expect(fixture.commits).toEqual([Uint8Array.of(1), Uint8Array.of(9), Uint8Array.of(2)]);
    expect(routedInput).toEqual([1]);
    expect(fixture.resizes).toEqual([[100, 30]]);
    expect(terminalFailures).toHaveLength(1);
    expect(fixture.disposeCalls()).toBe(1);
    expect(source.disposed).toBe(true);
  });

  it("fails closed when recovery-required output has no admitted recovery submission", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({ appliedCommits: true, drainErrorTransaction: "1" });
    const errors: unknown[] = [];
    const terminalFailures: unknown[] = [];
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onCommitFailure: () => undefined,
      onTerminalFailure: (error) => {
        terminalFailures.push(error);
      },
      onCommitAcknowledged: () => undefined,
      onError: (error) => {
        errors.push(error);
      },
      reconciler: {
        reconcile: () => new Uint8Array([1]),
        dispose: () => undefined,
      },
    });

    await expect(orchestrator.flush()).rejects.toThrow("native output failed");
    await expect(orchestrator.whenIdle()).rejects.toThrow("native output failed");
    await expect(orchestrator.disposeAsync()).rejects.toThrow("native output failed");
    expect(orchestrator.closed).toBe(true);
    expect(fixture.session.isDisposed()).toBe(true);
    expect(errors.length).toBeGreaterThan(0);
    expect(terminalFailures).toEqual([expect.any(Error)]);
    expect(terminalFailures[0]).toMatchObject({ message: "native output failed" });
  });

  it("fails closed when a full-frame admission fails without recovery", async () => {
    const source = new FakeSource();
    const failure = new Error("native full-frame output failed");
    const fixture = fakeSession({
      appliedCommits: true,
      drainError: failure,
      drainErrorRequiresRecovery: false,
      drainErrorTransaction: "1",
    });
    const terminalFailures: unknown[] = [];
    const reconciler = {
      reconcile: () => ({
        bytes: Uint8Array.of(1),
        context: {
          sessionGeneration: "1",
          sceneRevision: "0",
          rootEpoch: "0",
          columns: 80,
          rows: 24,
          fullFrame: true,
        },
      }),
      dispose: () => undefined,
    };
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onTerminalFailure: (error) => {
        terminalFailures.push(error);
      },
      reconciler,
    });

    await expect(orchestrator.flush()).rejects.toBe(failure);
    await expect(orchestrator.whenIdle()).rejects.toBe(failure);
    await expect(orchestrator.flush()).rejects.toBe(failure);
    await Promise.allSettled([orchestrator.disposeAsync(), orchestrator.disposeAsync()]);

    expect(orchestrator.closed).toBe(true);
    expect(fixture.session.isDisposed()).toBe(true);
    expect(source.disposed).toBe(true);
    expect(terminalFailures).toEqual([failure]);
  });

  it("fails closed when a pending admission transaction is reused", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({
      appliedCommits: true,
      transactionForCommit: () => "reused",
    });
    let releaseAcknowledgement: (() => void) | undefined;
    let acknowledgeStarted: (() => void) | undefined;
    const acknowledgementBlocked = new Promise<void>((resolve) => {
      releaseAcknowledgement = resolve;
    });
    const acknowledgementStarted = new Promise<void>((resolve) => {
      acknowledgeStarted = resolve;
    });
    const errors: unknown[] = [];
    const acknowledgedTransactions: string[] = [];
    let outputDrains = 0;
    const reconcile = vi.fn<() => Uint8Array>();
    reconcile.mockImplementation(() => new Uint8Array([reconcile.mock.calls.length]));
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      beforeSessionDispose: () => {
        outputDrains += 1;
      },
      onError: (error) => {
        errors.push(error);
      },
      onCommitAcknowledged: async (_acknowledgement, _reason, applied) => {
        acknowledgedTransactions.push(applied.transaction);
        acknowledgeStarted?.();
        await acknowledgementBlocked;
      },
      reconciler: {
        reconcile,
        dispose: () => undefined,
      },
    });

    const initialFlush = orchestrator.flush();
    await acknowledgementStarted;
    source.emit(2n);
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(fixture.commits).toHaveLength(2);
    expect(orchestrator.closed).toBe(true);
    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toContain("admission transaction collision");
    expect(acknowledgedTransactions).toEqual(["reused"]);

    releaseAcknowledgement?.();
    await expect(initialFlush).rejects.toThrow("admission transaction collision");
    expect(acknowledgedTransactions).toEqual(["reused"]);
    await orchestrator.disposeAsync();
    expect(fixture.session.pendingEvents()).toBe(0);
    expect(outputDrains).toBe(0);
  });

  it("fails closed when admission publication throws", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({ appliedCommits: true });
    const errors: unknown[] = [];
    const terminalFailures: unknown[] = [];
    const publicationFailure = new Error("admission publication failed");
    let acknowledgements = 0;
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onError: (error) => {
        errors.push(error);
      },
      onCommitAdmitted: () => {
        throw publicationFailure;
      },
      onTerminalFailure: (error) => {
        terminalFailures.push(error);
      },
      onCommitAcknowledged: () => {
        acknowledgements += 1;
      },
      reconciler: {
        reconcile: () => new Uint8Array([1]),
        dispose: () => undefined,
      },
    });

    await expect(orchestrator.flush()).rejects.toThrow("admission observer failed");

    expect(fixture.commits).toHaveLength(1);
    expect(orchestrator.closed).toBe(true);
    expect(fixture.session.isDisposed()).toBe(true);
    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toContain("admission observer failed");
    expect(terminalFailures).toHaveLength(1);
    expect(terminalFailures[0]).toMatchObject({
      cause: publicationFailure,
      message: "native commit admission observer failed: <unprintable thrown value>",
      name: "NativeCommitAdmissionObserverError",
    });
    expect(errors[0]).toBe(terminalFailures[0]);
    expect(orchestrator.lastError).toBe(terminalFailures[0]);
    expect(acknowledgements).toBe(0);
    expect(fixture.session.pendingEvents()).toBe(0);
  });

  it("wraps a hostile observer error without losing its cause", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const thrown = hostileObserverError();
    const terminalFailures: unknown[] = [];
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onCommitAdmitted: () => {
        throw thrown;
      },
      onTerminalFailure: (error) => {
        terminalFailures.push(error);
      },
      reconciler: {
        reconcile: () => Uint8Array.of(1),
        dispose: () => undefined,
      },
    });

    const failure = await orchestrator.flush().catch((error: unknown) => error);

    const failureError = requireError(failure);
    expect(failureError.name).toBe("NativeCommitAdmissionObserverError");
    expect(failureError.message).toBe(
      "native commit admission observer failed: <unprintable thrown value>",
    );
    expect(failureError.cause).toBe(thrown);
    expect(terminalFailures).toHaveLength(1);
    expect(terminalFailures[0]).toBe(failure);
    expect(fixture.session.isDisposed()).toBe(true);
    await expect(orchestrator.disposeAsync()).resolves.toBeUndefined();
  });

  it("schedules fatal disposal without coercing an arbitrary observer value", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const hostile = coercionTrackingThrownValue();
    const terminalFailures: unknown[] = [];
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onCommitAdmitted: () => {
        throw hostile.thrown;
      },
      onTerminalFailure: (error) => {
        terminalFailures.push(error);
      },
      reconciler: {
        reconcile: () => Uint8Array.of(1),
        dispose: () => undefined,
      },
    });

    const failure = await orchestrator.flush().catch((error: unknown) => error);
    const failureError = requireError(failure);

    expect(failureError.name).toBe("NativeCommitAdmissionObserverError");
    expect(failureError.cause).toBe(hostile.thrown);
    expect(failureError.message).toBe(
      "native commit admission observer failed: <unprintable thrown value>",
    );
    expect(hostile.attempts()).toBe(0);
    expect(terminalFailures).toEqual([failure]);
    expect(fixture.session.isDisposed()).toBe(true);
    expect(fixture.disposeCalls()).toBe(1);
    await expect(orchestrator.flush()).rejects.toBe(failure);
    await expect(orchestrator.whenIdle()).rejects.toBe(failure);
    orchestrator.dispose();
    await expect(orchestrator.disposeAsync()).resolves.toBeUndefined();
    expect(terminalFailures).toHaveLength(1);
    expect(fixture.disposeCalls()).toBe(1);
  });

  it("fails closed once when acknowledgement observes a throwing proxy", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({ appliedCommits: true });
    const thrown = messageTrackingThrownValue();
    const terminalFailures: unknown[] = [];
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onCommitAcknowledged: () => {
        throw thrown.thrown;
      },
      onTerminalFailure: (error) => {
        terminalFailures.push(error);
      },
      reconciler: {
        reconcile: () => Uint8Array.of(1),
        dispose: () => undefined,
      },
    });

    const failure = await orchestrator.flush().catch((error: unknown) => error);
    const failureError = requireError(failure);

    expect(failureError.name).toBe("NativeCommitAdmissionObserverError");
    expect(failureError.message).toBe(
      "native commit admission observer failed: <unprintable thrown value>",
    );
    expect(failureError.cause).toBe(thrown.thrown);
    expect(thrown.attempts()).toBe(0);
    expect(terminalFailures).toEqual([failure]);
    expect(fixture.disposeCalls()).toBe(1);

    await expect(orchestrator.flush()).rejects.toBe(failure);
    await expect(orchestrator.whenIdle()).rejects.toBe(failure);
    orchestrator.dispose();
    await expect(orchestrator.disposeAsync()).rejects.toThrow("admission observer failed");

    expect(terminalFailures).toHaveLength(1);
    expect(fixture.disposeCalls()).toBe(1);
  });

  it("discards output when acknowledgement fails during ordinary disposal", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({ appliedCommits: true });
    const errors: unknown[] = [];
    const beforeSessionDispose = vi.fn<() => void>();
    const reconcilerDispose = vi.fn<() => void>();
    let acknowledgeStarted: (() => void) | undefined;
    let failAcknowledgement: (() => void) | undefined;
    const acknowledgementStarted = new Promise<void>((resolve) => {
      acknowledgeStarted = resolve;
    });
    const acknowledgementBlocked = new Promise<never>((_resolve, reject) => {
      failAcknowledgement = () => reject(new Error("acknowledgement callback failed"));
    });
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      beforeSessionDispose,
      onError: (error) => {
        errors.push(error);
      },
      onCommitAcknowledged: async () => {
        acknowledgeStarted?.();
        await acknowledgementBlocked;
      },
      reconciler: {
        reconcile: () => new Uint8Array([1]),
        dispose: reconcilerDispose,
      },
    });

    const flushing = orchestrator.flush();
    await acknowledgementStarted;
    orchestrator.dispose();
    failAcknowledgement?.();

    await expect(flushing).rejects.toThrow("native commit admission observer failed");
    await expect(orchestrator.disposeAsync()).rejects.toThrow(
      "native commit admission observer failed",
    );

    expect(beforeSessionDispose).not.toHaveBeenCalled();
    expect(
      errors.some((error) => String(error).includes("native commit admission observer failed")),
    ).toBe(true);
    expect(orchestrator.closed).toBe(true);
    expect(source.disposed).toBe(true);
    expect(reconcilerDispose).toHaveBeenCalledTimes(1);
    expect(fixture.session.isDisposed()).toBe(true);
    expect(fixture.session.pendingEvents()).toBe(0);
    expect(fixture.session.pendingInputEvents()).toBe(0);
  });

  it("isolates reconciliation errors and continues on the next source revision", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const errors: unknown[] = [];
    const reconcile = vi.fn<(reason: NativeOrchestratorReconcileReason) => Uint8Array>(
      (_reason) => new Uint8Array([2]),
    );
    reconcile.mockImplementationOnce(() => {
      throw new Error("render failed");
    });
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onError: (error) => {
        errors.push(error);
      },
      reconciler: {
        reconcile,
        dispose: () => undefined,
      },
    });

    await orchestrator.flush();
    source.emit(2n);
    await orchestrator.flush();

    expect(errors).toHaveLength(1);
    expect(fixture.commits).toEqual([new Uint8Array([2])]);
    orchestrator.dispose();
  });
});
