import type {
  InputInteractionArtifactSnapshot,
  NativeAppliedCommit,
  NativeCommitContext,
  NativeCommitSubmission,
} from "./host/index.ts";

import type { NativeFacadePendingCommit } from "./native-facade-commit.ts";
import {
  discardPendingNativeCommit,
  shouldAdmitNativeCommit,
} from "./native-facade-root-support.ts";
import type { NativeRootCommit } from "./native-root.ts";
import { isNativeUint8Array } from "./runtime/native-safe.ts";

/** Live scene identity used to fence native work that crosses an await. */
export interface NativeFacadeCommitAuthority {
  readonly artifacts: InputInteractionArtifactSnapshot | null | undefined;
  readonly rootEpoch: string;
  readonly columns: number;
  readonly rows: number;
}

export type NativeFacadeCurrentArtifacts =
  | InputInteractionArtifactSnapshot
  | null
  | undefined
  | (() => InputInteractionArtifactSnapshot | null | undefined);

function resolveCurrentArtifacts(
  current: NativeFacadeCurrentArtifacts,
): InputInteractionArtifactSnapshot | null | undefined {
  return typeof current === "function" ? current() : current;
}

/** Return false when a commit no longer describes the live native scene. */
export function isNativeFacadeCommitCurrent(
  pending: Pick<NativeFacadePendingCommit, "context">,
  authority: NativeFacadeCommitAuthority,
): boolean {
  const context = pending.context;
  if (
    context.rootEpoch !== authority.rootEpoch ||
    context.columns !== authority.columns ||
    context.rows !== authority.rows
  )
    return false;
  const artifacts = authority.artifacts;
  if (artifacts === undefined || artifacts === null) return true;
  if (artifacts.sessionGeneration !== context.sessionGeneration) return false;
  try {
    return BigInt(artifacts.sceneRevision) <= BigInt(context.sceneRevision);
  } catch (cause: unknown) {
    throw new Error("native applied commit has a non-numeric scene revision", { cause });
  }
}

export function nativeFacadeCommitAuthorityForApplied(
  options: {
    readonly currentArtifacts: NativeFacadeCurrentArtifacts;
    readonly currentAuthority?: () => NativeFacadeCommitAuthority;
  },
  applied: NativeAppliedCommit,
): NativeFacadeCommitAuthority {
  const authority = options.currentAuthority?.();
  if (authority !== undefined) return authority;
  return Object.freeze({
    artifacts: resolveCurrentArtifacts(options.currentArtifacts),
    rootEpoch: applied.rootEpoch,
    columns: applied.columns,
    rows: applied.rows,
  });
}

export type NativeCommitInvalidation = "disposed" | "failure" | "aborted" | "stale";

export function isNativeCommitAborted(
  abortedRootEpochs: ReadonlySet<string>,
  pending: NativeFacadePendingCommit | undefined,
  applied: NativeAppliedCommit,
): boolean {
  return (
    abortedRootEpochs.has(applied.rootEpoch) ||
    (pending !== undefined && abortedRootEpochs.has(pending.context.rootEpoch))
  );
}

export function nativeCommitInvalidation(options: {
  readonly abortedRootEpochs: ReadonlySet<string>;
  readonly disposed: () => boolean;
  readonly failure: () => unknown;
  readonly pending: NativeFacadePendingCommit | undefined;
  readonly applied: NativeAppliedCommit;
  readonly authority: NativeFacadeCommitAuthority;
}): NativeCommitInvalidation | null {
  // Aborted roots take precedence over a concurrent scene or viewport change.
  if (isNativeCommitAborted(options.abortedRootEpochs, options.pending, options.applied))
    return "aborted";
  if (options.disposed()) return "disposed";
  if (options.failure() !== null) return "failure";
  if (
    options.pending !== undefined
      ? !isNativeFacadeCommitCurrent(options.pending, options.authority)
      : !isNativeAppliedCommitCurrent(options.applied, options.authority)
  )
    return "stale";
  return null;
}

