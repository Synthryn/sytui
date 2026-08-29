import { describe, expect, it, vi } from "vitest";

import type {
  NativeFacadePendingCommit,
  NativeFacadePendingPublication,
} from "../src/native-facade-commit.ts";
import { handleNativeFacadeCommitFailure } from "../src/native-facade-recovery.ts";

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
});
