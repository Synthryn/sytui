import { at } from "../../src/runtime/indexed.ts";
import { describe, expect, it } from "vitest";

import type {
  NativeCommitContext,
  NativeCommitSubmission,
  NativeInputAdmission,
  NativeInputRecord,
} from "../../src/host/native.ts";
import type { NativeHitTestReceipt } from "../../src/host/native-public-types.ts";
import {
  attachNativeRecordHitTest,
  nativeRecordHitTest,
  nativeRecordRouteCancellation,
  nativeEventRouteCancellation,
} from "../../src/host/native-input-private.ts";
import { NativeRecoveryFence } from "../../src/host/native-recovery-fence.ts";
import type { SemanticEventBatch } from "../../src/host/event-decoder.ts";
import {
  MAX_NATIVE_MUTATION_COMMIT_BYTES,
  MAX_NATIVE_RECOVERY_GRAPH_BYTES,
  MAX_NATIVE_RECOVERY_RETAINED_BYTES,
  cloneNativeCommitSubmission,
} from "../../src/host/native-recovery-snapshot.ts";

const batch: SemanticEventBatch = Object.freeze({
  revision: Object.freeze({ major: 0, minor: 1 }),
  events: Object.freeze([]),
});

type RecoveryReason = Readonly<{
  readonly label: string;
  readonly metadata: Readonly<{ readonly value: string }>;
}>;

function fenceFixture(reasonSnapshot: (reason: RecoveryReason) => RecoveryReason) {
  const admitted: Array<{ readonly bytes: number; readonly reason: RecoveryReason }> = [];
  const fence = new NativeRecoveryFence<RecoveryReason>({
    maxPending: 8,
    isClosed: () => false,
    snapshotReason: reasonSnapshot,
    admitSubmission: (submission, reason) => {
      const bytes =
        submission instanceof Uint8Array ? submission.byteLength : submission.bytes.byteLength;
      admitted.push({ bytes, reason });
    },
    deliverBatch: (_batch, _admissions) => undefined,
    deliverRecords: (_records, _admissions) => undefined,
    replayResize: () => Promise.resolve(),
    onReplayError: (error) => {
      throw error;
    },
    onReleased: () => undefined,
  });
  return { admitted, fence };
}

function cloneReason(reason: RecoveryReason): RecoveryReason {
  return Object.freeze({
    label: reason.label,
    metadata: Object.freeze({ value: reason.metadata.value }),
  });
}

function nativePublication(transaction: string) {
  return {
    acknowledged: true as const,
    transaction,
    sessionGeneration: "1",
    sceneRevision: "11",
    rootEpoch: "12",
    viewport: { columns: 80, rows: 24 },
  };
}

function nativeTextRecord(sequence: string, text: string): NativeInputRecord {
  return {
    sequence,
    routeGeneration: "native-source",
    event: { type: "text", text, routeGeneration: "native-source" },
    target: null,
  };
}

function requireValue<Value>(value: Value | null | undefined): Value {
  if (value === null || value === undefined) throw new Error("expected a value");
  return value;
}

function requireContextSubmission(
  submission: NativeCommitSubmission | Uint8Array,
): NativeCommitSubmission & { readonly context: NativeCommitContext } {
  if (!isContextSubmission(submission)) throw new Error("expected a context-bearing submission");
  return submission;
}

function committedSubmissionBytes(submission: NativeCommitSubmission | Uint8Array): Uint8Array {
  return "bytes" in submission ? submission.bytes : submission;
}

function isContextSubmission(
  submission: NativeCommitSubmission | Uint8Array,
): submission is NativeCommitSubmission & { readonly context: NativeCommitContext } {
  return !(submission instanceof Uint8Array) && submission.context !== undefined;
}

type ReplayFailureKind = "submission" | "resize";

interface ReplayFixture {
  readonly fence: NativeRecoveryFence<string>;
  readonly token: NonNullable<ReturnType<NativeRecoveryFence<string>["begin"]>>;
  readonly attempts: {
    submissions: number;
    inputs: number;
    resizes: number;
    releases: number;
  };
  readonly errors: unknown[];
  readonly failure: Error;
}

function requireRecoveryToken(
  fence: NativeRecoveryFence<string>,
  failure: Error,
): NonNullable<ReturnType<NativeRecoveryFence<string>["begin"]>> {
  const token = fence.begin("failed", failure);
  if (token === null) throw new Error("expected a recovery token");
  if (!fence.setRecoveryTransaction("failed", "recovery")) {
    throw new Error("expected a recovery transaction");
  }
  return token;
}

