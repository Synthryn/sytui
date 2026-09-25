import type {
  InputInteractionArtifactSnapshot,
  InputInteractionHost,
  NativeAppliedCommit,
  NativeCommitAdmissionKind,
  NativeCommitContext,
  NativeCommitEvidence,
  NativeCommitSubmission,
  NativeInteractionEvidence,
  NativeInteractionRouteBridge,
  NativeOutputWatermark,
} from "@sytui/host-node";
import type { NativeMotionIntent, NativeOverlayPlan } from "@sytui/jsx";
import { nativeOutputWatermark } from "./native-facade-output.ts";
import {
  isNativeCommitAborted,
  isNativeFacadeCommitCurrent,
  nativeCommitInvalidation,
  nativeFacadeCommitAuthorityForApplied,
  type NativeFacadeCommitAuthority,
  type NativeFacadeCurrentArtifacts,
} from "./native-facade-authority.ts";
import {
  assertAppliedNativeCorrelation,
  cancelNativeRootCorrelation,
  discardPendingNativeCommit,
} from "./native-facade-root-support.ts";
import {
  discardPendingNativePublicationsForRoot,
  publishAcknowledgedNativeCommit,
  publishAcknowledgedNativeMotionCommit,
} from "./native-facade-publication.ts";
import { isNativeUint8Array } from "./native-safe.ts";
export {
  isNativeFacadeCommitCurrent,
  type NativeFacadeCommitAuthority,
} from "./native-facade-authority.ts";
export {
  createNativeFacadeCommitAdmissionHandler,
  registerNativeFacadeCommit,
} from "./native-facade-admission.ts";
export {
  flushNativeFacadePublications,
  flushPendingNativePublications,
  flushPendingNativePublicationsForEpoch,
  publishAcknowledgedNativeCommit,
} from "./native-facade-publication.ts";

export interface NativeFacadePendingCommit {
  readonly bytes: Uint8Array;
  readonly context: NativeCommitContext;
  readonly motionIntents?: readonly NativeMotionIntent[];
  readonly artifacts?: InputInteractionArtifactSnapshot;
  readonly nativeOverlayPlan?: NativeOverlayPlan;
  readonly nativeOverlayFollowup?: (
    applied: NativeAppliedCommit,
  ) => NativeFacadePendingCommit | null;
}

export interface NativeFacadePendingPublication {
  readonly evidence: NativeInteractionEvidence;
  readonly rootEpoch: string;
}

export interface NativeFacadeCommitAcknowledgement {
  readonly accepted: boolean;
  readonly transaction: string;
}

interface NativeFacadeOutputQueue {
  readonly removeRootEpoch: (rootEpoch: string) => void;
  readonly queue: (
    watermark: NativeOutputWatermark,
    discard?: boolean,
  ) => Promise<{ readonly watermarkSettled: boolean }>;
  readonly settle: (watermark?: NativeOutputWatermark) => void;
  readonly remember: (watermark: NativeOutputWatermark) => void;
}

