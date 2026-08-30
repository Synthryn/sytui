import type { NativeCommitEvidence } from "@sytui/host-node";

import type {
  NativeFacadePendingCommit,
  NativeFacadePendingPublication,
} from "./native-facade-commit.ts";
import {
  cancelNativeRootCorrelation,
  discardPendingNativeCommit,
  rememberAbortedRecoveryTransaction,
  rememberAbortedRootEpoch,
} from "./native-facade-root-support.ts";
import type { NativeRootCommit } from "./native-root.ts";

export interface NativeFacadeRootAbortOptions {
  readonly abortedRootEpochs: Set<string>;
  readonly discardOverlayFollowups: (rootEpoch: string | bigint) => void;
  readonly output: { readonly removeRootEpoch: (rootEpoch: string) => void };
  readonly onNativeRootAborted:
    | ((correlation: { readonly frame: string; readonly rootEpoch: string }) => void)
    | undefined;
  readonly cancelledCorrelations?: Set<string>;
  readonly pendingCommitQueue: NativeFacadePendingCommit[];
  readonly pendingPublications: NativeFacadePendingPublication[];
  readonly pendingCommits: Map<string, NativeFacadePendingCommit>;
  readonly nativeRecoveryTransactions: Set<string>;
  readonly abortedRecoveryTransactions?: Set<string>;
  readonly getLastNativeCommit: () => NativeCommitEvidence | null;
  readonly setLastNativeCommit: (commit: NativeCommitEvidence | null) => void;
  readonly setNativeRootEpoch: (epoch: bigint) => void;
  readonly setNativeViewportEpoch: (epoch: bigint) => void;
  readonly getPreparedRootCommit: () => NativeRootCommit | null;
  readonly setPreparedRootCommit: (commit: NativeRootCommit | null) => void;
  readonly getPendingRootCommit: () => NativeRootCommit | null;
  readonly setPendingRootCommit: (commit: NativeRootCommit | null) => void;
  readonly getRootEpoch: () => bigint;
  readonly setRootEpoch: (epoch: bigint) => void;
  readonly getCommittedRootCommit: () => NativeRootCommit | null;
  readonly hasOrchestrator: () => boolean;
  readonly notifySourceCommit: (source: string) => void;
  readonly requestBackgroundDrain: () => void;
}

export function abortNativeFacadeRootCommit(
  commit: NativeRootCommit,
  options: NativeFacadeRootAbortOptions,
): void {
  const rootEpoch = String(commit.epoch);
  const failures: unknown[] = [];
  runRootAbortCleanup(failures, () =>
    rememberAbortedRootEpoch(options.abortedRootEpochs, commit.epoch),
  );
  runRootAbortCleanup(failures, () => options.discardOverlayFollowups(commit.epoch));
  runRootAbortCleanup(failures, () => options.output.removeRootEpoch(rootEpoch));
  discardRootAbortPendingState(commit, rootEpoch, options, failures);
  for (const [transaction, pending] of options.pendingCommits) {
    if (pending.context.rootEpoch !== rootEpoch) continue;
    runRootAbortCleanup(failures, () => {
      options.pendingCommits.delete(transaction);
      options.nativeRecoveryTransactions.delete(transaction);
      if (options.abortedRecoveryTransactions !== undefined)
        rememberAbortedRecoveryTransaction(options.abortedRecoveryTransactions, transaction);
    });
  }
  runRootAbortCleanup(failures, () => {
    for (const transaction of options.nativeRecoveryTransactions) {
      if (!options.pendingCommits.has(transaction))
        options.nativeRecoveryTransactions.delete(transaction);
    }
  });
  runRootAbortCleanup(failures, () => {
    if (options.getLastNativeCommit()?.rootEpoch === rootEpoch) options.setLastNativeCommit(null);
    options.setNativeRootEpoch(-1n);
    options.setNativeViewportEpoch(-1n);
    if (options.getPreparedRootCommit()?.epoch === commit.epoch)
      options.setPreparedRootCommit(null);
    if (options.getPendingRootCommit()?.epoch === commit.epoch) options.setPendingRootCommit(null);
    if (options.getRootEpoch() === commit.epoch) {
      options.setRootEpoch(
        options.getPreparedRootCommit()?.epoch ?? options.getCommittedRootCommit()?.epoch ?? 0n,
      );
    }
  });
  // Cancellation is intentionally the last stateful callback. A hostile
  // observer cannot prevent output and admission state from being discarded.
  runRootAbortCleanup(failures, () =>
    cancelNativeRootCorrelation(options.onNativeRootAborted, commit, options.cancelledCorrelations),
  );
  runRootAbortCleanup(failures, () => {
    if (options.hasOrchestrator()) {
      options.notifySourceCommit("aborted-root");
      options.requestBackgroundDrain();
    }
  });
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, "native root abort failed");
}

function discardRootAbortPendingState(
  commit: NativeRootCommit,
  rootEpoch: string,
  options: NativeFacadeRootAbortOptions,
  failures: unknown[],
): void {
  runRootAbortCleanup(failures, () =>
    discardPendingNativeCommit(options.pendingCommitQueue, commit.epoch),
  );
  runRootAbortCleanup(failures, () =>
    discardPendingPublications(options.pendingPublications, rootEpoch),
  );
}

function runRootAbortCleanup(failures: unknown[], operation: () => void): void {
  try {
    operation();
  } catch (error: unknown) {
    failures.push(error);
  }
}

function discardPendingPublications(
  pendingPublications: NativeFacadePendingPublication[],
  rootEpoch: string,
): void {
  for (let index = pendingPublications.length - 1; index >= 0; index -= 1) {
    if (pendingPublications[index]?.rootEpoch === rootEpoch) pendingPublications.splice(index, 1);
  }
}
