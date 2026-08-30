import type {
  InputInteractionArtifactSnapshot,
  InputInteractionHost,
  NativeAppliedCommit,
  NativeCommitContext,
  NativeCommitEvidence,
  NativeCommitSubmission,
  NativeInteractionEvidence,
  NativeInteractionRouteBridge,
  NativeOrchestratorOptions,
  NativeOutputWatermark,
} from "@sytui/host-node";
import { nativeEvidence } from "./native-input-boundary.ts";
import { nativeOutputWatermark } from "./native-facade-output.ts";
import {
  assertAppliedNativeCorrelation,
  discardPendingNativeCommit,
} from "./native-facade-root-support.ts";
import { isNativeUint8Array } from "./native-safe.ts";
import { normalizeNativeOverlayGeometry, type NativeOverlayPlan } from "@sytui/jsx";

export interface NativeFacadePendingCommit {
  readonly bytes: Uint8Array;
  readonly context: NativeCommitContext;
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

/** Live scene identity used to fence native work that crosses an await. */
export interface NativeFacadeCommitAuthority {
  readonly artifacts: InputInteractionArtifactSnapshot | null | undefined;
  readonly rootEpoch: string;
  readonly columns: number;
  readonly rows: number;
}

type NativeFacadeCurrentArtifacts =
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
  } catch {
    throw new Error("native applied commit has a non-numeric scene revision");
  }
}

function currentCommitAuthority(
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
  readonly abortedRootEpochs: ReadonlySet<string>;
  readonly pendingCommits: Map<string, NativeFacadePendingCommit>;
  readonly pendingCommitQueue?: NativeFacadePendingCommit[];
  readonly output: NativeFacadeOutputQueue;
  readonly onNativeOutputCorrelation: ((watermark: NativeOutputWatermark) => void) | undefined;
  readonly onNativeRootAborted?:
    | ((correlation: { readonly frame: string; readonly rootEpoch: string }) => void)
    | undefined;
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
  const cancelCorrelation = (): void => {
    if (correlationCancelled) return;
    const frame = pending?.context.frame ?? options.applied.frame;
    if (frame === undefined || frame.length === 0) return;
    correlationCancelled = true;
    options.onNativeRootAborted?.({
      frame,
      rootEpoch: pending?.context.rootEpoch ?? options.applied.rootEpoch,
    });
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
    const applied = options.applied;
    const watermark = nativeOutputWatermark(applied);
    const abortedRootEpoch = pending?.context.rootEpoch ?? applied.rootEpoch;
    if (options.abortedRootEpochs.has(abortedRootEpoch)) {
      await discardAbortedNativeCommit(
        options,
        watermark,
        abortedRootEpoch,
        cleanup,
        cancelCorrelation,
      );
      completed = true;
      return;
    }
    assertAppliedNativeCorrelation(pending, applied);
    const authority = currentCommitAuthority(options, applied);
    const nativeOverlayDecision = nativeOverlayFollowupFor(
      pending,
      acknowledgement,
      applied,
      authority,
    );
    if (nativeOverlayDecision?.kind === "superseded") {
      await discardSupersededNativeCommit(
        options,
        watermark,
        pending?.context.rootEpoch ?? applied.rootEpoch,
        cleanup,
        cancelCorrelation,
      );
      completed = true;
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
      );
      completed = true;
      return;
    }
    await publishNativeCommitOutput(
      options,
      pending,
      applied,
      watermark,
      cleanup,
      cancelCorrelation,
    );
    completed = true;
  } finally {
    if (!completed) {
      cleanup();
      cancelCorrelation();
    }
  }
}

type NativeCommitCleanup = (rootEpoch?: string, clearRootState?: boolean) => void;
type NativeCorrelationCancellation = () => void;

async function discardAbortedNativeCommit(
  options: Parameters<typeof handleNativeFacadeCommitAcknowledged>[0],
  watermark: NativeOutputWatermark,
  rootEpoch: string,
  cleanup: NativeCommitCleanup,
  cancelCorrelation: NativeCorrelationCancellation,
): Promise<void> {
  options.output.removeRootEpoch(watermark.rootEpoch);
  cleanup(rootEpoch, true);
  cancelCorrelation();
  const drainResult = await options.output.queue(watermark, true);
  if (drainResult.watermarkSettled) options.output.settle();
}

