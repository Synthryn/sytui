import { describe, expect, it, vi } from "vitest";

import {
  createNativeFacadeCommitAdmissionHandler,
  handleNativeFacadeCommitAcknowledged,
  type NativeFacadePendingCommit,
  type NativeFacadePendingPublication,
  registerNativeFacadeCommit,
  registerNativeFacadeAppliedPublicationObserver,
} from "../src/native-facade-commit.ts";
import { handleNativeFacadeCommitFailure } from "../src/native-facade-recovery.ts";
import type {
  NativeAppliedCommit,
  NativeCommitContext,
  NativeCommitSubmission,
} from "../src/host/index.ts";
import {
  decodeSliceMutationBatch,
  encodeSliceMutationBatch,
  decodeSliceMutationCommit,
  encodeSliceMutationCommit,
} from "../src/jsx/index.ts";

type NativeFacadeRecovery = NonNullable<ReturnType<typeof handleNativeFacadeCommitFailure>>;

function assertRecovery(
  recovery: ReturnType<typeof handleNativeFacadeCommitFailure>,
): asserts recovery is NativeFacadeRecovery {
  if (recovery === undefined) throw new Error("expected a recovery plan");
}

function pendingCommit(transaction: bigint): NativeFacadePendingCommit {
  return Object.freeze({
    bytes: encodeSliceMutationBatch({
      revision: { major: 0, minor: 1 },
      operations: [{ kind: "commit", transaction }],
    }),
    context: Object.freeze({
      sessionGeneration: "1",
      sceneRevision: transaction.toString(10),
      rootEpoch: transaction.toString(10),
      columns: 80,
      rows: 24,
    }),
  });
}

function pendingContext(): NativeCommitContext {
  return {
    sessionGeneration: "1",
    sceneRevision: "2",
    rootEpoch: "3",
    columns: 80,
    rows: 24,
    frame: "frame",
    targetBindings: [{ publicNode: "public", nativeNode: "native", generation: "1" }],
    overlays: [
      {
        kind: "rectangle" as const,
        id: "overlay",
        owner: "owner",
        x: 1,
        y: 2,
        width: 3,
        height: 4,
        zIndex: 5,
        clipToOwner: true,
      },
    ],
    colorDepth: "truecolor",
    noColor: false,
    profile: { kind: "ansi", colorDepth: "truecolor", noColor: false, osc8: true },
    unicodeProfile: "sytui-unicode-17-narrow-v1",
    capabilitySnapshot: {
      routeGeneration: "route",
      evidence: [
        {
          feature: "mouse",
          state: "observed",
          source: "probe",
          routeGeneration: "route",
          recognition: "confirmed",
          conflict: false,
        },
      ],
    },
    modes: { alternateScreen: true, bracketedPaste: true, cursor: true, mouse: true },
    fullFrame: true,
    recoveryOfTransaction: "1",
  };
}

function pendingSubmission(context: NativeCommitContext): NativeCommitSubmission {
  return { bytes: Uint8Array.of(1), context };
}

function acknowledgementRetirementFixture() {
  const initial = pendingCommit(1n);
  const pending = { ...initial, context: { ...initial.context, frame: "frame" } };
  const pendingCommits = new Map<string, NativeFacadePendingCommit>();
  const register = (): (() => void) =>
    registerNativeFacadeAppliedPublicationObserver(
      pendingCommits,
      () => undefined,
      () => undefined,
      () => false,
    );
  const retire = register();
  const outputEntered = Promise.withResolvers<void>();
  const releaseOutput = Promise.withResolvers<void>();
  const discards: boolean[] = [];
  const accepted = vi.fn<(commit: NativeAppliedCommit) => void>();
  const settle = vi.fn<() => void>();
  const handle = (transaction = "1"): Promise<void> => {
    pendingCommits.set(transaction, pending);
    return handleNativeFacadeCommitAcknowledged({
      acknowledgement: { accepted: true, transaction },
      applied: { ...pending.context, transaction },
      kind: "motion",
      abortedRootEpochs: new Set<string>(),
      pendingCommits,
      output: {
        removeRootEpoch: () => undefined,
        queue: async (_watermark, discard = false) => {
          discards.push(discard);
          outputEntered.resolve();
          await releaseOutput.promise;
          return { watermarkSettled: true };
        },
        settle,
        remember: () => undefined,
      },
      onNativeOutputCorrelation: undefined,
      onAcceptedMotionCommit: accepted,
      disposed: () => false,
      failure: () => null,
      currentArtifacts: undefined,
      deferPublicationUntilCommit: false,
      interaction: undefined,
      onPublished: () => undefined,
      pendingPublications: [],
      routeBridge: null,
      nativeRecoveryTransactions: new Set<string>(),
      recoverableOutputFailure: () => null,
      clearRecoverableOutputFailure: () => undefined,
    });
  };
  return {
    context: pending.context,
    register,
    retire,
    outputEntered,
    releaseOutput,
    discards,
    accepted,
    settle,
    handle,
  };
}

