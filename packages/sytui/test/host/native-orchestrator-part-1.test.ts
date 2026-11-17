import { FakeSource, fakeSession, target } from "./native-orchestrator-fixtures.ts";
import { describe, expect, it, vi } from "vitest";

import type {
  NativeMotionCancelIntent,
  NativeMotionStartIntent,
  MutationTransactionAllocator,
} from "../../src/jsx/index.ts";
import {
  createNativeOrchestrator,
  normalizeNativeOrchestratorReconcileResult,
  type NativeOrchestratorReconcileResult,
  type NativeOrchestratorSourceCommit,
  type NativeOrchestratorSource,
  type NativeSessionHandle,
  type NativeSemanticEvent,
} from "../../src/host/index.ts";
import type { NativeCommitSubmission } from "../../src/host/native.ts";

import {
  cancelMotionIntents,
  motionReconcileResult,
  mutableMotionStartFixture,
  mutateMotionStartFixture,
  requiredStartIntent,
  requiredReconcileResult,
  requiredBytesProperty,
  requiredPropertyValue,
  recordSourceReason,
  requireError,
} from "./native-orchestrator-support.ts";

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
        frameWarnings: [],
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
});