async function discardSupersededNativeCommit(
  options: Parameters<typeof handleNativeFacadeCommitAcknowledged>[0],
  watermark: NativeOutputWatermark,
  rootEpoch: string,
  cleanup: NativeCommitCleanup,
  cancelCorrelation: NativeCorrelationCancellation,
): Promise<void> {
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
  options.onNativeOverlaySuperseded?.();
  clearRecoverableNativeOutputFailure(options);
}

async function admitNativeOverlayFollowup(
  options: Parameters<typeof handleNativeFacadeCommitAcknowledged>[0],
  pending: NativeFacadePendingCommit | undefined,
  followup: NativeFacadePendingCommit,
  applied: NativeAppliedCommit,
  watermark: NativeOutputWatermark,
  cleanup: NativeCommitCleanup,
  cancelCorrelation: NativeCorrelationCancellation,
): Promise<void> {
  if (options.onNativeOverlayFollowup === undefined) {
    throw new Error("native overlay follow-up has no admission queue");
  }
  // The natural frame is a geometry probe. Discard its output before the
  // explicit overlay frame is admitted so one public frame cannot flash
  // through two physical writes.
  let drainResult: { readonly watermarkSettled: boolean };
  try {
    drainResult = await options.output.queue(watermark, true);
  } catch (error: unknown) {
    cancelCorrelation();
    throw error;
  }
  const authorityAfterDiscard = currentCommitAuthority(options, applied);
  const staleAfterDiscard =
    pending === undefined || !isNativeFacadeCommitCurrent(pending, authorityAfterDiscard);
  if (options.disposed() || options.failure() !== null || staleAfterDiscard) {
    cleanup(pending?.context.rootEpoch ?? applied.rootEpoch);
    cancelCorrelation();
    if (!options.disposed() && options.failure() === null && staleAfterDiscard)
      options.onNativeOverlaySuperseded?.();
    return;
  }
  if (options.abortedRootEpochs.has(applied.rootEpoch)) {
    cleanup(applied.rootEpoch, true);
    return;
  }
  if (!drainResult.watermarkSettled) {
    throw new Error("native overlay natural output did not settle before its follow-up");
  }
  cleanup();
  options.onNativeOverlayFollowup(followup);
  clearRecoverableNativeOutputFailure(options);
}