export async function handleNativeFacadeCommitAcknowledged(options: {
  readonly acknowledgement: NativeFacadeCommitAcknowledgement;
  readonly applied: NativeAppliedCommit;
  readonly kind?: NativeCommitAdmissionKind;
  readonly submission?: NativeCommitSubmission | Uint8Array;
  readonly abortedRootEpochs: ReadonlySet<string>;
  readonly pendingCommits: Map<string, NativeFacadePendingCommit>;
  readonly pendingCommitQueue?: NativeFacadePendingCommit[];
  readonly output: NativeFacadeOutputQueue;
  readonly onNativeOutputCorrelation: ((watermark: NativeOutputWatermark) => void) | undefined;
  readonly onAcceptedAppliedCommit?: (commit: NativeAppliedCommit) => void;
  readonly onAcceptedMotionCommit?: (commit: NativeAppliedCommit) => void;
  readonly onNativeRootAborted?:
    | ((correlation: { readonly frame: string; readonly rootEpoch: string }) => void)
    | undefined;
  readonly cancelledCorrelations?: Set<string>;
  readonly disposed: () => boolean;
  readonly failure: () => unknown;
  readonly currentArtifacts: NativeFacadeCurrentArtifacts;
  readonly currentAuthority?: () => NativeFacadeCommitAuthority;
  readonly deferPublicationUntilCommit: boolean;
  readonly interaction: InputInteractionHost | undefined;
  readonly onPublished: (commit: NativeCommitEvidence) => void;
  readonly onNativeOverlaySuperseded?: () => void;
  readonly onNativeOverlayFollowup?: (pending: NativeFacadePendingCommit) => void;
  readonly pendingPublications: NativeFacadePendingPublication[];
  readonly routeBridge: NativeInteractionRouteBridge | null;
  readonly nativeRecoveryTransactions: Set<string>;
  readonly recoverableOutputFailure: () => unknown;
  readonly clearRecoverableOutputFailure: () => void;
}): Promise<void> {
  const { acknowledgement } = options;
  const pending = options.pendingCommits.get(acknowledgement.transaction);
  let completed = false;
  let correlationCancelled = false;
  let correlationFailure: unknown;
  let hasCorrelationFailure = false;
  const cancelCorrelation = (): void => {
    if (correlationCancelled) return;
    const frame = pending?.context.frame ?? options.applied.frame;
    if (frame === undefined || frame.length === 0) return;
    correlationCancelled = true;
    try {
      cancelNativeRootCorrelation(
        options.onNativeRootAborted,
        {
          epoch: BigInt(pending?.context.rootEpoch ?? options.applied.rootEpoch),
          frameId: frame,
        },
        options.cancelledCorrelations,
      );
    } catch (error: unknown) {
      // Cancellation observers are external to the discard protocol. Keep
      // draining and clearing native state when one of them throws.
      correlationFailure = error;
      hasCorrelationFailure = true;
    }
  };
  const throwCorrelationFailure = (): void => {
    if (hasCorrelationFailure) throw correlationFailure;
  };
  const cleanup = (rootEpoch?: string, clearRootState = false): void => {
    options.pendingCommits.delete(acknowledgement.transaction);
    options.nativeRecoveryTransactions.delete(acknowledgement.transaction);
    if (rootEpoch !== undefined && clearRootState) {
      discardPendingNativePublicationsForRoot(options.pendingPublications, rootEpoch);
      if (options.pendingCommitQueue !== undefined)
        discardPendingNativeCommit(options.pendingCommitQueue, rootEpoch);
      for (const [transaction, candidate] of options.pendingCommits) {
        if (candidate.context.rootEpoch === rootEpoch) {
          options.pendingCommits.delete(transaction);
          options.nativeRecoveryTransactions.delete(transaction);
        }
      }
    }
  };
  try {
    await processNativeFacadeCommitAcknowledgement(
      options,
      acknowledgement,
      pending,
      cleanup,
      cancelCorrelation,
      throwCorrelationFailure,
    );
    completed = true;
  } finally {
    if (!completed) {
      const rootEpoch = pending?.context.rootEpoch ?? options.applied.rootEpoch;
      const aborted = isNativeCommitAborted(options.abortedRootEpochs, pending, options.applied);
      if (aborted) options.output.removeRootEpoch(options.applied.rootEpoch);
      cleanup(rootEpoch, aborted);
      cancelCorrelation();
    }
  }
}

async function processNativeFacadeCommitAcknowledgement(
  options: Parameters<typeof handleNativeFacadeCommitAcknowledged>[0],
  acknowledgement: NativeFacadeCommitAcknowledgement,
  pending: NativeFacadePendingCommit | undefined,
  cleanup: NativeCommitCleanup,
  cancelCorrelation: NativeCorrelationCancellation,
  throwCorrelationFailure: NativeCorrelationFailure,
): Promise<void> {
  const applied = options.applied;
  const watermark = nativeOutputWatermark(applied);
  if (isNativeCommitAborted(options.abortedRootEpochs, pending, applied)) {
    await discardInvalidNativeCommit(
      options,
      pending,
      applied,
      watermark,
      cleanup,
      cancelCorrelation,
      throwCorrelationFailure,
      true,
    );
    return;
  }
  assertAppliedNativeCorrelation(pending, applied);
  const authority = nativeFacadeCommitAuthorityForApplied(options, applied);
  const invalidationBeforeOverlay = nativeCommitInvalidation({
    abortedRootEpochs: options.abortedRootEpochs,
    applied,
    authority,
    disposed: options.disposed,
    failure: options.failure,
    pending,
  });
  if (invalidationBeforeOverlay !== null && invalidationBeforeOverlay !== "stale") {
    await discardInvalidNativeCommit(
      options,
      pending,
      applied,
      watermark,
      cleanup,
      cancelCorrelation,
      throwCorrelationFailure,
      invalidationBeforeOverlay === "aborted",
    );
    return;
  }
  const nativeOverlayDecision = nativeOverlayFollowupFor(
    pending,
    acknowledgement,
    applied,
    authority,
  );
  if (nativeOverlayDecision?.kind === "superseded") {
    await discardSupersededNativeCommit(
      options,
      applied,
      watermark,
      pending?.context.rootEpoch ?? applied.rootEpoch,
      cleanup,
      cancelCorrelation,
      throwCorrelationFailure,
    );
    return;
  }
  if (nativeOverlayDecision?.kind === "followup") {
    await admitNativeOverlayFollowup(
      options,
      pending,
      nativeOverlayDecision.pending,
      applied,
      watermark,
      cleanup,
      cancelCorrelation,
      throwCorrelationFailure,
    );
    return;
  }
  const invalidation = nativeCommitInvalidation({
    abortedRootEpochs: options.abortedRootEpochs,
    applied,
    authority,
    disposed: options.disposed,
    failure: options.failure,
    pending,
  });
  if (invalidation !== null) {
    await discardInvalidNativeCommit(
      options,
      pending,
      applied,
      watermark,
      cleanup,
      cancelCorrelation,
      throwCorrelationFailure,
      invalidation === "aborted",
    );
    return;
  }
  await publishNativeCommitOutput(
    options,
    pending,
    applied,
    watermark,
    cleanup,
    cancelCorrelation,
    throwCorrelationFailure,
  );
}

