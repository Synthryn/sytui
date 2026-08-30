import type { InputInteractionArtifactSnapshot, NativeCommitSubmission } from "@sytui/host-node";

import {
  isNativeFacadeCommitCurrent,
  type NativeFacadeCommitAuthority,
  type NativeFacadePendingCommit,
} from "./native-facade-commit.ts";
import {
  discardPendingNativeCommit,
  shouldAdmitNativeCommit,
} from "./native-facade-root-support.ts";
import { isNativeUint8Array } from "./native-safe.ts";
import type { NativeRootCommit, NativeRootCommitSource } from "./native-root.ts";

export function nativeFacadeCommitAuthority(options: {
  readonly artifacts: InputInteractionArtifactSnapshot | null | undefined;
  readonly committedRootCommit: NativeRootCommit | null;
  readonly committedViewport: { readonly columns: number; readonly rows: number };
  readonly preparedRootCommit: NativeRootCommit | null;
  readonly rootCommitSource: NativeRootCommitSource | undefined;
  readonly viewport: { readonly columns: number; readonly rows: number };
}): NativeFacadeCommitAuthority {
  const rootCommit =
    options.rootCommitSource === undefined
      ? null
      : (options.preparedRootCommit ?? options.committedRootCommit);
  const viewport =
    rootCommit?.viewport ??
    (options.rootCommitSource === undefined ? options.viewport : options.committedViewport);
  return Object.freeze({
    artifacts: options.artifacts,
    rootEpoch: String(rootCommit?.epoch ?? 0n),
    columns: viewport.columns,
    rows: viewport.rows,
  });
}

export function shouldAdmitNativeFacadeCommit(options: {
  readonly submission: NativeCommitSubmission | Uint8Array;
  readonly abortedRootEpochs: ReadonlySet<string>;
  readonly pendingCommitQueue: NativeFacadePendingCommit[];
  readonly authority: NativeFacadeCommitAuthority;
  readonly onStale: () => void;
}): boolean {
  if (
    !shouldAdmitNativeCommit(
      options.submission,
      options.abortedRootEpochs,
      options.pendingCommitQueue,
    )
  )
    return false;
  if (isNativeUint8Array(options.submission) || options.submission.context === undefined)
    return true;
  if (isNativeFacadeCommitCurrent({ context: options.submission.context }, options.authority))
    return true;
  discardPendingNativeCommit(options.pendingCommitQueue, options.submission.context.rootEpoch);
  options.onStale();
  return false;
}

export function createNativeFacadeCommitAdmission(
  abortedRootEpochs: ReadonlySet<string>,
  pendingCommitQueue: NativeFacadePendingCommit[],
  authority: () => NativeFacadeCommitAuthority,
  onStale: () => void,
): (submission: NativeCommitSubmission | Uint8Array) => boolean {
  return (submission) =>
    shouldAdmitNativeFacadeCommit({
      abortedRootEpochs,
      authority: authority(),
      onStale,
      pendingCommitQueue,
      submission,
    });
}