async function publishNativeCommitOutput(
  options: Parameters<typeof handleNativeFacadeCommitAcknowledged>[0],
  pending: NativeFacadePendingCommit | undefined,
  applied: NativeAppliedCommit,
  watermark: NativeOutputWatermark,
  cleanup: NativeCommitCleanup,
  cancelCorrelation: NativeCorrelationCancellation,
): Promise<void> {
  options.onNativeOutputCorrelation?.(watermark);
  const drainResult = await options.output.queue(watermark);
  const authorityAfterOutput = currentCommitAuthority(options, applied);
  const stale =
    pending !== undefined && !isNativeFacadeCommitCurrent(pending, authorityAfterOutput);
  if (
    options.disposed() ||
    options.failure() !== null ||
    options.abortedRootEpochs.has(applied.rootEpoch) ||
    stale
  ) {
    cleanup(
      options.abortedRootEpochs.has(applied.rootEpoch)
        ? applied.rootEpoch
        : pending?.context.rootEpoch,
      options.abortedRootEpochs.has(applied.rootEpoch),
    );
    cancelCorrelation();
    return;
  }
  if (drainResult.watermarkSettled) options.output.settle(watermark);
  else options.output.remember(watermark);
  if (options.disposed() || options.failure() !== null) {
    cleanup();
    cancelCorrelation();
    return;
  }
  publishAcknowledgedNativeCommit({
    acknowledgement: options.acknowledgement,
    applied,
    currentArtifacts: authorityAfterOutput.artifacts,
    currentAuthority: options.currentAuthority,
    deferPublicationUntilCommit: options.deferPublicationUntilCommit,
    interaction: options.interaction,
    onNativeOverlayFollowup: options.onNativeOverlayFollowup,
    onPublished: options.onPublished,
    pendingCommits: options.pendingCommits,
    pendingPublications: options.pendingPublications,
    routeBridge: options.routeBridge,
    skipNativeOverlayFollowup: pending?.nativeOverlayFollowup !== undefined,
  });
  cleanup();
  clearRecoverableNativeOutputFailure(options);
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

interface NativeFacadeCommitAdmissionState {
  readonly abortedRootEpochs: ReadonlySet<string>;
  readonly nativeRecoveryTransactions: Set<string>;
  readonly pendingCommitQueue: NativeFacadePendingCommit[];
  readonly pendingCommits: Map<string, NativeFacadePendingCommit>;
}

export function createNativeFacadeCommitAdmissionHandler(
  state: NativeFacadeCommitAdmissionState,
): NonNullable<NativeOrchestratorOptions["onCommitAdmitted"]> {
  return (acknowledgement, submission, recoveryFor): void => {
    registerNativeFacadeCommit(
      acknowledgement.transaction,
      state.pendingCommitQueue,
      state.pendingCommits,
      submission,
      recoveryFor,
      state.abortedRootEpochs,
    );
    if (recoveryFor !== undefined) {
      state.nativeRecoveryTransactions.delete(recoveryFor);
      state.nativeRecoveryTransactions.add(acknowledgement.transaction);
    }
  };
}

export function registerNativeFacadeCommit(
  transaction: string,
  pendingCommitQueue: NativeFacadePendingCommit[],
  pendingCommits: Map<string, NativeFacadePendingCommit>,
  submission?: NativeCommitSubmission | Uint8Array,
  recoveryFor?: string,
  abortedRootEpochs?: ReadonlySet<string>,
): void {
  if (recoveryFor !== undefined) {
    const pending = pendingCommits.get(recoveryFor);
    if (pending === undefined || transaction === recoveryFor || pendingCommits.has(transaction)) {
      throw new Error("native recovery admission cannot be linked to its retained commit");
    }
    const replacement = replacePendingSubmission(pending, submission);
    pendingCommits.delete(recoveryFor);
    pendingCommits.set(transaction, replacement);
    return;
  }
  const pendingIndex = pendingCommitIndex(pendingCommitQueue, submission);
  if (pendingIndex === -1) {
    if (isAbortedRootSubmission(submission, abortedRootEpochs)) return;
    throw new Error("native admission cannot be linked to its retained commit");
  }
  const pending = pendingCommitQueue[pendingIndex];
  if (pending === undefined || pendingCommits.has(transaction)) {
    throw new Error("native admission cannot be linked to its retained commit");
  }
  const replacement = replacePendingSubmission(pending, submission);
  pendingCommitQueue.splice(pendingIndex, 1);
  pendingCommits.set(transaction, replacement);
}

function pendingCommitIndex(
  pendingCommitQueue: readonly NativeFacadePendingCommit[],
  submission: NativeCommitSubmission | Uint8Array | undefined,
): number {
  try {
    if (
      submission === undefined ||
      isNativeUint8Array(submission) ||
      submission.context === undefined
    )
      return pendingCommitQueue.length === 0 ? -1 : 0;
    return pendingCommitQueue.findIndex((pending) => matchesPendingCommit(pending, submission));
  } catch {
    return -1;
  }
}

function matchesPendingCommit(
  pending: NativeFacadePendingCommit,
  submission: NativeCommitSubmission,
): boolean {
  const context = submission.context;
  if (context === undefined) return false;
  const pendingContext = pending.context;
  if (
    pendingContext.sessionGeneration !== context.sessionGeneration ||
    pendingContext.sceneRevision !== context.sceneRevision ||
    pendingContext.rootEpoch !== context.rootEpoch ||
    pendingContext.columns !== context.columns ||
    pendingContext.rows !== context.rows ||
    !sameNativeValue(pendingContext, context)
  )
    return false;
  if (pending.bytes.byteLength !== submission.bytes.byteLength) return false;
  for (let index = 0; index < pending.bytes.byteLength; index += 1) {
    if (pending.bytes[index] !== submission.bytes[index]) return false;
  }
  return true;
}

function sameNativeValue(
  left: unknown,
  right: unknown,
  seen = new WeakMap<object, object>(),
): boolean {
  if (Object.is(left, right)) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object")
    return false;
  if (Object.getPrototypeOf(left) !== Object.getPrototypeOf(right)) return false;
  const existing = seen.get(left);
  if (existing !== undefined) return existing === right;
  seen.set(left, right);
  const leftKeys = Reflect.ownKeys(left);
  const rightKeys = Reflect.ownKeys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (!rightKeys.includes(key)) return false;
    const leftDescriptor = Object.getOwnPropertyDescriptor(left, key);
    const rightDescriptor = Object.getOwnPropertyDescriptor(right, key);
    if (
      leftDescriptor === undefined ||
      rightDescriptor === undefined ||
      !("value" in leftDescriptor) ||
      !("value" in rightDescriptor) ||
      !sameNativeValue(leftDescriptor.value, rightDescriptor.value, seen)
    )
      return false;
  }
  return true;
}