type NativeCommitCleanup = (rootEpoch?: string, clearRootState?: boolean) => void;
type NativeCorrelationCancellation = () => void;
type NativeCorrelationFailure = () => void;

async function discardInvalidNativeCommit(
  options: Parameters<typeof handleNativeFacadeCommitAcknowledged>[0],
  pending: NativeFacadePendingCommit | undefined,
  applied: NativeAppliedCommit,
  watermark: NativeOutputWatermark,
  cleanup: NativeCommitCleanup,
  cancelCorrelation: NativeCorrelationCancellation,
  throwCorrelationFailure: NativeCorrelationFailure,
  aborted: boolean,
): Promise<void> {
  const rootEpoch = pending?.context.rootEpoch ?? applied.rootEpoch;
  if (aborted) options.output.removeRootEpoch(watermark.rootEpoch);
  cleanup(rootEpoch, aborted);
  cancelCorrelation();
  const drainResult = await options.output.queue(watermark, true);
  if (aborted && drainResult.watermarkSettled) options.output.settle();
  throwCorrelationFailure();
}

async function discardSupersededNativeCommit(
  options: Parameters<typeof handleNativeFacadeCommitAcknowledged>[0],
  applied: NativeAppliedCommit,
  watermark: NativeOutputWatermark,
  rootEpoch: string,
  cleanup: NativeCommitCleanup,
  cancelCorrelation: NativeCorrelationCancellation,
  throwCorrelationFailure: NativeCorrelationFailure,
): Promise<void> {
  const pending = options.pendingCommits.get(options.acknowledgement.transaction);
  const invalidationBeforeDiscard = nativeCommitInvalidation({
    abortedRootEpochs: options.abortedRootEpochs,
    applied,
    authority: nativeFacadeCommitAuthorityForApplied(options, applied),
    disposed: options.disposed,
    failure: options.failure,
    pending,
  });
  if (invalidationBeforeDiscard === "aborted") {
    await discardInvalidNativeCommit(
      options,
      pending,
      applied,
      watermark,
      cleanup,
      cancelCorrelation,
      throwCorrelationFailure,
      true,
    );
    return;
  }
  if (invalidationBeforeDiscard === "disposed" || invalidationBeforeDiscard === "failure") {
    cleanup(rootEpoch);
    cancelCorrelation();
    throwCorrelationFailure();
    return;
  }
  let drainResult: { readonly watermarkSettled: boolean };
  try {
    drainResult = await options.output.queue(watermark, true);
  } finally {
    cleanup(rootEpoch);
    cancelCorrelation();
  }
  if (!drainResult.watermarkSettled) {
    throw new Error("native overlay superseded output did not settle before discard");
  }
  const invalidationAfterDiscard = nativeCommitInvalidation({
    abortedRootEpochs: options.abortedRootEpochs,
    applied,
    authority: nativeFacadeCommitAuthorityForApplied(options, applied),
    disposed: options.disposed,
    failure: options.failure,
    pending: options.pendingCommits.get(options.acknowledgement.transaction),
  });
  if (invalidationAfterDiscard === "aborted") {
    options.output.removeRootEpoch(watermark.rootEpoch);
    cleanup(rootEpoch, true);
    throwCorrelationFailure();
    return;
  }
  if (invalidationAfterDiscard === "disposed" || invalidationAfterDiscard === "failure") {
    throwCorrelationFailure();
    return;
  }
  options.onNativeOverlaySuperseded?.();
  clearRecoverableNativeOutputFailure(options);
  throwCorrelationFailure();
}

