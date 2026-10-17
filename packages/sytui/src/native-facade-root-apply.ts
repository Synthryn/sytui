import {
  sameNativeFacadePublicationContext as samePublicationContext,
  type NativeFacadeAppliedPublication,
} from "./native-facade-commit.ts";
import {
  isNativeFacadeCommitCurrent,
  type NativeFacadeCommitAuthority,
} from "./native-facade-authority.ts";
import {
  quarantineAcceptedRenderPublication,
  type RenderPublicationAttempt,
} from "@sytui/host-node/_private/render-publication";
import type {
  NativeOrchestrator,
  NativeCommitContext,
  NativeAppliedCommit,
  InputInteractionHost,
} from "@sytui/host-node";

import type { NativeRootCommit } from "./native-root.ts";

export interface NativeFacadeRootApplyOptions {
  readonly publicationReady?: ((commit: NativeRootCommit) => boolean) | undefined;
  readonly appliedRootEpoch: () => bigint;
  readonly committedViewport: { columns: number; rows: number };
  readonly committedViewportEpoch: () => bigint;
  readonly notifySourceCommit: (source: string) => void;
  readonly orchestrator: NativeOrchestrator | null;
  readonly preparedRootCommit: () => NativeRootCommit | null;
  readonly requestBackgroundDrain: () => void;
  readonly rootEpoch: () => bigint;
  readonly setAppliedRootEpoch: (epoch: bigint) => void;
  readonly setCommittedViewportEpoch: (epoch: bigint) => void;
  readonly setNativeViewportEpoch: (epoch: bigint) => void;
  readonly setPreparedRootCommit: (commit: NativeRootCommit | null) => void;
  readonly setRootEpoch: (epoch: bigint) => void;
  readonly viewport: { readonly columns: number; readonly rows: number };
  readonly viewportEpoch: () => bigint;
}

export function applyNativeFacadeRootCommit(
  commit: NativeRootCommit,
  options: NativeFacadeRootApplyOptions,
): void {
  if (commit.phase === "prepared") {
    if (commit.epoch > options.rootEpoch()) {
      options.setRootEpoch(commit.epoch);
      options.setPreparedRootCommit(commit);
    }
    return;
  }
  if (options.publicationReady?.(commit) === false) {
    options.notifySourceCommit("committed-root");
    options.requestBackgroundDrain();
    return;
  }
  if (commit.epoch <= options.appliedRootEpoch()) return;
  options.setAppliedRootEpoch(commit.epoch);
  if (commit.epoch > options.rootEpoch()) options.setRootEpoch(commit.epoch);
  if (options.preparedRootCommit()?.epoch === commit.epoch) {
    options.setPreparedRootCommit(null);
  }
  const viewport = commit.viewport ?? options.viewport;
  const viewportChanged =
    options.committedViewport.columns !== viewport.columns ||
    options.committedViewport.rows !== viewport.rows;
  options.committedViewport.columns = viewport.columns;
  options.committedViewport.rows = viewport.rows;
  if (viewport.columns === options.viewport.columns && viewport.rows === options.viewport.rows) {
    options.setCommittedViewportEpoch(options.viewportEpoch());
    options.setNativeViewportEpoch(options.viewportEpoch());
  }
  const orchestrator = options.orchestrator;
  if (orchestrator === null) return;
  if (viewportChanged) orchestrator.resize(viewport.columns, viewport.rows);
  options.notifySourceCommit("committed-root");
  options.requestBackgroundDrain();
}

export interface RootPublicationJoin {
  readonly attempt: RenderPublicationAttempt;
  readonly prepared: NativeRootCommit;
  committed: NativeRootCommit | null;
  hostAccepted: boolean;
  nativeApplied: NativeFacadeAppliedPublication | null;
}

export interface RootPublicationContext {
  readonly attempt: RenderPublicationAttempt;
  readonly root: NativeRootCommit;
  readonly fact: NativeFacadeAppliedPublication;
}