function isAbortedRootSubmission(
  submission: NativeCommitSubmission | Uint8Array | undefined,
  abortedRootEpochs: ReadonlySet<string> | undefined,
): boolean {
  try {
    return (
      submission !== undefined &&
      !isNativeUint8Array(submission) &&
      submission.context !== undefined &&
      abortedRootEpochs?.has(submission.context.rootEpoch) === true
    );
  } catch {
    return false;
  }
}

function replacePendingSubmission(
  pending: NativeFacadePendingCommit,
  submission: NativeCommitSubmission | Uint8Array | undefined,
): NativeFacadePendingCommit {
  if (submission === undefined) return pending;
  if (isNativeUint8Array(submission)) {
    return Object.freeze({ ...pending, bytes: new Uint8Array(submission) });
  }
  return Object.freeze({
    ...pending,
    bytes: new Uint8Array(submission.bytes),
    ...(submission.context === undefined ? {} : { context: submission.context }),
  });
}

interface NativeEvidencePublisherOptions {
  readonly interaction: InputInteractionHost | undefined;
  readonly onPublished: (commit: NativeCommitEvidence) => void;
  readonly pendingPublications: NativeFacadePendingPublication[];
  readonly routeBridge: NativeInteractionRouteBridge | null;
  readonly currentAuthority?: () => NativeFacadeCommitAuthority;
}

const MAX_PENDING_NATIVE_PUBLICATIONS = 256;

export function publishAcknowledgedNativeCommit(options: {
  readonly acknowledgement: NativeFacadeCommitAcknowledgement;
  readonly applied: NativeAppliedCommit;
  readonly currentArtifacts: NativeFacadeCurrentArtifacts;
  readonly currentAuthority?: () => NativeFacadeCommitAuthority;
  /** Defer publication while the host still owns the prepared render lease. */
  readonly deferPublicationUntilCommit?: boolean;
  readonly interaction: InputInteractionHost | undefined;
  readonly onNativeOverlayFollowup?: (pending: NativeFacadePendingCommit) => void;
  readonly onPublished: (commit: NativeCommitEvidence) => void;
  readonly pendingCommits: Map<string, NativeFacadePendingCommit>;
  readonly pendingPublications: NativeFacadePendingPublication[];
  readonly routeBridge: NativeInteractionRouteBridge | null;
  readonly skipNativeOverlayFollowup?: boolean;
}): void {
  const { acknowledgement } = options;
  if (!acknowledgement.accepted) throw new Error("native session rejected an admitted commit");
  const pending = options.pendingCommits.get(acknowledgement.transaction);
  options.pendingCommits.delete(acknowledgement.transaction);
  if (pending === undefined || options.routeBridge === null || pending.artifacts === undefined)
    return;
  // Interaction evidence is valid only after the native engine reports the
  // applied frame. Never synthesize that receipt from the admitted context:
  // doing so could route input against a frame Rust did not apply.
  const applied = options.applied;
  const authority = currentCommitAuthority(options, applied);
  const currentArtifacts = authority.artifacts;
  if (!isNativeFacadeCommitCurrent(pending, authority)) return;
  if (applied.transaction !== acknowledgement.transaction) {
    throw new Error("native applied commit witness does not match its acknowledgement");
  }
  const geometry = applied.geometry;
  if (geometry === undefined || geometry.witness === undefined) {
    throw new Error("native applied commit is missing its geometry witness");
  }
  const witness = applied;
  if (
    witness.sessionGeneration !== pending.context.sessionGeneration ||
    witness.sceneRevision !== pending.context.sceneRevision ||
    witness.rootEpoch !== pending.context.rootEpoch ||
    witness.columns !== pending.context.columns ||
    witness.rows !== pending.context.rows
  ) {
    throw new Error("native applied commit witness does not match its admitted scene");
  }
  const normalizedGeometry =
    pending.nativeOverlayPlan === undefined
      ? geometry
      : normalizeNativeOverlayGeometry(geometry, pending.nativeOverlayPlan);
  const commit: NativeCommitEvidence = Object.freeze({
    acknowledged: true,
    transaction: acknowledgement.transaction,
    sessionGeneration: witness.sessionGeneration,
    sceneRevision: witness.sceneRevision,
    rootEpoch: witness.rootEpoch,
    viewport: Object.freeze({ columns: witness.columns, rows: witness.rows }),
    geometry: normalizedGeometry,
  });
  const overlayFollowup =
    options.skipNativeOverlayFollowup === true ? null : pending.nativeOverlayFollowup?.(witness);
  if (overlayFollowup !== null && overlayFollowup !== undefined) {
    if (options.onNativeOverlayFollowup === undefined) {
      throw new Error("native overlay follow-up has no admission queue");
    }
    options.onNativeOverlayFollowup(overlayFollowup);
    return;
  }
  const evidence = nativeEvidence(
    commit,
    pending.artifacts,
    normalizedGeometry,
    pending.context.targetBindings,
  );
  if (shouldDeferNativePublication(options, currentArtifacts, pending.artifacts)) {
    queuePendingNativePublication(options, evidence, witness.rootEpoch);
    return;
  }
  const publication = publishNativeEvidence({
    evidence,
    interaction: options.interaction,
    onPublished: options.onPublished,
    pendingPublications: options.pendingPublications,
    routeBridge: options.routeBridge,
    currentAuthority: options.currentAuthority,
  });
  if (publication !== "busy" && publication !== "deferred") return;
  queuePendingNativePublication(options, evidence, witness.rootEpoch);
}