async function admitNativeOverlayFollowup(
  options: Parameters<typeof handleNativeFacadeCommitAcknowledged>[0],
  pending: NativeFacadePendingCommit | undefined,
  followup: NativeFacadePendingCommit,
  applied: NativeAppliedCommit,
  watermark: NativeOutputWatermark,
  cleanup: NativeCommitCleanup,
  cancelCorrelation: NativeCorrelationCancellation,
  throwCorrelationFailure: NativeCorrelationFailure,
): Promise<void> {
  if (options.onNativeOverlayFollowup === undefined) {
    throw new Error("native overlay follow-up has no admission queue");
  }
  const authorityBeforeDiscard = nativeFacadeCommitAuthorityForApplied(options, applied);
  const invalidationBeforeDiscard = nativeCommitInvalidation({
    abortedRootEpochs: options.abortedRootEpochs,
    applied,
    authority: authorityBeforeDiscard,
    disposed: options.disposed,
    failure: options.failure,
    pending,
  });
  if (invalidationBeforeDiscard !== null) {
    await discardInvalidNativeCommit(
      options,
      pending,
      applied,
      watermark,
      cleanup,
      cancelCorrelation,
      throwCorrelationFailure,
      invalidationBeforeDiscard === "aborted",
    );
    if (
      invalidationBeforeDiscard === "stale" &&
      !isNativeCommitAborted(options.abortedRootEpochs, pending, applied) &&
      !options.disposed() &&
      options.failure() === null
    )
      options.onNativeOverlaySuperseded?.();
    return;
  }
  // The natural frame is a geometry probe. Discard its output before the
  // explicit overlay frame is admitted so one public frame cannot flash
  // through two physical writes.
  let drainResult: { readonly watermarkSettled: boolean };
  try {
    drainResult = await options.output.queue(watermark, true);
  } catch (error: unknown) {
    const aborted = isNativeCommitAborted(options.abortedRootEpochs, pending, applied);
    if (aborted) options.output.removeRootEpoch(watermark.rootEpoch);
    cleanup(pending?.context.rootEpoch ?? applied.rootEpoch, aborted);
    cancelCorrelation();
    throw error;
  }
  const authorityAfterDiscard = nativeFacadeCommitAuthorityForApplied(options, applied);
  const invalidationAfterDiscard = nativeCommitInvalidation({
    abortedRootEpochs: options.abortedRootEpochs,
    applied,
    authority: authorityAfterDiscard,
    disposed: options.disposed,
    failure: options.failure,
    pending,
  });
  if (invalidationAfterDiscard !== null) {
    const aborted = invalidationAfterDiscard === "aborted";
    if (aborted) options.output.removeRootEpoch(watermark.rootEpoch);
    cleanup(pending?.context.rootEpoch ?? applied.rootEpoch, aborted);
    cancelCorrelation();
    if (
      invalidationAfterDiscard === "stale" &&
      !isNativeCommitAborted(options.abortedRootEpochs, pending, applied) &&
      !options.disposed() &&
      options.failure() === null
    )
      options.onNativeOverlaySuperseded?.();
    throwCorrelationFailure();
    return;
  }
  if (!drainResult.watermarkSettled) {
    throw new Error("native overlay natural output did not settle before its follow-up");
  }
  cleanup();
  options.onNativeOverlayFollowup(followup);
  throwCorrelationFailure();
  clearRecoverableNativeOutputFailure(options);
}

