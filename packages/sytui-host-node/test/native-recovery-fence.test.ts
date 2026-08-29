import { describe, expect, it } from "vitest";

import type {
  NativeCommitContext,
  NativeCommitSubmission,
  NativeInputAdmission,
  NativeInputRecord,
} from "../src/native.ts";
import { NativeRecoveryFence } from "../src/native-recovery-fence.ts";
import type { SemanticEventBatch } from "../src/event-decoder.ts";
import {
  MAX_NATIVE_MUTATION_BATCH_BYTES,
  MAX_NATIVE_RECOVERY_GRAPH_BYTES,
  MAX_NATIVE_RECOVERY_RETAINED_BYTES,
  cloneNativeCommitSubmission,
} from "../src/native-recovery-snapshot.ts";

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

function requireValue<Value>(value: Value | null): Value {
  if (value === null) throw new Error("expected a value");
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

type ReplayFailureKind = "submission" | "input" | "resize";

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
      if (kind === "input") throw failure;
    },
    deliverRecords: () => {
      attempts.inputs += 1;
      if (kind === "input") throw failure;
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

describe("native recovery fence", () => {
  it("bounds each retained submission and their aggregate bytes", () => {
    const { fence } = fenceFixture(cloneReason);
    const token = fence.begin("failed", new Error("output failed"));
    expect(token).not.toBeNull();

    expect(
      fence.queueSubmission(new Uint8Array(MAX_NATIVE_MUTATION_BATCH_BYTES + 1), {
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
    const spoofedOversized = new Uint8Array(MAX_NATIVE_MUTATION_BATCH_BYTES + 1);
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
    targetBindings[0].nativeNode = "mutated";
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
    admission.transaction = "transaction-after";

    await fence.resume(token);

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

  it.each<ReplayFailureKind>(["submission", "input", "resize"])(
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