describe("native facade recovery", () => {
  it("discards acknowledgements arriving after publication retirement", async () => {
    const fixture = acknowledgementRetirementFixture();
    fixture.retire();
    fixture.releaseOutput.resolve();
    await fixture.handle();

    expect(fixture.discards).toEqual([true]);
    expect(fixture.accepted).not.toHaveBeenCalled();
    expect(fixture.settle).not.toHaveBeenCalled();
  });

  it("does not publish a held acknowledgement after publication retirement", async () => {
    const fixture = acknowledgementRetirementFixture();
    const handling = fixture.handle();
    try {
      await fixture.outputEntered.promise;
      fixture.retire();
    } finally {
      fixture.releaseOutput.resolve();
      await handling;
    }

    expect(fixture.discards).toEqual([false, true]);
    expect(fixture.accepted).not.toHaveBeenCalled();
    expect(fixture.settle).not.toHaveBeenCalled();
  });

  it("keeps an old acknowledgement retired when its publication owner is replaced", async () => {
    const fixture = acknowledgementRetirementFixture();
    const handling = fixture.handle();
    try {
      await fixture.outputEntered.promise;
      fixture.retire();
      const removeReplacement = fixture.register();
      try {
        fixture.releaseOutput.resolve();
        await handling;
        expect(fixture.discards).toEqual([false, true]);
        expect(fixture.accepted).not.toHaveBeenCalled();
        expect(fixture.settle).not.toHaveBeenCalled();

        fixture.retire();
        await fixture.handle("2");
        expect(fixture.discards).toEqual([false, true, false]);
        expect(fixture.accepted).toHaveBeenCalledExactlyOnceWith({
          ...fixture.context,
          transaction: "2",
        });
        expect(fixture.settle).toHaveBeenCalledOnce();
      } finally {
        removeReplacement();
      }
    } finally {
      fixture.releaseOutput.resolve();
      await handling;
    }
  });

  it("skips contextual motion admissions but rejects unrelated facade commits", () => {
    const pending = pendingCommit(1n);
    const pendingCommitQueue = [pending];
    const pendingCommits = new Map<string, NativeFacadePendingCommit>();
    const handler = createNativeFacadeCommitAdmissionHandler({
      abortedRootEpochs: new Set(),
      abortedRecoveryTransactions: new Set(),
      nativeRecoveryTransactions: new Set(),
      pendingCommitQueue,
      pendingCommits,
    });

    const motionSubmission: NativeCommitSubmission = {
      bytes: Uint8Array.of(9),
      context: { ...pending.context, fullFrame: true, recoveryOfTransaction: "1" },
    };
    handler(
      { accepted: true, transaction: "2", queued: 1, woke: true },
      motionSubmission,
      undefined,
      "motion",
    );

    expect(pendingCommitQueue).toEqual([pending]);
    expect(pendingCommits).toEqual(new Map());
    expect(() =>
      handler({ accepted: true, transaction: "3", queued: 1, woke: true }, motionSubmission),
    ).toThrow("native admission cannot be linked to its retained commit");
    handler(
      { accepted: true, transaction: "1", queued: 1, woke: true },
      {
        bytes: pending.bytes,
        context: pending.context,
      },
    );
    expect(pendingCommitQueue).toEqual([]);
    expect(pendingCommits.get("1")).toMatchObject({ context: pending.context });
  });

  it("clears facade state after a non-recovery full-frame failure", () => {
    const failure = new Error("native full-frame output failed");
    const pending: NativeFacadePendingCommit = Object.freeze({
      bytes: Uint8Array.of(1),
      context: Object.freeze({
        sessionGeneration: "1",
        sceneRevision: "0",
        rootEpoch: "0",
        columns: 80,
        rows: 24,
        fullFrame: true,
      }),
    });
    const pendingCommits = new Map<string, NativeFacadePendingCommit>([["1", pending]]);
    const pendingCommitQueue: NativeFacadePendingCommit[] = [pending];
    const pendingPublications: NativeFacadePendingPublication[] = [
      {
        evidence: {
          sessionGeneration: "1",
          sceneRevision: "0",
          targets: [],
          commit: {
            acknowledged: true,
            transaction: "1",
            sessionGeneration: "1",
            sceneRevision: "0",
            rootEpoch: "0",
            viewport: { columns: 80, rows: 24 },
          },
        },
        rootEpoch: "0",
      },
    ];
    const recoveryTransactions = new Set(["1"]);
    const recoverableError = vi.fn<(error: unknown) => void>();

    expect(
      handleNativeFacadeCommitFailure({
        transaction: "1",
        recoveryRequired: false,
        error: failure,
        pendingCommits,
        pendingCommitQueue,
        pendingPublications,
        recoveryTransactions,
        onRecoverableError: recoverableError,
      }),
    ).toBeUndefined();
    expect(pendingCommits.size).toBe(0);
    expect(pendingCommitQueue).toEqual([]);
    expect(pendingPublications).toEqual([]);
    expect(recoveryTransactions.size).toBe(0);
    expect(recoverableError).not.toHaveBeenCalled();
  });

  it.each([0, 5_000])(
    "re-encodes recovery for %i children with a fresh transaction and preserves lineage",
    (children) => {
      const originalBytes = encodeSliceMutationCommit({
        revision: { major: 0, minor: 1 },
        operations: [
          {
            kind: "create-root",
            handle: { session: 1n, node: 1n, generation: 1n },
          },
          ...Array.from({ length: children }, (_, index) => ({
            kind: "create-view" as const,
            handle: { session: 1n, node: BigInt(index + 2), generation: 1n },
            parent: { session: 1n, node: 1n, generation: 1n },
          })),
          { kind: "commit", transaction: 1n },
        ],
      });
      const pending: NativeFacadePendingCommit = Object.freeze({
        bytes: originalBytes,
        context: Object.freeze({
          sessionGeneration: "1",
          sceneRevision: "2",
          rootEpoch: "3",
          columns: 80,
          rows: 24,
        }),
      });
      const pendingCommits = new Map<string, NativeFacadePendingCommit>([["1", pending]]);
      const recovery = handleNativeFacadeCommitFailure({
        transaction: "1",
        recoveryRequired: true,
        error: new Error("native output failed"),
        pendingCommits,
        pendingCommitQueue: [],
        pendingPublications: [],
        recoveryTransactions: new Set<string>(),
        onRecoverableError: () => undefined,
      });
      assertRecovery(recovery);
      expect(recovery.recoveryFor).toBe("1");
      expect(recovery.submission.bytes).not.toEqual(originalBytes);
      expect(decodeSliceMutationCommit(recovery.submission.bytes).operations.slice(0, -1)).toEqual(
        decodeSliceMutationCommit(originalBytes).operations.slice(0, -1),
      );
      expect(decodeSliceMutationCommit(recovery.submission.bytes).operations.at(-1)).toEqual({
        kind: "commit",
        transaction: 2n,
      });
      expect(recovery.submission.context).toMatchObject({
        fullFrame: true,
        recoveryOfTransaction: "1",
      });
    },
  );
  it("drops only a full frame that a newer applied commit superseded", () => {
    const stale = new Error(
      "SYTUI_NAPI_INVALID_STATE: native commit is stale after a newer commit was applied; submit a new commit",
    );
    const fullFrame: NativeFacadePendingCommit = Object.freeze({
      bytes: Uint8Array.of(1),
      context: Object.freeze({
        sessionGeneration: "1",
        sceneRevision: "5",
        rootEpoch: "5",
        columns: 80,
        rows: 24,
        fullFrame: true,
      }),
    });
    const newer = pendingCommit(6n);
    const pendingCommits = new Map<string, NativeFacadePendingCommit>([
      ["5", fullFrame],
      ["6", newer],
    ]);
    const pendingCommitQueue: NativeFacadePendingCommit[] = [newer];

    expect(
      handleNativeFacadeCommitFailure({
        transaction: "5",
        recoveryRequired: false,
        error: stale,
        pendingCommits,
        pendingCommitQueue,
        pendingPublications: [],
        recoveryTransactions: new Set(),
        onRecoverableError: vi.fn<(error: unknown) => void>(),
      }),
    ).toBeUndefined();

    expect([...pendingCommits.keys()]).toEqual(["6"]);
    expect(pendingCommitQueue).toEqual([newer]);
  });

  it("keeps the queue when a newer applied commit overtakes a recovery replay", () => {
    const stale = new Error(
      "SYTUI_NAPI_INVALID_STATE: native commit is stale after a newer commit was applied; submit a new commit",
    );
    const replay = pendingCommit(2n);
    const newer = pendingCommit(3n);
    const pendingCommits = new Map<string, NativeFacadePendingCommit>([
      ["2", replay],
      ["3", newer],
    ]);
    const pendingCommitQueue: NativeFacadePendingCommit[] = [newer];
    const recoveryTransactions = new Set(["2"]);

    expect(
      handleNativeFacadeCommitFailure({
        transaction: "2",
        recoveryRequired: false,
        error: stale,
        pendingCommits,
        pendingCommitQueue,
        pendingPublications: [],
        recoveryTransactions,
        onRecoverableError: vi.fn<(error: unknown) => void>(),
      }),
    ).toBeUndefined();

    expect([...pendingCommits.keys()]).toEqual(["3"]);
    expect(pendingCommitQueue).toEqual([newer]);
    expect(recoveryTransactions.size).toBe(0);
  });

  it("skips transactions already retained or queued when allocating recovery", () => {
    const failed = pendingCommit(1n);
    const retained = pendingCommit(2n);
    const queued = pendingCommit(3n);
    const recovery = handleNativeFacadeCommitFailure({
      transaction: "1",
      recoveryRequired: true,
      error: new Error("native output failed"),
      pendingCommits: new Map<string, NativeFacadePendingCommit>([
        ["1", failed],
        ["2", retained],
      ]),
      pendingCommitQueue: [queued],
      pendingPublications: [],
      recoveryTransactions: new Set<string>(),
      onRecoverableError: () => undefined,
    });

    assertRecovery(recovery);
    expect(decodeSliceMutationBatch(recovery.submission.bytes).operations.at(-1)).toEqual({
      kind: "commit",
      transaction: 4n,
    });
  });

  it("matches detached admissions across the complete native context", () => {
    const pending: NativeFacadePendingCommit = {
      bytes: Uint8Array.of(1),
      context: pendingContext(),
    };
    const queue = [pending];
    const admitted = new Map<string, NativeFacadePendingCommit>();

    registerNativeFacadeCommit("1", queue, admitted, pendingSubmission(pendingContext()));

    expect(queue).toEqual([]);
    expect(admitted.get("1")).toMatchObject({ bytes: Uint8Array.of(1) });
  });

  it("does not match detached admissions with different context metadata", () => {
    const pending: NativeFacadePendingCommit = {
      bytes: Uint8Array.of(1),
      context: pendingContext(),
    };
    const replacement: NativeCommitContext = { ...pendingContext(), profile: { kind: "plain" } };
    const queue = [pending];
    const admitted = new Map<string, NativeFacadePendingCommit>();

    expect(() =>
      registerNativeFacadeCommit("1", queue, admitted, pendingSubmission(replacement)),
    ).toThrow("native admission cannot be linked to its retained commit");
    expect(queue).toEqual([pending]);
    expect(admitted).toEqual(new Map());
  });
});
