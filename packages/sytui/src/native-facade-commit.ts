import { failNativeRenderLayout } from "./host/render-publication-private.ts";
import { sameNativeFacadePublicationContext } from "./native-facade-admission.ts";
import {
  processSelectionPaintAcknowledgement,
  type NativeSelectionPaintTicket,
} from "./selection-paint.ts";
import {
  cleanupNativeFacadePublicationContext,
  guardNativeFacadeRootOutput,
} from "./native-facade-root-abort.ts";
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
} from "./host/index.ts";
import type { NativeMotionIntent, NativeOverlayPlan } from "./jsx/index.ts";
import { nativeOutputWatermark } from "./native-facade-output.ts";
import {
  isNativeCommitAborted,
  isNativeFacadeCommitCurrent,
  nativeCommitInvalidation,
  type NativeCommitInvalidation,
  nativeFacadeCommitAuthorityForApplied,
  type NativeFacadeCommitAuthority,
  type NativeFacadeCurrentArtifacts,
} from "./native-facade-authority.ts";
import {
  assertAppliedNativeCorrelation,
  cancelNativeRootCorrelation,
} from "./native-facade-root-support.ts";
import {
  publishAcknowledgedNativeCommit,
  publishAcknowledgedNativeMotionCommit,
  publishSelectionPaintEvidence,
  stageAcknowledgedNativeRender,
} from "./native-facade-publication.ts";
import { omitUndefinedFor } from "./runtime/optional.ts";
import { isNativeUint8Array } from "./runtime/native-safe.ts";
export { isNativeFacadeCommitCurrent, type NativeFacadeCommitAuthority };
export {
  createNativeFacadeCommitAdmissionHandler,
  registerNativeFacadeCommit,
} from "./native-facade-admission.ts";
export {
  flushNativeFacadePublications,
  flushPendingNativePublications,
  flushPendingNativePublicationsForEpoch,
} from "./native-facade-publication.ts";

export interface NativeFacadePendingCommit {
  readonly selectionPaint?: NativeSelectionPaintTicket;
  /** Hands back what the frame owed the screen, when it is dropped before native admitted it. */
  readonly restore?: () => void;
  readonly bytes: Uint8Array;
  readonly context: NativeCommitContext;
  readonly motionIntents?: readonly NativeMotionIntent[];
  readonly artifacts?: InputInteractionArtifactSnapshot;
  readonly nativeOverlayPlan?: NativeOverlayPlan;
}

export interface NativeFacadePendingPublication {
  readonly evidence: NativeInteractionEvidence;
  readonly rootEpoch: string;
}

export interface NativeFacadeCommitAcknowledgement {
  readonly accepted: boolean;
  readonly transaction: string;
}

export interface NativeFacadeAppliedPublication {
  readonly nativeMutationTransactionId: string;
  readonly context: NativeCommitContext;
  readonly applied: NativeAppliedCommit;
}

interface AppliedPublicationObserver {
  readonly receive: (fact: NativeFacadeAppliedPublication) => void;
  readonly failed: (fact: NativeFacadeAppliedPublication, error: unknown) => void;
  readonly preserveRoot: (
    context: NativeCommitContext | undefined,
    applied: NativeAppliedCommit,
  ) => boolean;
  active: boolean;
}

type PendingCommits = Map<string, NativeFacadePendingCommit>;
const APPLIED_PUBLICATIONS = new WeakMap<PendingCommits, AppliedPublicationObserver>();

export function registerNativeFacadeAppliedPublicationObserver(
  pendingCommits: PendingCommits,
  receive: AppliedPublicationObserver["receive"],
  failed: AppliedPublicationObserver["failed"],
  preserveRoot: AppliedPublicationObserver["preserveRoot"],
): () => void {
  if (APPLIED_PUBLICATIONS.get(pendingCommits)?.active === true)
    throw new Error("native applied publication consumer already registered");
  const observer: AppliedPublicationObserver = { receive, failed, preserveRoot, active: true };
  APPLIED_PUBLICATIONS.set(pendingCommits, observer);
  return () => {
    // Retain retirement so acknowledgements arriving after removal still fail closed.
    observer.active = false;
  };
}

