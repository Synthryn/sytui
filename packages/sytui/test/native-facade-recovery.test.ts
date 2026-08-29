import { describe, expect, it, vi } from "vitest";

import type {
  NativeFacadePendingCommit,
  NativeFacadePendingPublication,
} from "../src/native-facade-commit.ts";
import { handleNativeFacadeCommitFailure } from "../src/native-facade-recovery.ts";
import { decodeSliceMutationBatch, encodeSliceMutationBatch } from "@sytui/jsx";

type NativeFacadeRecovery = NonNullable<ReturnType<typeof handleNativeFacadeCommitFailure>>;

function assertRecovery(
  recovery: ReturnType<typeof handleNativeFacadeCommitFailure>,
): asserts recovery is NativeFacadeRecovery {
  expect(recovery).toBeDefined();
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

describe("native facade recovery", () => {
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

  it("re-encodes recovery with a fresh transaction and preserves lineage", () => {
    const originalBytes = encodeSliceMutationBatch({
      revision: { major: 0, minor: 1 },
      operations: [
        {
          kind: "create-root",
          handle: { session: 1n, node: 1n, generation: 1n },
        },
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
    expect(decodeSliceMutationBatch(recovery.submission.bytes).operations.at(-1)).toEqual({
      kind: "commit",
      transaction: 2n,
    });
    expect(recovery.submission.context).toMatchObject({
      fullFrame: true,
      recoveryOfTransaction: "1",
    });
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
});
