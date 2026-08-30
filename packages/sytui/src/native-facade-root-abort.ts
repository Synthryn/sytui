import type { NativeCommitEvidence } from "@sytui/host-node";

import type {
  NativeFacadePendingCommit,
  NativeFacadePendingPublication,
} from "./native-facade-commit.ts";
import {
  cancelNativeRootCorrelation,
  discardPendingNativeCommit,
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
  readonly pendingCommitQueue: NativeFacadePendingCommit[];
  readonly pendingPublications: NativeFacadePendingPublication[];
  readonly pendingCommits: Map<string, NativeFacadePendingCommit>;
  readonly nativeRecoveryTransactions: Set<string>;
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
  rememberAbortedRootEpoch(options.abortedRootEpochs, commit.epoch);
  options.discardOverlayFollowups(commit.epoch);
  options.output.removeRootEpoch(rootEpoch);
  cancelNativeRootCorrelation(options.onNativeRootAborted, commit);
  discardPendingNativeCommit(options.pendingCommitQueue, commit.epoch);
  discardPendingPublications(options.pendingPublications, rootEpoch);
  for (const [transaction, pending] of options.pendingCommits) {
    if (pending.context.rootEpoch === rootEpoch) {
      options.pendingCommits.delete(transaction);
      options.nativeRecoveryTransactions.delete(transaction);
    }
  }
  for (const transaction of options.nativeRecoveryTransactions) {
    if (!options.pendingCommits.has(transaction))
      options.nativeRecoveryTransactions.delete(transaction);
  }
  if (options.getLastNativeCommit()?.rootEpoch === rootEpoch) options.setLastNativeCommit(null);
  options.setNativeRootEpoch(-1n);
  options.setNativeViewportEpoch(-1n);
  if (options.getPreparedRootCommit()?.epoch === commit.epoch) options.setPreparedRootCommit(null);
  if (options.getPendingRootCommit()?.epoch === commit.epoch) options.setPendingRootCommit(null);
  if (options.getRootEpoch() === commit.epoch) {
    options.setRootEpoch(
      options.getPreparedRootCommit()?.epoch ?? options.getCommittedRootCommit()?.epoch ?? 0n,
    );
  }
  if (options.hasOrchestrator()) {
    options.notifySourceCommit("aborted-root");
    options.requestBackgroundDrain();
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
