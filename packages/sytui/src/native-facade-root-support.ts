import type { NativeAppliedCommit, NativeCommitSubmission } from "./host/index.ts";

import type { NativeFacadePendingCommit } from "./native-facade-commit.ts";
import type { NativeRootCommit } from "./native-root.ts";
import { isNativeUint8Array } from "./runtime/native-safe.ts";

export function shouldAdmitNativeCommit(
  submission: NativeCommitSubmission | Uint8Array,
  abortedRootEpochs: ReadonlySet<string>,
  pendingCommitQueue: NativeFacadePendingCommit[],
): boolean {
  if (isNativeUint8Array(submission) || submission.context === undefined) return true;
  const rootEpoch = submission.context.rootEpoch;
  if (!abortedRootEpochs.has(rootEpoch)) return true;
  discardPendingNativeCommit(pendingCommitQueue, rootEpoch);
  return false;
}

export function discardPendingNativeCommit(
  pendingCommitQueue: NativeFacadePendingCommit[],
  rootEpoch: string | bigint,
): void {
  const value = String(rootEpoch);
  for (let index = pendingCommitQueue.length - 1; index >= 0; index -= 1) {
    const pending = pendingCommitQueue[index];
    if (pending?.context.rootEpoch !== value) continue;
    removeQueuedNativeCommit(pendingCommitQueue, index);
  }
}

/** Drops a never-admitted queued entry; its mutations were not applied and are owed to a later frame. */
export function removeQueuedNativeCommit(
  pendingCommitQueue: NativeFacadePendingCommit[],
  index: number,
): void {
  const [pending] = pendingCommitQueue.splice(index, 1);
  pending?.direct?.restore();
}

/** Drops every queued entry; all are unadmitted, so each restores its mutations. */
export function clearQueuedNativeCommits(pendingCommitQueue: NativeFacadePendingCommit[]): void {
  for (let index = pendingCommitQueue.length - 1; index >= 0; index -= 1)
    removeQueuedNativeCommit(pendingCommitQueue, index);
}

export function clearNativeTracking(
  pendingCommits: Map<string, NativeFacadePendingCommit>,
  nativeRecoveryTransactions: Set<string>,
  abortedRecoveryTransactions: Set<string>,
): void {
  pendingCommits.clear();
  nativeRecoveryTransactions.clear();
  abortedRecoveryTransactions.clear();
}

export function rememberAbortedRootEpoch(abortedRootEpochs: Set<string>, epoch: bigint): void {
  const rootEpoch = String(epoch);
  abortedRootEpochs.delete(rootEpoch);
  abortedRootEpochs.add(rootEpoch);
  while (abortedRootEpochs.size > 256) {
    const oldest = abortedRootEpochs.values().next().value;
    if (oldest === undefined) return;
    abortedRootEpochs.delete(oldest);
  }
}

export function rememberAbortedRecoveryTransaction(
  transactions: Set<string>,
  transaction: string,
): void {
  transactions.delete(transaction);
  transactions.add(transaction);
  while (transactions.size > 256) {
    const oldest = transactions.values().next().value;
    if (oldest === undefined) return;
    transactions.delete(oldest);
  }
}

export function stageNativeRootCorrelation(
  callback:
    | ((correlation: { readonly frame: string; readonly rootEpoch: string }) => void)
    | undefined,
  commit: NativeRootCommit,
  cancelledCorrelations?: Set<string>,
): void {
  const frame = commit.frameId;
  if (frame === undefined || frame.length === 0) return;
  const key = nativeRootCorrelationKey(frame, commit.epoch);
  cancelledCorrelations?.delete(key);
  callback?.({ frame, rootEpoch: String(commit.epoch) });
}

export function cancelNativeRootCorrelation(
  callback:
    | ((correlation: { readonly frame: string; readonly rootEpoch: string }) => void)
    | undefined,
  commit: Pick<NativeRootCommit, "epoch" | "frameId">,
  cancelledCorrelations?: Set<string>,
): void {
  const frame = commit.frameId;
  if (frame === undefined || frame.length === 0) return;
  if (cancelledCorrelations !== undefined) {
    const key = nativeRootCorrelationKey(frame, commit.epoch);
    if (cancelledCorrelations.has(key)) return;
    cancelledCorrelations.add(key);
  }
  callback?.({ frame, rootEpoch: String(commit.epoch) });
}

function nativeRootCorrelationKey(frame: string, epoch: bigint): string {
  return `${String(epoch)}\u0000${frame}`;
}

export function assertAppliedNativeCorrelation(
  pending: NativeFacadePendingCommit | undefined,
  applied: NativeAppliedCommit,
): void {
  if (pending === undefined) return;
  if (pending.context.rootEpoch !== applied.rootEpoch) {
    throw new Error("native applied commit witness does not match its root epoch");
  }
  if (pending.context.frame !== undefined && pending.context.frame !== applied.frame) {
    throw new Error("native applied commit witness does not match its public frame");
  }
}