async function publishNativeCommitOutput(
  options: Parameters<typeof handleNativeFacadeCommitAcknowledged>[0],
  pending: NativeFacadePendingCommit | undefined,
  applied: NativeAppliedCommit,
  watermark: NativeOutputWatermark,
  cleanup: NativeCommitCleanup,
  cancelCorrelation: NativeCorrelationCancellation,
  throwCorrelationFailure: NativeCorrelationFailure,
): Promise<void> {
  const authorityBeforeCorrelation = nativeFacadeCommitAuthorityForApplied(options, applied);
  const invalidationBeforeCorrelation = nativeCommitInvalidation({
    abortedRootEpochs: options.abortedRootEpochs,
    applied,
    authority: authorityBeforeCorrelation,
    disposed: options.disposed,
    failure: options.failure,
    pending,
  });
  if (invalidationBeforeCorrelation !== null) {
    await discardInvalidNativeCommit(
      options,
      pending,
      applied,
      watermark,
      cleanup,
      cancelCorrelation,
      throwCorrelationFailure,
      invalidationBeforeCorrelation === "aborted",
    );
    return;
  }
  options.onNativeOutputCorrelation?.(watermark);
  const authorityAfterCorrelation = nativeFacadeCommitAuthorityForApplied(options, applied);
  const invalidationAfterCorrelation = nativeCommitInvalidation({
    abortedRootEpochs: options.abortedRootEpochs,
    applied,
    authority: authorityAfterCorrelation,
    disposed: options.disposed,
    failure: options.failure,
    pending,
  });
  if (invalidationAfterCorrelation !== null) {
    await discardInvalidNativeCommit(
      options,
      pending,
      applied,
      watermark,
      cleanup,
      cancelCorrelation,
      throwCorrelationFailure,
      invalidationAfterCorrelation === "aborted",
    );
    return;
  }
  const authorityBeforeDrain = nativeFacadeCommitAuthorityForApplied(options, applied);
  const invalidationBeforeDrain = nativeCommitInvalidation({
    abortedRootEpochs: options.abortedRootEpochs,
    applied,
    authority: authorityBeforeDrain,
    disposed: options.disposed,
    failure: options.failure,
    pending,
  });
  if (invalidationBeforeDrain !== null) {
    await discardInvalidNativeCommit(
      options,
      pending,
      applied,
      watermark,
      cleanup,
      cancelCorrelation,
      throwCorrelationFailure,
      invalidationBeforeDrain === "aborted",
    );
    return;
  }
  const drainResult = await options.output.queue(watermark);
  const authorityAfterOutput = nativeFacadeCommitAuthorityForApplied(options, applied);
  const invalidationAfterOutput = nativeCommitInvalidation({
    abortedRootEpochs: options.abortedRootEpochs,
    applied,
    authority: authorityAfterOutput,
    disposed: options.disposed,
    failure: options.failure,
    pending,
  });
  if (invalidationAfterOutput !== null) {
    await discardInvalidNativeCommit(
      options,
      pending,
      applied,
      watermark,
      cleanup,
      cancelCorrelation,
      throwCorrelationFailure,
      invalidationAfterOutput === "aborted",
    );
    return;
  }
  if (drainResult.watermarkSettled) options.output.settle(watermark);
  else options.output.remember(watermark);
  if (options.disposed() || options.failure() !== null) {
    cleanup();
    cancelCorrelation();
    return;
  }
  publishNativeCommitEvidence(options, pending, applied, authorityAfterOutput, cleanup);
}

function publishNativeCommitEvidence(
  options: Parameters<typeof handleNativeFacadeCommitAcknowledged>[0],
  pending: NativeFacadePendingCommit | undefined,
  applied: NativeAppliedCommit,
  authority: NativeFacadeCommitAuthority,
  cleanup: NativeCommitCleanup,
): void {
  if (options.kind === "motion") {
    options.onAcceptedMotionCommit?.(applied);
    publishNativeMotionEvidence(options, authority);
    cleanup();
    clearRecoverableNativeOutputFailure(options);
    return;
  }
  publishAcknowledgedNativeCommit({
    acknowledgement: options.acknowledgement,
    applied,
    currentArtifacts: authority.artifacts,
    currentAuthority: options.currentAuthority,
    deferPublicationUntilCommit: options.deferPublicationUntilCommit,
    interaction: options.interaction,
    onNativeOverlayFollowup: options.onNativeOverlayFollowup,
    onPublished: options.onPublished,
    pendingCommits: options.pendingCommits,
    pendingPublications: options.pendingPublications,
    routeBridge: options.routeBridge,
    skipNativeOverlayFollowup: pending?.nativeOverlayFollowup !== undefined,
    onAcceptedAppliedCommit: options.onAcceptedAppliedCommit,
  });
  cleanup();
  clearRecoverableNativeOutputFailure(options);
}