export function attemptMatchesRoot(
  attempt: RenderPublicationAttempt,
  root: NativeRootCommit,
): boolean {
  return (
    root.artifacts !== undefined &&
    root.viewport !== null &&
    attempt.sourceArtifacts === root.artifacts &&
    attempt.targetFrameId === root.frameId &&
    attempt.sessionGeneration === root.artifacts.sessionGeneration &&
    attempt.sceneRevision === root.artifacts.sceneRevision &&
    attempt.viewport !== null &&
    attempt.viewport.columns === root.viewport.columns &&
    attempt.viewport.rows === root.viewport.rows
  );
}

export function samePublicationRoot(first: NativeRootCommit, second: NativeRootCommit): boolean {
  return (
    first.epoch === second.epoch &&
    first.root === second.root &&
    first.artifacts === second.artifacts &&
    first.frameId === second.frameId &&
    first.viewport?.columns === second.viewport?.columns &&
    first.viewport?.rows === second.viewport?.rows
  );
}

export function contextMatchesRoot(context: NativeCommitContext, root: NativeRootCommit): boolean {
  return (
    root.artifacts !== undefined &&
    root.viewport !== null &&
    context.sessionGeneration === root.artifacts.sessionGeneration &&
    context.sceneRevision === root.artifacts.sceneRevision &&
    context.frame === root.frameId &&
    context.rootEpoch === String(root.epoch) &&
    context.columns === root.viewport.columns &&
    context.rows === root.viewport.rows
  );
}

export function bindRootPublication(
  attempt: RenderPublicationAttempt,
  root: NativeRootCommit,
  currentJoin: RootPublicationJoin | null,
): RootPublicationJoin {
  if (!attemptMatchesRoot(attempt, root))
    throw new Error("render publication does not match its prepared native root");
  const current = currentJoin;
  if (current?.attempt.attempt === attempt.attempt) {
    if (current.prepared !== root)
      throw new Error("render publication is already bound to another native root");
    return current;
  }
  return {
    attempt,
    prepared: root,
    committed: null,
    hostAccepted: false,
    nativeApplied: null,
  };
}

export function recordAppliedRootPublication(
  join: RootPublicationJoin,
  fact: NativeFacadeAppliedPublication,
): boolean {
  const previous = join.nativeApplied;
  if (previous !== null) {
    if (
      previous.nativeMutationTransactionId === fact.nativeMutationTransactionId &&
      samePublicationContext(previous.context, fact.context)
    )
      return false;
    if (!samePublicationContext(previous.context, fact.context)) return false;
  }
  join.nativeApplied = fact;
  return true;
}

export function isAcceptedPublicationRoot(
  root: NativeRootCommit,
  join: RootPublicationJoin | null,
  accepted: RootPublicationContext | null,
): boolean {
  return (
    (join !== null && join.hostAccepted && samePublicationRoot(root, join.prepared)) ||
    (accepted !== null && samePublicationRoot(root, accepted.root))
  );
}

export function isAcceptedPublicationContext(
  context: NativeCommitContext | undefined,
  join: RootPublicationJoin | null,
  accepted: RootPublicationContext | null,
  applied: NativeAppliedCommit,
): boolean {
  if (context === undefined)
    return (
      accepted !== null &&
      accepted.fact.nativeMutationTransactionId === applied.transaction &&
      sameAppliedPublicationScene(accepted.fact.context, applied)
    );
  if (join !== null && join.hostAccepted && contextMatchesRoot(context, join.prepared)) {
    return (
      join.nativeApplied === null || samePublicationContext(context, join.nativeApplied.context)
    );
  }
  return accepted !== null && samePublicationContext(context, accepted.fact.context);
}

export function acceptRootPublication(
  join: RootPublicationJoin | null,
  attempt: RenderPublicationAttempt,
): RootPublicationJoin {
  if (join === null || join.attempt !== attempt || !attemptMatchesRoot(attempt, join.prepared))
    throw new Error("accepted render publication has no matching prepared native root");
  join.hostAccepted = true;
  return join;
}

