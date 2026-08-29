import type { NativeAppliedCommit, NativeCommitSubmission } from "@sytui/host-node";

import type { NativeFacadePendingCommit } from "./native-facade-commit.ts";
import type { NativeRootCommit } from "./native-root.ts";
import { isNativeUint8Array } from "./native-safe.ts";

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
    if (pendingCommitQueue[index]?.context.rootEpoch === value) pendingCommitQueue.splice(index, 1);
  }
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

export function stageNativeRootCorrelation(
  callback:
    | ((correlation: { readonly frame: string; readonly rootEpoch: string }) => void)
    | undefined,
  commit: NativeRootCommit,
): void {
  const frame = commit.frameId;
  if (frame === undefined || frame.length === 0) return;
  callback?.({ frame, rootEpoch: String(commit.epoch) });
}

export function cancelNativeRootCorrelation(
  callback:
    | ((correlation: { readonly frame: string; readonly rootEpoch: string }) => void)
    | undefined,
  commit: NativeRootCommit,
): void {
  stageNativeRootCorrelation(callback, commit);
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