function publishNativeMotionEvidence(
  options: Parameters<typeof handleNativeFacadeCommitAcknowledged>[0],
  authority: NativeFacadeCommitAuthority,
): void {
  const submission = options.submission;
  if (submission === undefined || isNativeUint8Array(submission)) return;
  const context = submission.context;
  if (context === undefined || context.targetBindings === undefined) return;
  const matchingPending = findPendingMotionScene(options, context);
  const artifacts =
    matchingPending?.artifacts ??
    (sameMotionArtifactScene(authority.artifacts, context) ? authority.artifacts : undefined);
  if (artifacts === undefined || artifacts === null) return;
  publishAcknowledgedNativeMotionCommit({
    acknowledgement: options.acknowledgement,
    applied: options.applied,
    context,
    artifacts,
    currentArtifacts: authority.artifacts,
    semanticCommitPending: matchingPending !== undefined,
    deferPublicationUntilCommit: options.deferPublicationUntilCommit,
    currentAuthority: options.currentAuthority,
    interaction: options.interaction,
    onPublished: options.onPublished,
    pendingPublications: options.pendingPublications,
    routeBridge: options.routeBridge,
  });
}

function findPendingMotionScene(
  options: Parameters<typeof handleNativeFacadeCommitAcknowledged>[0],
  context: NativeCommitContext,
): NativeFacadePendingCommit | undefined {
  const matches = (pending: NativeFacadePendingCommit): boolean =>
    pending.context.sessionGeneration === context.sessionGeneration &&
    pending.context.sceneRevision === context.sceneRevision &&
    pending.context.rootEpoch === context.rootEpoch &&
    pending.context.columns === context.columns &&
    pending.context.rows === context.rows &&
    pending.context.frame === context.frame &&
    sameNativeTargetBindings(pending.context.targetBindings, context.targetBindings);
  return (
    Array.from(options.pendingCommits.values()).find(matches) ??
    options.pendingCommitQueue?.find(matches)
  );
}

function sameMotionArtifactScene(
  artifacts: InputInteractionArtifactSnapshot | null | undefined,
  context: NativeCommitContext,
): artifacts is InputInteractionArtifactSnapshot {
  return (
    artifacts !== undefined &&
    artifacts !== null &&
    artifacts.sessionGeneration === context.sessionGeneration &&
    artifacts.sceneRevision === context.sceneRevision
  );
}

function sameNativeTargetBindings(
  first: NativeCommitContext["targetBindings"],
  second: NativeCommitContext["targetBindings"],
): boolean {
  if (first === undefined || second === undefined) return first === second;
  return (
    first.length === second.length &&
    first.every((binding, index) => {
      const candidate = second[index];
      return (
        candidate !== undefined &&
        binding.publicNode === candidate.publicNode &&
        binding.nativeNode === candidate.nativeNode &&
        binding.generation === candidate.generation
      );
    })
  );
}

function clearRecoverableNativeOutputFailure(
  options: Parameters<typeof handleNativeFacadeCommitAcknowledged>[0],
): void {
  if (options.recoverableOutputFailure() !== null) options.clearRecoverableOutputFailure();
}

type NativeOverlayFollowupDecision =
  | { readonly kind: "followup"; readonly pending: NativeFacadePendingCommit }
  | { readonly kind: "superseded" };

function nativeOverlayFollowupFor(
  pending: NativeFacadePendingCommit | undefined,
  acknowledgement: NativeFacadeCommitAcknowledgement,
  applied: NativeAppliedCommit,
  authority: NativeFacadeCommitAuthority,
): NativeOverlayFollowupDecision | null {
  if (pending === undefined || pending.nativeOverlayFollowup === undefined) return null;
  const createFollowup = pending.nativeOverlayFollowup;
  if (applied.transaction !== acknowledgement.transaction) {
    throw new Error("native applied commit witness does not match its acknowledgement");
  }
  const geometry = applied.geometry;
  if (geometry === undefined || geometry.witness === undefined) {
    throw new Error("native applied commit is missing its geometry witness");
  }
  if (
    applied.sessionGeneration !== pending.context.sessionGeneration ||
    applied.sceneRevision !== pending.context.sceneRevision ||
    applied.rootEpoch !== pending.context.rootEpoch ||
    applied.columns !== pending.context.columns ||
    applied.rows !== pending.context.rows
  ) {
    throw new Error("native applied commit witness does not match its admitted scene");
  }
  if (!isNativeFacadeCommitCurrent(pending, authority)) {
    return Object.freeze({ kind: "superseded" });
  }
  const followup = createFollowup(applied);
  return followup === null ? null : Object.freeze({ kind: "followup", pending: followup });
}