export function acceptedRootPublicationContext(
  join: RootPublicationJoin,
  authority: NativeFacadeCommitAuthority,
): RootPublicationContext | null {
  const fact = join.nativeApplied;
  if (
    !join.hostAccepted ||
    fact === null ||
    join.committed === null ||
    !isNativeFacadeCommitCurrent({ context: fact.context }, authority)
  )
    return null;
  return { attempt: join.attempt, root: join.prepared, fact };
}

function sameAppliedPublicationScene(
  context: NativeCommitContext,
  applied: NativeAppliedCommit,
): boolean {
  return (
    context.sessionGeneration === applied.sessionGeneration &&
    context.sceneRevision === applied.sceneRevision &&
    context.rootEpoch === applied.rootEpoch &&
    context.frame === applied.frame &&
    context.columns === applied.columns &&
    context.rows === applied.rows
  );
}

export function admitRootPublicationFailure(
  host: InputInteractionHost | undefined,
  applied: RootPublicationContext | null,
  fact: NativeFacadeAppliedPublication,
  join: RootPublicationJoin | null,
  accepted: RootPublicationContext | null,
): boolean {
  if (applied === null || applied.fact !== fact) return false;
  // Stale acceptance must not poison a newer render on the same host.
  return (
    host === undefined ||
    !isAcceptedPublicationRoot(applied.root, join, accepted) ||
    quarantineAcceptedRenderPublication(host, applied.attempt)
  );
}

export function isRootPublicationReady(
  root: NativeRootCommit,
  join: RootPublicationJoin | null,
  standalone: boolean,
  active: boolean,
): boolean {
  if (!active) return false;
  if (join === null || !samePublicationRoot(root, join.prepared)) return standalone;
  return join.hostAccepted && join.nativeApplied !== null && active;
}

export function publicationOwnerActive(owner: {
  readonly disposeRequested: boolean;
  readonly disposed: boolean;
  readonly disposing: boolean;
  readonly failure: unknown;
}): boolean {
  return !owner.disposeRequested && !owner.disposed && !owner.disposing && owner.failure === null;
}

export function retireFailedPublicationSubscriptions(
  cause: unknown,
  removeAccepted: (() => void) | null,
  removeApplied: (() => void) | null,
): never {
  const failures = [cause];
  for (const remove of [removeAccepted, removeApplied]) {
    try {
      remove?.();
    } catch (error: unknown) {
      if (!failures.includes(error)) failures.push(error);
    }
  }
  if (failures.length > 1)
    throw new AggregateError(failures, "native publication subscription failed", { cause });
  throw cause;
}

export function canAbortPublicationRoot(
  root: NativeRootCommit,
  join: RootPublicationJoin | null,
  accepted: RootPublicationContext | null,
  applied: RootPublicationContext | null,
  roots: readonly (NativeRootCommit | null)[],
  bound: boolean,
): boolean {
  if (isAcceptedPublicationRoot(root, join, accepted)) return false;
  const known = [...roots, accepted?.root ?? null, applied?.root ?? null, join?.prepared ?? null];
  if (
    known.some(
      (candidate) =>
        candidate !== null &&
        candidate.epoch === root.epoch &&
        !samePublicationRoot(candidate, root),
    )
  )
    return false;
  if (bound) return join !== null && samePublicationRoot(join.prepared, root);
  return known.some((candidate) => candidate !== null && samePublicationRoot(candidate, root));
}

export function preserveNativePublicationRoot(
  context: NativeCommitContext | undefined,
  applied: NativeAppliedCommit,
  join: RootPublicationJoin | null,
  accepted: RootPublicationContext | null,
  nativeApplied: RootPublicationContext | null,
): boolean {
  if (isAcceptedPublicationContext(context, join, accepted, applied)) return true;
  if (context === undefined) return join !== null || accepted !== null || nativeApplied !== null;
  if (join !== null && !contextMatchesRoot(context, join.prepared)) return true;
  return [accepted, nativeApplied].some(
    (candidate) =>
      candidate !== null &&
      candidate.fact.context.rootEpoch === context.rootEpoch &&
      !samePublicationContext(candidate.fact.context, context),
  );
}