function shouldDeferNativePublication(
  options: {
    readonly deferPublicationUntilCommit?: boolean;
    readonly routeBridge: NativeInteractionRouteBridge | null;
  },
  currentArtifacts: InputInteractionArtifactSnapshot | null | undefined,
  pendingArtifacts: InputInteractionArtifactSnapshot,
): boolean {
  if (options.deferPublicationUntilCommit !== true || options.routeBridge === null) return false;
  if (currentArtifacts === undefined || currentArtifacts === null) return true;
  try {
    return BigInt(currentArtifacts.sceneRevision) < BigInt(pendingArtifacts.sceneRevision);
  } catch {
    throw new Error("native interaction artifacts have a non-numeric scene revision");
  }
}

function queuePendingNativePublication(
  options: {
    readonly pendingPublications: NativeFacadePendingPublication[];
  },
  evidence: NativeInteractionEvidence,
  rootEpoch: string,
): void {
  discardSupersededNativePublications(options.pendingPublications, evidence.commit.transaction);
  if (options.pendingPublications.length >= MAX_PENDING_NATIVE_PUBLICATIONS) {
    throw new Error("native interaction publication queue is full");
  }
  options.pendingPublications.push(Object.freeze({ evidence, rootEpoch }));
}

function discardSupersededNativePublications(
  pendingPublications: NativeFacadePendingPublication[],
  transaction: string,
): void {
  const latest = BigInt(transaction);
  for (let index = pendingPublications.length - 1; index >= 0; index -= 1) {
    const pending = pendingPublications[index];
    if (pending === undefined) continue;
    if (BigInt(pending.evidence.commit.transaction) <= latest) {
      pendingPublications.splice(index, 1);
    }
  }
}

function discardPendingNativePublicationsForRoot(
  pendingPublications: NativeFacadePendingPublication[],
  rootEpoch: string,
): void {
  for (let index = pendingPublications.length - 1; index >= 0; index -= 1) {
    if (pendingPublications[index]?.rootEpoch === rootEpoch) pendingPublications.splice(index, 1);
  }
}