function replayFixture(kind: ReplayFailureKind): ReplayFixture {
  const failure = new Error(`${kind} replay failed`);
  const attempts = { submissions: 0, inputs: 0, resizes: 0, releases: 0 };
  const errors: unknown[] = [];
  let closed = false;
  const fence = new NativeRecoveryFence<string>({
    maxPending: 8,
    isClosed: () => closed,
    admitSubmission: () => {
      attempts.submissions += 1;
      if (kind === "submission") throw failure;
    },
    deliverBatch: () => {
      attempts.inputs += 1;
    },
    deliverRecords: () => {
      attempts.inputs += 1;
    },
    replayResize: () => {
      attempts.resizes += 1;
      if (kind === "resize") throw failure;
      return Promise.resolve();
    },
    onReplayError: (error) => errors.push(error),
    onReleased: () => {
      attempts.releases += 1;
    },
  });
  const token = requireRecoveryToken(fence, failure);
  expect(fence.queueSubmission(Uint8Array.of(1), "first")).toBe(true);
  expect(fence.queueSubmission(Uint8Array.of(2), "second")).toBe(true);
  expect(fence.routeBatch(batch, undefined)).toBeUndefined();
  expect(fence.routeBatch(batch, undefined)).toBeUndefined();
  return { fence, token, attempts, errors, failure };
}

function mixedRootFenceFixture(kind: "records" | "semantic") {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const seen: string[] = [];
  const cancelledAfterDelivery: boolean[] = [];
  let activeCancelled: (() => boolean) | undefined;
  const deliver = async (sequences: readonly string[], cancelled: () => boolean): Promise<void> => {
    seen.push(...sequences);
    if (sequences[0] === "1") {
      activeCancelled = cancelled;
      entered.resolve();
      await release.promise;
    }
    cancelledAfterDelivery.push(cancelled());
  };
  const fence = new NativeRecoveryFence<string>({
    maxPending: 2,
    isClosed: () => false,
    admitSubmission: () => undefined,
    deliverBatch: (value) =>
      deliver(
        value.events.map((event) => event.sequence.toString()),
        () => value.events.some((event) => nativeEventRouteCancellation(event)?.cancelled === true),
      ),
    deliverRecords: (records) =>
      deliver(
        records.map((record) => record.sequence),
        () => records.some((record) => nativeRecordRouteCancellation(record)?.cancelled === true),
      ),
    replayResize: () => Promise.resolve(),
    onReplayError: (error) => {
      throw error;
    },
    onReleased: () => undefined,
  });
  fence.attachPublicationAuthority();
  fence.notifyPublished(nativePublication("11"));
  const admissions = [
    { sequence: "1", transaction: "11", sceneRevision: "11", rootEpoch: "10" },
    { sequence: "2", transaction: "12", sceneRevision: "12", rootEpoch: "20" },
    { sequence: "3", transaction: "11", sceneRevision: "11", rootEpoch: "10" },
  ];
  return {
    fence,
    entered,
    release,
    seen,
    cancelledAfterDelivery,
    activeCancelled: () => activeCancelled?.(),
    enqueue: () =>
      kind === "records"
        ? fence.routeRecords(
            [nativeTextRecord("1", "a"), nativeTextRecord("2", "b"), nativeTextRecord("3", "c")],
            admissions,
          )
        : fence.routeBatch(
            {
              revision: { major: 0, minor: 1 },
              events: admissions.map((admission) => ({
                kind: "resize" as const,
                sequence: BigInt(admission.sequence),
                columns: 80,
                rows: 24,
              })),
            },
            admissions,
          ),
  };
}