function isNativeAppliedCommitCurrent(
  applied: NativeAppliedCommit,
  authority: NativeFacadeCommitAuthority,
): boolean {
  if (
    applied.rootEpoch !== authority.rootEpoch ||
    applied.columns !== authority.columns ||
    applied.rows !== authority.rows
  )
    return false;
  const artifacts = authority.artifacts;
  if (artifacts === undefined || artifacts === null) return true;
  if (artifacts.sessionGeneration !== applied.sessionGeneration) return false;
  try {
    return BigInt(artifacts.sceneRevision) <= BigInt(applied.sceneRevision);
  } catch (cause: unknown) {
    throw new Error("native applied commit has a non-numeric scene revision", { cause });
  }
}

export function nativeFacadeCommitAuthority(options: {
  readonly artifacts: InputInteractionArtifactSnapshot | null | undefined;
  readonly committedRootCommit: NativeRootCommit | null;
  readonly preparedRootCommit: NativeRootCommit | null;
  readonly viewport: { readonly columns: number; readonly rows: number };
}): NativeFacadeCommitAuthority {
  const rootCommit = options.preparedRootCommit ?? options.committedRootCommit;
  const viewport = options.viewport;
  return Object.freeze({
    artifacts: options.artifacts,
    rootEpoch: String(rootCommit?.epoch ?? 0n),
    columns: viewport.columns,
    rows: viewport.rows,
  });
}

/**
 * Whether a submission was built for a root older than the one the engine was last given. The
 * reconciler can produce a follow-up for the previous root after the next root is admitted; its
 * context names nodes that root removed, so applying it would fail the commit and end the
 * application. Recovery resubmits an earlier root on purpose and is never overtaken.
 */
export function isNativeCommitOvertaken(
  next: NativeCommitContext,
  admitted: NativeCommitContext | undefined,
  abortedRootEpochs: ReadonlySet<string> = new Set(),
): boolean {
  if (admitted === undefined || next.sessionGeneration !== admitted.sessionGeneration) return false;
  // An admitted root that was then aborted is replaced by the root before it.
  if (abortedRootEpochs.has(admitted.rootEpoch)) return false;
  if (next.fullFrame === true || next.recoveryOfTransaction !== undefined) return false;
  const epoch = /^\d+$/u;
  return (
    epoch.test(next.rootEpoch) &&
    epoch.test(admitted.rootEpoch) &&
    BigInt(next.rootEpoch) < BigInt(admitted.rootEpoch)
  );
}

function shouldAdmitNativeFacadeCommit(options: {
  readonly submission: NativeCommitSubmission | Uint8Array;
  readonly abortedRootEpochs: ReadonlySet<string>;
  readonly pendingCommitQueue: NativeFacadePendingCommit[];
  readonly authority: NativeFacadeCommitAuthority;
  readonly onStale: (rootEpoch: string, refused: Uint8Array) => void;
  readonly admitted?: NativeCommitContext | undefined;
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
  if (
    isNativeCommitOvertaken(options.submission.context, options.admitted, options.abortedRootEpochs)
  ) {
    discardPendingNativeCommit(options.pendingCommitQueue, options.submission.context.rootEpoch);
    return false;
  }
  if (isNativeFacadeCommitCurrent({ context: options.submission.context }, options.authority))
    return true;
  discardPendingNativeCommit(options.pendingCommitQueue, options.submission.context.rootEpoch);
  options.onStale(options.submission.context.rootEpoch, options.submission.bytes);
  return false;
}

export function createNativeFacadeCommitAdmission(
  abortedRootEpochs: ReadonlySet<string>,
  pendingCommitQueue: NativeFacadePendingCommit[],
  authority: () => NativeFacadeCommitAuthority,
  onStale: (rootEpoch: string, refused: Uint8Array) => void,
): (submission: NativeCommitSubmission | Uint8Array, admitted?: NativeCommitContext) => boolean {
  return (submission, admitted) =>
    shouldAdmitNativeFacadeCommit({
      abortedRootEpochs,
      admitted,
      authority: authority(),
      onStale,
      pendingCommitQueue,
      submission,
    });
}