export function flushPendingNativePublications(
  options: NativeEvidencePublisherOptions,
  rootEpoch: string,
): void {
  if (options.pendingPublications.length === 0) return;
  let index = 0;
  while (index < options.pendingPublications.length) {
    const pending = options.pendingPublications[index];
    if (pending === undefined || pending.rootEpoch !== rootEpoch) {
      index += 1;
      continue;
    }
    const publication = publishNativeEvidence({ ...options, evidence: pending.evidence });
    if (publication === "busy" || publication === "deferred") {
      index += 1;
      continue;
    }
    options.pendingPublications.splice(index, 1);
  }
}

export function flushPendingNativePublicationsForEpoch(
  routeBridge: NativeInteractionRouteBridge | null,
  interaction: InputInteractionHost | undefined,
  pendingPublications: NativeFacadePendingPublication[],
  onPublished: (commit: NativeCommitEvidence) => void,
  rootEpoch: string,
  currentAuthority?: () => NativeFacadeCommitAuthority,
): void {
  flushPendingNativePublications(
    { interaction, onPublished, pendingPublications, routeBridge, currentAuthority },
    rootEpoch,
  );
}

export function flushNativeFacadePublications(
  routeBridge: NativeInteractionRouteBridge | null,
  interaction: InputInteractionHost | undefined,
  pendingPublications: NativeFacadePendingPublication[],
  rootEpoch: bigint,
  onPublished: (evidence: NativeCommitEvidence) => void,
  currentAuthority?: () => NativeFacadeCommitAuthority,
): void {
  if (rootEpoch <= 0n) return;
  flushPendingNativePublicationsForEpoch(
    routeBridge,
    interaction,
    pendingPublications,
    onPublished,
    rootEpoch.toString(10),
    currentAuthority,
  );
}

function publishNativeEvidence(
  options: NativeEvidencePublisherOptions & { readonly evidence: NativeInteractionEvidence },
): NativePublicationResult {
  const routeBridge = options.routeBridge;
  if (routeBridge === null) return "published";
  if (options.currentAuthority !== undefined) {
    const authority = options.currentAuthority();
    if (!isNativeEvidenceCurrent(options.evidence, authority)) return "stale";
  }
  const artifacts = options.interaction?.artifacts;
  if (artifacts !== undefined && artifacts !== null) {
    try {
      if (BigInt(artifacts.sceneRevision) < BigInt(options.evidence.commit.sceneRevision)) {
        return "deferred";
      }
    } catch {
      throw new Error("native interaction artifacts have a non-numeric scene revision");
    }
  }
  const published = routeBridge.publish(options.evidence);
  if (published.ok) {
    options.onPublished(options.evidence.commit);
    return "published";
  }
  if (isRendererPublicationBusy(published.error)) return "busy";
  if (isDiscardableNativePublication(published.error)) return "stale";
  throw new Error(published.error.remedy);
}

function isNativeEvidenceCurrent(
  evidence: NativeInteractionEvidence,
  authority: NativeFacadeCommitAuthority,
): boolean {
  const commit = evidence.commit;
  if (
    commit.rootEpoch !== authority.rootEpoch ||
    commit.viewport.columns !== authority.columns ||
    commit.viewport.rows !== authority.rows
  )
    return false;
  const artifacts = authority.artifacts;
  if (artifacts === undefined || artifacts === null) return true;
  if (artifacts.sessionGeneration !== commit.sessionGeneration) return false;
  try {
    return BigInt(artifacts.sceneRevision) <= BigInt(commit.sceneRevision);
  } catch {
    throw new Error("native interaction artifacts have a non-numeric scene revision");
  }
}

type NativePublicationResult = "busy" | "deferred" | "published" | "stale";

function isRendererPublicationBusy(error: {
  readonly operation: string;
  readonly received: readonly string[];
}): boolean {
  return (
    error.operation === "interaction.artifacts.replace" &&
    error.received.includes("renderer publication is in progress")
  );
}

function isDiscardableNativePublication(error: {
  readonly operation: string;
  readonly received: readonly string[];
  readonly remedy: string;
}): boolean {
  return (
    ((error.operation === "interaction.native.publish" ||
      error.operation === "interaction.native.route") &&
      error.remedy ===
        "discard stale native evidence or input and wait for the next committed sequence") ||
    (error.operation === "interaction.native.publish" &&
      error.received.includes("bridge is closed"))
  );
}