interface AppliedPublicationDelivery {
  readonly retired: () => boolean;
  readonly preserveRoot: AppliedPublicationObserver["preserveRoot"];
  readonly failed: (error: unknown) => void;
  readonly publish: (pending: NativeFacadePendingCommit, applied: NativeAppliedCommit) => void;
}

interface NativeFacadeOutputQueue {
  readonly removeRootEpoch: (rootEpoch: string) => void;
  readonly discardPrepared?: (transaction: string) => Promise<void>;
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
  readonly committedScene?: NativeFacadePendingCommit;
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
  readonly reportFailure?: (error: unknown) => void;
  readonly pendingPublications: NativeFacadePendingPublication[];
  readonly routeBridge: NativeInteractionRouteBridge | null;
  readonly nativeRecoveryTransactions: Set<string>;
  readonly recoverableOutputFailure: () => unknown;
  readonly clearRecoverableOutputFailure: () => void;
}): Promise<void> {
  const { acknowledgement, disposed } = options;
  const pending = options.pendingCommits.get(acknowledgement.transaction);
  if (pending?.selectionPaint !== undefined) {
    await processSelectionPaintAcknowledgement(
      options,
      pending,
      pending.selectionPaint,
      publishSelectionPaintEvidence,
    );
    return;
  }
  const delivery = createAppliedPublicationDelivery(options);
  options = {
    ...options,
    disposed: () => disposed() || delivery.retired(),
    output: guardNativeFacadeRootOutput(options.output, () =>
      delivery.preserveRoot(pending?.context, options.applied),
    ),
  };
  let completed = false;
  let correlationCancelled = false;
  let correlationFailure: unknown;
  let hasCorrelationFailure = false;
  const cancelCorrelation = (): void => {
    if (correlationCancelled) return;
    if (delivery.preserveRoot(pending?.context, options.applied)) return;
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
  const cleanup = (rootEpoch?: string, clearRootState = false): void =>
    cleanupNativeFacadePublicationContext(
      options,
      acknowledgement.transaction,
      pending,
      sameNativeFacadePublicationContext,
      rootEpoch !== undefined && clearRootState,
    );

  try {
    await processNativeFacadeCommitAcknowledgement(
      options,
      acknowledgement,
      pending,
      cleanup,
      cancelCorrelation,
      throwCorrelationFailure,
      delivery,
    );
    completed = true;
  } catch (error: unknown) {
    failNativeRenderLayout(options.interaction, error);
    try {
      await options.output.discardPrepared?.(acknowledgement.transaction);
    } catch (discardFailure: unknown) {
      throw new AggregateError([error, discardFailure], "native candidate discard failed", {
        cause: discardFailure,
      });
    }
    delivery.failed(error);
    throw error;
  } finally {
    if (!completed) {
      const rootEpoch = pending?.context.rootEpoch ?? options.applied.rootEpoch;
      const aborted = isNativeCommitAborted(options.abortedRootEpochs, pending, options.applied);
      if (aborted) options.output.removeRootEpoch(options.applied.rootEpoch);
      cleanup(rootEpoch, aborted);
      // A real failure rejects the output barriers itself. Cancelling here would hand the app an
      // abort error first, and it would rebuild the frame against the failing facade.
      if (aborted) cancelCorrelation();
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
  delivery: AppliedPublicationDelivery,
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
  const invalidation = invalidationFor(options, applied, pending, authority);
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
    delivery,
  );
}

function invalidationFor(
  options: Parameters<typeof handleNativeFacadeCommitAcknowledged>[0],
  applied: NativeAppliedCommit,
  pending: NativeFacadePendingCommit | undefined,
  authority = nativeFacadeCommitAuthorityForApplied(options, applied),
): NativeCommitInvalidation | null {
  return nativeCommitInvalidation({
    abortedRootEpochs: options.abortedRootEpochs,
    applied,
    authority,
    disposed: options.disposed,
    failure: options.failure,
    pending,
  });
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

async function publishNativeCommitOutput(
  options: Parameters<typeof handleNativeFacadeCommitAcknowledged>[0],
  pending: NativeFacadePendingCommit | undefined,
  applied: NativeAppliedCommit,
  watermark: NativeOutputWatermark,
  cleanup: NativeCommitCleanup,
  cancelCorrelation: NativeCorrelationCancellation,
  throwCorrelationFailure: NativeCorrelationFailure,
  delivery: AppliedPublicationDelivery,
): Promise<void> {
  const discard = (aborted: boolean): Promise<void> =>
    discardInvalidNativeCommit(
      options,
      pending,
      applied,
      watermark,
      cleanup,
      cancelCorrelation,
      throwCorrelationFailure,
      aborted,
    );
  const submission = options.submission;
  const motionScene =
    options.kind === "motion" &&
    submission !== undefined &&
    !isNativeUint8Array(submission) &&
    submission.context !== undefined
      ? findPendingMotionScene(options, submission.context)
      : undefined;
  // Probe motion cannot precede final overlay layout and cancellation.
  if (motionScene?.nativeOverlayPlan !== undefined) {
    await discard(false);
    return;
  }
  const layout = await stageAcknowledgedNativeRender(options.interaction, pending, applied);
  try {
    if (layout?.discard === true) {
      await discard(true);
      return;
    }
    const invalidationBeforeCorrelation = invalidationFor(options, applied, pending);
    if (invalidationBeforeCorrelation !== null) {
      await discard(invalidationBeforeCorrelation === "aborted");
      return;
    }
    options.onNativeOutputCorrelation?.(watermark);
    const invalidationAfterCorrelation = invalidationFor(options, applied, pending);
    if (invalidationAfterCorrelation !== null) {
      await discard(invalidationAfterCorrelation === "aborted");
      return;
    }
    const drainResult = await options.output.queue(watermark);
    const authorityAfterOutput = nativeFacadeCommitAuthorityForApplied(options, applied);
    const invalidationAfterOutput = invalidationFor(
      options,
      applied,
      pending,
      authorityAfterOutput,
    );
    if (invalidationAfterOutput !== null) {
      await discard(invalidationAfterOutput === "aborted");
      return;
    }
    if (drainResult.watermarkSettled) options.output.settle(watermark);
    else options.output.remember(watermark);
    if (options.disposed() || options.failure() !== null) {
      cleanup();
      cancelCorrelation();
      return;
    }
    publishNativeCommitEvidence(options, pending, applied, authorityAfterOutput, cleanup, delivery);
  } finally {
    layout?.complete();
  }
}

function publishNativeCommitEvidence(
  options: Parameters<typeof handleNativeFacadeCommitAcknowledged>[0],
  pending: NativeFacadePendingCommit | undefined,
  applied: NativeAppliedCommit,
  authority: NativeFacadeCommitAuthority,
  cleanup: NativeCommitCleanup,
  delivery: AppliedPublicationDelivery,
): void {
  if (options.kind === "motion") {
    options.onAcceptedMotionCommit?.(applied);
    publishNativeMotionEvidence(options, authority);
    cleanup();
    if (options.recoverableOutputFailure() !== null) options.clearRecoverableOutputFailure();
    return;
  }
  const retained = options.pendingCommits.get(options.acknowledgement.transaction);
  if (retained !== pending) return;
  publishAcknowledgedNativeCommit(
    omitUndefinedFor({
      acknowledgement: options.acknowledgement,
      applied,
      currentArtifacts: authority.artifacts,
      currentAuthority: options.currentAuthority,
      deferPublicationUntilCommit: options.deferPublicationUntilCommit,
      interaction: options.interaction,
      onPublished: options.onPublished,
      reportFailure: options.reportFailure,
      pendingCommits: options.pendingCommits,
      pendingPublications: options.pendingPublications,
      routeBridge: options.routeBridge,
      onAcceptedAppliedCommit: (witness) => {
        if (retained !== undefined) delivery.publish(retained, witness);
        else options.onAcceptedAppliedCommit?.(witness);
      },
    }),
  );
  cleanup();
  if (options.recoverableOutputFailure() !== null) options.clearRecoverableOutputFailure();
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
  const committedScene =
    options.committedScene !== undefined &&
    sameNativeFacadePublicationContext(options.committedScene.context, context)
      ? options.committedScene
      : undefined;
  const artifacts =
    matchingPending?.artifacts ??
    (authority.artifacts?.sessionGeneration === context.sessionGeneration &&
    authority.artifacts.sceneRevision === context.sceneRevision
      ? authority.artifacts
      : undefined);
  if (artifacts === undefined || artifacts === null) return;
  publishAcknowledgedNativeMotionCommit(
    omitUndefinedFor({
      acknowledgement: options.acknowledgement,
      applied: options.applied,
      context,
      artifacts,
      nativeOverlayPlan: matchingPending?.nativeOverlayPlan ?? committedScene?.nativeOverlayPlan,
      currentArtifacts: authority.artifacts,
      semanticCommitPending: matchingPending !== undefined,
      deferPublicationUntilCommit: options.deferPublicationUntilCommit,
      currentAuthority: options.currentAuthority,
      interaction: options.interaction,
      onPublished: options.onPublished,
      reportFailure: options.reportFailure,
      pendingPublications: options.pendingPublications,
      routeBridge: options.routeBridge,
    }),
  );
}

function findPendingMotionScene(
  options: Parameters<typeof handleNativeFacadeCommitAcknowledged>[0],
  context: NativeCommitContext,
): NativeFacadePendingCommit | undefined {
  const matches = (pending: NativeFacadePendingCommit): boolean =>
    sameNativeFacadePublicationContext(pending.context, context);
  const admitted = Array.from(options.pendingCommits.values()).find(matches);
  return admitted ?? options.pendingCommitQueue?.find(matches);
}

function createAppliedPublicationDelivery(
  options: Parameters<typeof handleNativeFacadeCommitAcknowledged>[0],
): AppliedPublicationDelivery {
  const observer = APPLIED_PUBLICATIONS.get(options.pendingCommits);
  let delivered: NativeFacadeAppliedPublication | null = null;
  const observerCurrent = (): boolean =>
    observer?.active === true && APPLIED_PUBLICATIONS.get(options.pendingCommits) === observer;
  return {
    retired: () => observer !== undefined && !observerCurrent(),
    preserveRoot: (context, applied) =>
      observer !== undefined && observer.preserveRoot(context, applied),
    failed: (error) => {
      if (delivered === null || observer === undefined || !observerCurrent()) return;
      try {
        observer.failed(delivered, error);
      } catch (cleanupError: unknown) {
        if (cleanupError !== error)
          throw new AggregateError([error, cleanupError], "native applied publication failed", {
            cause: cleanupError,
          });
      }
    },
    publish: (retained, applied) => {
      const failures: unknown[] = [];
      if (observer !== undefined && observerCurrent()) {
        delivered = Object.freeze({
          nativeMutationTransactionId: options.acknowledgement.transaction,
          context: retained.context,
          applied,
        });
        try {
          observer.receive(delivered);
        } catch (error: unknown) {
          failures.push(error);
        }
      }
      try {
        options.onAcceptedAppliedCommit?.(applied);
      } catch (error: unknown) {
        if (!failures.includes(error)) failures.push(error);
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1)
        throw new AggregateError(failures, "native applied publication delivery failed");
    },
  };
}
