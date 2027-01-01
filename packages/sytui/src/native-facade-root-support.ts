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

// A queued entry was never admitted, so what it carried is still owed to a later frame. Its
// submission may wait for room in the native queue: without an entry it is no longer admitted.
export function removeQueuedNativeCommit(
  pendingCommitQueue: NativeFacadePendingCommit[],
  index: number,
): void {
  const [pending] = pendingCommitQueue.splice(index, 1);
  pending?.restore?.();
}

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
  rememberNewest(abortedRootEpochs, String(epoch));
}

export const rememberAbortedRecoveryTransaction = rememberNewest;

function rememberNewest(values: Set<string>, value: string): void {
  values.delete(value);
  values.add(value);
  for (const oldest of values) {
    if (values.size <= 256) return;
    values.delete(oldest);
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