describe("native recovery fence", () => {
  it("bounds each retained submission and their aggregate bytes", () => {
    const { fence } = fenceFixture(cloneReason);
    const token = fence.begin("failed", new Error("output failed"));
    expect(token).not.toBeNull();

    expect(
      fence.queueSubmission(new Uint8Array(MAX_NATIVE_MUTATION_COMMIT_BYTES + 1), {
        label: "too-large",
        metadata: { value: "unused" },
      }),
    ).toBe(false);
    expect(
      fence.queueSubmission(new Uint8Array(MAX_NATIVE_RECOVERY_RETAINED_BYTES - 1), {
        label: "first",
        metadata: { value: "retained" },
      }),
    ).toBe(true);
    expect(
      fence.queueSubmission(Uint8Array.of(1, 2), {
        label: "aggregate-overflow",
        metadata: { value: "discarded" },
      }),
    ).toBe(false);
    fence.clear();
  });

  it("uses intrinsic bytes and keeps the aggregate bound during replay", async () => {
    const firstLength = Math.floor(MAX_NATIVE_RECOVERY_RETAINED_BYTES / 2) + 1;
    const second = new Uint8Array(firstLength);
    const spoofedOversized = new Uint8Array(MAX_NATIVE_MUTATION_COMMIT_BYTES + 1);
    Object.defineProperty(spoofedOversized, "byteLength", { value: 1 });
    const admitted: number[] = [];
    let fence: NativeRecoveryFence<RecoveryReason> | undefined;
    fence = new NativeRecoveryFence<RecoveryReason>({
      maxPending: 8,
      isClosed: () => false,
      snapshotReason: cloneReason,
      admitSubmission: () => {
        admitted.push(firstLength);
        expect(
          fence?.queueSubmission(second, {
            label: "reentrant",
            metadata: { value: "rejected" },
          }),
        ).toBe(false);
      },
      deliverBatch: () => undefined,
      deliverRecords: () => undefined,
      replayResize: () => Promise.resolve(),
      onReplayError: (error) => {
        throw error;
      },
      onReleased: () => undefined,
    });
    const token = requireValue(fence.begin("failed", new Error("output failed")));
    expect(fence.setRecoveryTransaction("failed", "recovery")).toBe(true);

    const firstReason = { label: "first", metadata: { value: "retained" } };
    expect(fence.queueSubmission(spoofedOversized, firstReason)).toBe(false);
    const unspoofedFirst = new Uint8Array(firstLength);
    expect(fence.queueSubmission(unspoofedFirst, firstReason)).toBe(true);
    await fence.resume(token);

    expect(admitted).toEqual([firstLength]);
  });

  it("rejects accessor-backed context snapshots before retention", () => {
    const { fence } = fenceFixture(cloneReason);
    expect(fence.begin("failed", new Error("output failed"))).not.toBeNull();
    const context = {
      sessionGeneration: "session",
      sceneRevision: "scene",
      rootEpoch: "root",
      columns: 80,
      rows: 24,
    } satisfies NativeCommitContext;
    Object.defineProperty(context, "sceneRevision", {
      configurable: true,
      enumerable: true,
      get: () => "mutable",
    });

    expect(
      fence.queueSubmission(
        { bytes: Uint8Array.of(1), context },
        {
          label: "accessor",
          metadata: { value: "rejected" },
        },
      ),
    ).toBe(false);
    fence.clear();
  });

  it("retains immutable context and reason snapshots until replay", async () => {
    const { admitted, fence } = fenceFixture(cloneReason);
    const token = requireValue(fence.begin("failed", new Error("output failed")));
    expect(fence.setRecoveryTransaction("failed", "recovery")).toBe(true);

    const targetBinding = {
      publicNode: "public-before",
      nativeNode: "native-before",
      generation: "1",
    };
    const targetBindings = [targetBinding];
    const overlay = {
      kind: "rectangle" as const,
      id: "overlay-before",
      owner: "owner-before",
      x: 1,
      y: 2,
      width: 3,
      height: 4,
      zIndex: 5,
      clipToOwner: true,
    };
    const overlays = [overlay];
    const capabilityEvidence = {
      feature: "mouse",
      state: "observed" as const,
      source: "probe" as const,
      routeGeneration: "route-before",
      recognition: "confirmed" as const,
      conflict: false,
    };
    const evidence = [capabilityEvidence];
    const profile = {
      kind: "terminfo" as const,
      name: "xterm-before",
      colorDepth: "truecolor" as const,
      noColor: false,
      osc8: true,
    };
    const context = {
      sessionGeneration: "session-before",
      sceneRevision: "scene-before",
      rootEpoch: "root-before",
      columns: 80,
      rows: 24,
      frame: "frame-before",
      targetBindings,
      overlays,
      profile,
      capabilitySnapshot: { routeGeneration: "route-before", evidence },
      modes: { alternateScreen: true, bracketedPaste: true, cursor: true, mouse: true },
      fullFrame: true,
      recoveryOfTransaction: "failed",
    } satisfies NativeCommitContext;
    const reason = {
      label: "reason-before",
      metadata: { value: "metadata-before" },
    };
    const submission = { bytes: Uint8Array.of(7), context };

    expect(fence.queueSubmission(submission, reason)).toBe(true);
    targetBinding.publicNode = "public-after";
    overlay.owner = "owner-after";
    capabilityEvidence.routeGeneration = "route-after";
    profile.name = "xterm-after";
    context.sessionGeneration = "session-after";
    reason.metadata.value = "metadata-after";

    await fence.resume(token);

    expect(admitted).toHaveLength(1);
    expect(admitted[0]?.reason).toEqual({
      label: "reason-before",
      metadata: { value: "metadata-before" },
    });
    expect(Object.isFrozen(admitted[0]?.reason)).toBe(true);
  });

  it("deep-copies the context passed to a retained submission", () => {
    const targetBindings = [{ publicNode: "public", nativeNode: "native", generation: "1" }];
    const context = {
      sessionGeneration: "session",
      sceneRevision: "scene",
      rootEpoch: "root",
      columns: 80,
      rows: 24,
      targetBindings,
    } satisfies NativeCommitContext;
    const copy = cloneNativeCommitSubmission({ bytes: Uint8Array.of(1), context });
    const contextSubmission = requireContextSubmission(copy);
    at(targetBindings, 0).nativeNode = "mutated";
    expect(contextSubmission.context.targetBindings?.[0]?.nativeNode).toBe("native");
    expect(Object.isFrozen(copy)).toBe(true);
    expect(Object.isFrozen(contextSubmission.context)).toBe(true);
    expect(Object.isFrozen(contextSubmission.context.targetBindings)).toBe(true);
    expect(Object.isFrozen(contextSubmission.context.targetBindings?.[0])).toBe(true);
  });

  it("does not release replayed submission bytes more than once", async () => {
    const length = MAX_NATIVE_RECOVERY_RETAINED_BYTES / 2;
    const reason = { label: "replay", metadata: { value: "retained" } };
    const admitted: number[] = [];
    let fence: NativeRecoveryFence<RecoveryReason> | undefined;
    fence = new NativeRecoveryFence<RecoveryReason>({
      maxPending: 8,
      isClosed: () => false,
      snapshotReason: cloneReason,
      admitSubmission: (submission) => {
        admitted.push(committedSubmissionBytes(submission).byteLength);
        expect(
          fence?.queueSubmission(new Uint8Array(length + 1), {
            label: "overflow",
            metadata: { value: "rejected" },
          }),
        ).toBe(false);
      },
      deliverBatch: () => undefined,
      deliverRecords: () => undefined,
      replayResize: () => Promise.resolve(),
      onReplayError: (error) => {
        throw error;
      },
      onReleased: () => undefined,
    });
    const token = requireValue(fence.begin("failed", new Error("output failed")));
    expect(fence.setRecoveryTransaction("failed", "recovery")).toBe(true);
    expect(fence.queueSubmission(new Uint8Array(length), reason)).toBe(true);
    expect(fence.queueSubmission(new Uint8Array(length), reason)).toBe(true);

    await fence.resume(token);

    expect(admitted).toEqual([length, length]);
  });

  it("waits for an asynchronous admission before replaying the next submission", async () => {
    const order: string[] = [];
    const releases: Array<() => void> = [];
    const gates = [
      () =>
        new Promise<void>((resolve) => {
          releases.push(() => {
            order.push("end 1");
            resolve();
          });
        }),
    ];
    const fence = new NativeRecoveryFence<RecoveryReason>({
      maxPending: 8,
      isClosed: () => false,
      snapshotReason: cloneReason,
      admitSubmission: (submission) => {
        const length = committedSubmissionBytes(submission).byteLength;
        order.push(`start ${String(length)}`);
        return gates[length - 1]?.();
      },
      deliverBatch: () => undefined,
      deliverRecords: () => undefined,
      replayResize: () => Promise.resolve(),
      onReplayError: (error) => {
        throw error;
      },
      onReleased: () => undefined,
    });
    const reason = { label: "replay", metadata: { value: "retained" } };
    const token = requireValue(fence.begin("failed", new Error("output failed")));
    expect(fence.setRecoveryTransaction("failed", "recovery")).toBe(true);
    expect(fence.queueSubmission(new Uint8Array(1), reason)).toBe(true);
    expect(fence.queueSubmission(new Uint8Array(2), reason)).toBe(true);

    const resumed = fence.resume(token);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(order).toEqual(["start 1"]);
    releases[0]?.();
    await resumed;

    expect(order).toEqual(["start 1", "end 1", "start 2"]);
  });

  it("charges recovery inputs against the shared byte budget and releases replayed work", async () => {
    const { fence } = fenceFixture(cloneReason);
    const reason = { label: "input", metadata: { value: "retained" } };
    const inputBatch: SemanticEventBatch = {
      revision: { major: 0, minor: 1 },
      events: [{ kind: "resize", sequence: 1n, columns: 80, rows: 24 }],
    };
    expect(fence.begin("failed", new Error("output failed"))).not.toBeNull();
    expect(
      fence.queueSubmission(new Uint8Array(MAX_NATIVE_RECOVERY_RETAINED_BYTES - 1), reason),
    ).toBe(true);
    expect(fence.routeBatch(inputBatch, undefined)).toBe(false);
    fence.clear();

    const token = requireValue(fence.begin("failed-again", new Error("output failed again")));
    expect(fence.setRecoveryTransaction("failed-again", "recovery-again")).toBe(true);
    expect(fence.queueSubmission(Uint8Array.of(1), reason)).toBe(true);
    expect(fence.routeBatch(inputBatch, undefined)).toBeUndefined();
    await fence.resume(token);
    await fence.drainDeferredInputs();

    const released = requireValue(fence.begin("released", new Error("output failed once more")));
    expect(fence.setRecoveryTransaction("released", "recovery-released")).toBe(true);
    expect(
      fence.queueSubmission(new Uint8Array(MAX_NATIVE_RECOVERY_RETAINED_BYTES - 1), reason),
    ).toBe(true);
    await fence.resume(released);
  });

  it("deep-copies recovery input records, events, and admissions", async () => {
    let deliveredBatch: SemanticEventBatch | undefined;
    let deliveredRecords: readonly NativeInputRecord[] | undefined;
    let deliveredAdmissions: readonly NativeInputAdmission[] | undefined;
    const fence = new NativeRecoveryFence<RecoveryReason>({
      maxPending: 8,
      isClosed: () => false,
      snapshotReason: cloneReason,
      admitSubmission: () => undefined,
      deliverBatch: (receivedBatch, admissions) => {
        deliveredBatch = receivedBatch;
        deliveredAdmissions = admissions;
      },
      deliverRecords: (records, admissions) => {
        deliveredRecords = records;
        deliveredAdmissions = admissions;
      },
      replayResize: () => Promise.resolve(),
      onReplayError: (error) => {
        throw error;
      },
      onReleased: () => undefined,
    });
    const token = requireValue(fence.begin("failed", new Error("output failed")));
    expect(fence.setRecoveryTransaction("failed", "recovery")).toBe(true);
    const inputBatch = {
      revision: { major: 0, minor: 1 },
      events: [
        {
          kind: "resize",
          sequence: 1n,
          columns: 80,
          rows: 24,
        },
      ],
    } satisfies SemanticEventBatch;
    const record = {
      sequence: "1",
      routeGeneration: "before",
      event: { type: "text", routeGeneration: "before", text: "before" },
      target: {
        session: "session-before",
        node: "node-before",
        generation: "generation-before",
      },
    } satisfies NativeInputRecord;
    const recordTarget = record.target;
    const hitTest = {
      sequence: "1",
      admissionId: "admission-before",
      transaction: "transaction-before",
      sessionGeneration: "session-before",
      sceneRevision: "scene-before",
      rootEpoch: "root-before",
      pointerId: "1",
      target: { session: "session-before", node: "node-before", generation: "generation-before" },
      owner: { session: "session-before", node: "node-before", generation: "generation-before" },
      column: 2,
      row: 3,
      visibleRect: { column: 1, row: 2, width: 4, height: 5 },
      layer: "content" as const,
      paintOrder: 6,
      captured: false,
      selectionStartAllowed: true,
    } satisfies NativeHitTestReceipt;
    attachNativeRecordHitTest(record, hitTest);
    const admission = {
      sequence: "1",
      admissionId: "admission-before",
      transaction: "transaction-before",
      sceneRevision: "scene-before",
      rootEpoch: "root-before",
    } satisfies NativeInputAdmission;
    expect(fence.routeBatch(inputBatch, [admission])).toBeUndefined();
    expect(fence.routeRecords([record], [admission])).toBeUndefined();
    inputBatch.revision.major = 9;
    inputBatch.events[0] = { kind: "resize", sequence: 2n, columns: 1, rows: 1 };
    record.routeGeneration = "after";
    record.event.text = "after";
    recordTarget.node = "node-after";
    hitTest.column = 9;
    hitTest.target.node = "node-after";
    admission.transaction = "transaction-after";

    await fence.resume(token);
    await fence.drainDeferredInputs();

    expect(deliveredBatch).toEqual({
      revision: { major: 0, minor: 1 },
      events: [{ kind: "resize", sequence: 1n, columns: 80, rows: 24 }],
    });
    expect(deliveredRecords).toEqual([
      {
        sequence: "1",
        routeGeneration: "before",
        event: { type: "text", routeGeneration: "before", text: "before" },
        target: { session: "session-before", node: "node-before", generation: "generation-before" },
      },
    ]);
    const deliveredRecord = requireValue(deliveredRecords?.[0]);
    expect(nativeRecordHitTest(deliveredRecord)).toEqual({
      sequence: "1",
      admissionId: "admission-before",
      transaction: "transaction-before",
      sessionGeneration: "session-before",
      sceneRevision: "scene-before",
      rootEpoch: "root-before",
      pointerId: "1",
      target: { session: "session-before", node: "node-before", generation: "generation-before" },
      owner: { session: "session-before", node: "node-before", generation: "generation-before" },
      column: 2,
      row: 3,
      visibleRect: { column: 1, row: 2, width: 4, height: 5 },
      layer: "content",
      paintOrder: 6,
      captured: false,
      selectionStartAllowed: true,
    });
    expect(deliveredAdmissions).toEqual([
      {
        sequence: "1",
        admissionId: "admission-before",
        transaction: "transaction-before",
        sceneRevision: "scene-before",
        rootEpoch: "root-before",
      },
    ]);
    expect(Object.isFrozen(deliveredBatch)).toBe(true);
    expect(Object.isFrozen(deliveredBatch?.revision)).toBe(true);
    expect(Object.isFrozen(deliveredBatch?.events)).toBe(true);
    expect(Object.isFrozen(deliveredBatch?.events[0])).toBe(true);
    expect(Object.isFrozen(deliveredRecords)).toBe(true);
    expect(Object.isFrozen(deliveredRecords?.[0])).toBe(true);
    expect(Object.isFrozen(deliveredRecords?.[0]?.event)).toBe(true);
    expect(Object.isFrozen(deliveredAdmissions)).toBe(true);
    expect(Object.isFrozen(deliveredAdmissions?.[0])).toBe(true);
  });

  it("barriers semantic batches and native records on the same publication watermark", async () => {
    const delivered: string[] = [];
    const fence = new NativeRecoveryFence<string>({
      maxPending: 8,
      isClosed: () => false,
      admitSubmission: () => undefined,
      deliverBatch: () => {
        delivered.push("batch");
      },
      deliverRecords: () => {
        delivered.push("records");
      },
      replayResize: () => Promise.resolve(),
      onReplayError: (error) => {
        throw error;
      },
      onReleased: () => undefined,
    });
    const admission: NativeInputAdmission = {
      sequence: "1",
      admissionId: "admission-1",
      transaction: "12",
      sceneRevision: "11",
      rootEpoch: "12",
    };
    const semanticBatch: SemanticEventBatch = {
      revision: { major: 0, minor: 1 },
      events: [{ kind: "resize", sequence: 1n, columns: 80, rows: 24 }],
    };
    const record: NativeInputRecord = {
      sequence: "1",
      routeGeneration: "native-source",
      event: { type: "text", text: "x", routeGeneration: "native-source" },
      target: null,
    };

    fence.attachPublicationAuthority();
    fence.notifyPublished(nativePublication("11"));
    expect(fence.routeBatch(semanticBatch, [admission])).toBeUndefined();
    expect(fence.routeRecords([record], [admission])).toBeUndefined();
    await fence.drainDeferredInputs();
    expect(delivered).toEqual([]);

    fence.notifyPublished(nativePublication("12"));
    await fence.drainDeferredInputs();
    expect(delivered).toEqual(["batch", "records"]);
  });

  it("releases contiguous record watermarks independently without reordering", async () => {
    const delivered: string[] = [];
    const fence = new NativeRecoveryFence<string>({
      maxPending: 8,
      isClosed: () => false,
      admitSubmission: () => undefined,
      deliverBatch: () => undefined,
      deliverRecords: (records) => {
        delivered.push(...records.map((record) => record.sequence));
      },
      replayResize: () => Promise.resolve(),
      onReplayError: (error) => {
        throw error;
      },
      onReleased: () => undefined,
    });
    fence.attachPublicationAuthority();
    fence.notifyPublished(nativePublication("11"));
    expect(
      fence.routeRecords(
        [nativeTextRecord("1", "old"), nativeTextRecord("2", "new")],
        [
          { sequence: "1", transaction: "11", sceneRevision: "11", rootEpoch: "12" },
          { sequence: "2", transaction: "12", sceneRevision: "11", rootEpoch: "12" },
        ],
      ),
    ).toBeUndefined();

    await fence.drainDeferredInputs();
    expect(delivered).toEqual(["1"]);
    fence.notifyPublished(nativePublication("12"));
    await fence.drainDeferredInputs();
    expect(delivered).toEqual(["1", "2"]);
  });

  it("releases contiguous semantic watermarks independently without reordering", async () => {
    const delivered: string[] = [];
    const fence = new NativeRecoveryFence<string>({
      maxPending: 8,
      isClosed: () => false,
      admitSubmission: () => undefined,
      deliverBatch: (receivedBatch) => {
        delivered.push(receivedBatch.events.map((event) => event.sequence.toString(10)).join(","));
      },
      deliverRecords: () => undefined,
      replayResize: () => Promise.resolve(),
      onReplayError: (error) => {
        throw error;
      },
      onReleased: () => undefined,
    });
    const batchValue: SemanticEventBatch = {
      revision: { major: 0, minor: 1 },
      events: [
        { kind: "resize", sequence: 1n, columns: 80, rows: 24 },
        { kind: "resize", sequence: 2n, columns: 80, rows: 24 },
      ],
    };
    fence.attachPublicationAuthority();
    fence.notifyPublished(nativePublication("11"));
    expect(
      fence.routeBatch(batchValue, [
        { sequence: "1", transaction: "11", sceneRevision: "11", rootEpoch: "12" },
        { sequence: "2", transaction: "12", sceneRevision: "11", rootEpoch: "12" },
      ]),
    ).toBeUndefined();

    await fence.drainDeferredInputs();
    expect(delivered).toEqual(["1"]);
    fence.notifyPublished(nativePublication("12"));
    await fence.drainDeferredInputs();
    expect(delivered).toEqual(["1", "2"]);
  });

  it.each(["records", "semantic"] as const)(
    "delivers %s input in order when the frame some of it was read under is given up",
    async (kind) => {
      const fixture = mixedRootFenceFixture(kind);
      expect(fixture.enqueue()).toBeUndefined();
      const drain = fixture.fence.drainDeferredInputs();
      await fixture.entered.promise;
      const idle = fixture.fence.whenInputsHandled();
      fixture.fence.withdrawRoot("20");
      expect(fixture.activeCancelled()).toBe(false);
      expect(fixture.fence.hasInputWork()).toBe(true);
      fixture.release.resolve();
      await drain;
      await idle;
      expect(fixture.seen).toEqual(["1", "2", "3"]);
      expect(fixture.cancelledAfterDelivery).toEqual([false, false, false]);
      expect(fixture.fence.hasInputWork()).toBe(false);
    },
  );

  it("rejects oversized deferred input payloads before retention", () => {
    const { fence } = fenceFixture(cloneReason);
    const record: NativeInputRecord = {
      sequence: "1",
      routeGeneration: "native-source",
      event: {
        type: "paste",
        text: "x".repeat(MAX_NATIVE_RECOVERY_GRAPH_BYTES + 1),
        routeGeneration: "native-source",
      },
      target: null,
    };
    expect(
      fence.routeRecords(
        [record],
        [{ sequence: "1", transaction: "1", sceneRevision: "1", rootEpoch: "1" }],
      ),
    ).toBe(false);
    expect(fence.hasInputWork()).toBe(false);
  });

  it("keeps active snapshots charged until cancelled input callbacks settle", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    // Each record is just over half the graph budget at the per-string length cap.
    const recordText = "x".repeat(4_194_304);
    let attempts = 0;
    const fence = new NativeRecoveryFence<string>({
      maxPending: 4,
      isClosed: () => false,
      admitSubmission: () => undefined,
      deliverBatch: () => undefined,
      deliverRecords: async () => {
        attempts += 1;
        entered.resolve();
        await release.promise;
      },
      replayResize: () => Promise.resolve(),
      onReplayError: (error) => {
        throw error;
      },
      onReleased: () => undefined,
    });
    const largeRecord = (sequence: string): NativeInputRecord => ({
      sequence,
      routeGeneration: "native-source",
      event: { type: "paste", text: recordText, routeGeneration: "native-source" },
      target: null,
    });
    expect(fence.routeRecords([largeRecord("1")], undefined)).toBeUndefined();
    const draining = fence.drainDeferredInputs();
    await entered.promise;

    expect(fence.cancelInputs()).toBe(true);
    expect(fence.routeRecords([largeRecord("2")], undefined)).toBe(false);
    release.resolve();
    await draining;

    expect(fence.routeRecords([largeRecord("2")], undefined)).toBeUndefined();
    await fence.drainDeferredInputs();
    expect(attempts).toBe(2);
    expect(fence.hasInputWork()).toBe(false);
  });

  it("releases failed input work without replaying its callback", async () => {
    const failure = new Error("input route failed");
    const errors: unknown[] = [];
    let attempts = 0;
    const fence = new NativeRecoveryFence<string>({
      maxPending: 4,
      isClosed: () => false,
      admitSubmission: () => undefined,
      deliverBatch: () => undefined,
      deliverRecords: () => {
        attempts += 1;
        throw failure;
      },
      replayResize: () => Promise.resolve(),
      onReplayError: (error) => errors.push(error),
      onReleased: () => undefined,
    });
    const record: NativeInputRecord = {
      sequence: "1",
      routeGeneration: "native-source",
      event: { type: "text", text: "x", routeGeneration: "native-source" },
      target: null,
    };
    expect(fence.routeRecords([record], undefined)).toBeUndefined();

    await expect(fence.drainDeferredInputs()).rejects.toBe(failure);
    await fence.drainDeferredInputs();
    await fence.whenInputsHandled();

    expect(attempts).toBe(1);
    expect(errors).toEqual([failure]);
    expect(fence.hasInputWork()).toBe(false);
  });

  it("rejects accessor-backed recovery input without retaining it", () => {
    const { fence } = fenceFixture(cloneReason);
    const token = requireValue(fence.begin("failed", new Error("output failed")));
    expect(fence.setRecoveryTransaction("failed", "recovery")).toBe(true);
    const target = { session: 1n, node: 2n, generation: 3n };
    Object.defineProperty(target, "node", {
      configurable: true,
      enumerable: true,
      get: () => 2n,
    });
    const inputBatch = {
      revision: { major: 0, minor: 1 },
      events: [
        {
          kind: "focus" as const,
          sequence: 1n,
          target,
          focused: true,
        },
      ],
    } satisfies SemanticEventBatch;

    expect(fence.routeBatch(inputBatch, undefined)).toBe(false);
    expect(token.inputs).toHaveLength(0);
    fence.clear();
  });

  it("bounds reason graph bytes independently of mutation bytes", () => {
    const { fence } = fenceFixture(cloneReason);
    expect(fence.begin("failed", new Error("output failed"))).not.toBeNull();
    const oversizedReason = {
      label: "x".repeat(Math.ceil(MAX_NATIVE_RECOVERY_GRAPH_BYTES / 2)),
      metadata: { value: "x".repeat(Math.ceil(MAX_NATIVE_RECOVERY_GRAPH_BYTES / 2)) },
    };
    expect(fence.queueSubmission(Uint8Array.of(1), oversizedReason)).toBe(false);
    fence.clear();
  });

  it.each<ReplayFailureKind>(["submission", "resize"])(
    "retains the barrier and stops after a %s replay failure",
    async (kind) => {
      const fixture = replayFixture(kind);

      await expect(fixture.fence.resume(fixture.token)).rejects.toBe(fixture.failure);

      expect(fixture.fence.paused).toBe(true);
      expect(fixture.errors).toEqual([fixture.failure]);
      expect(fixture.attempts.releases).toBe(0);
      expect(fixture.fence.queueSubmission(Uint8Array.of(3), "late")).toBe(false);
      expect(fixture.fence.routeBatch(batch, undefined)).toBe(false);
      expect(fixture.fence.routeRecords([], undefined)).toBe(false);

      const attempts = { ...fixture.attempts };
      await expect(fixture.fence.resume(fixture.token)).rejects.toBe(fixture.failure);
      expect(fixture.attempts).toEqual(attempts);
    },
  );

  it("retains the barrier when release notification throws", async () => {
    const failure = new Error("release notification failed");
    const errors: unknown[] = [];
    const fence = new NativeRecoveryFence<string>({
      maxPending: 4,
      isClosed: () => false,
      admitSubmission: () => undefined,
      deliverBatch: () => undefined,
      deliverRecords: () => undefined,
      replayResize: () => Promise.resolve(),
      onReplayError: (error) => errors.push(error),
      onReleased: () => {
        throw failure;
      },
    });
    const token = requireRecoveryToken(fence, failure);

    await expect(fence.resume(token)).rejects.toBe(failure);
    expect(fence.paused).toBe(true);
    expect(errors).toEqual([failure]);

    await expect(fence.resume(token)).rejects.toBe(failure);
    expect(errors).toEqual([failure]);
  });
});
