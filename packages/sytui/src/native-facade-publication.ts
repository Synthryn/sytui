import {
  failNativeRenderLayout,
  observeNativeRootProjection,
  renderPublicationFinalization,
  stageNativeRenderLayout,
  type NativeRootProjectionReceipt,
  type NativeRenderLayoutDecision,
} from "./host/render-publication-private.ts";
import { withSelectionPaintEvidence } from "./selection-paint-evidence.ts";
import type { NativeSelectionPaintTicket } from "./selection-paint.ts";
import type {
  InputInteractionArtifactSnapshot,
  InputInteractionHost,
  NativeAppliedCommit,
  NativeCommitContext,
  NativeInteractionGeometry,
  NativeInteractionEvidence,
  NativeInteractionRouteBridge,
  NativeCommitEvidence,
} from "./host/index.ts";
import { normalizeNativeOverlayGeometry, type NativeOverlayPlan } from "./jsx/index.ts";
import { DEFAULT_UNICODE_PROFILE } from "./core/unicode-profile.ts";
import { nativeEvidence } from "./native-input-boundary.ts";
import {
  isNativeFacadeCommitCurrent,
  nativeFacadeCommitAuthorityForApplied,
  type NativeFacadeCommitAuthority,
  type NativeFacadeCurrentArtifacts,
} from "./native-facade-authority.ts";
import type {
  NativeFacadeCommitAcknowledgement,
  NativeFacadePendingCommit,
  NativeFacadePendingPublication,
} from "./native-facade-commit.ts";
import { omitUndefinedFor } from "./runtime/optional.ts";

interface NativeEvidencePublisherOptions {
  readonly interaction: InputInteractionHost | undefined;
  readonly onPublished: (commit: NativeCommitEvidence) => void;
  readonly pendingPublications: NativeFacadePendingPublication[];
  readonly routeBridge: NativeInteractionRouteBridge | null;
  readonly currentAuthority?: () => NativeFacadeCommitAuthority;
  /** Receives failures of a publication retried after render finalization. */
  readonly reportFailure?: ((error: unknown) => void) | undefined;
}

const MAX_PENDING_NATIVE_PUBLICATIONS = 256;

// Continuous rendering (streaming) finalizes a new render whenever a publication is tried,
// so retrying only at the next commit or idle starves it, and queued input waits for it
// until the stream ends. Retry as soon as the blocking render finishes.
const finalizationRetries = new WeakSet<NativeFacadePendingPublication[]>();

function retryAfterRenderFinalization(
  options: NativeEvidencePublisherOptions,
  rootEpoch: string,
): void {
  const host = options.interaction;
  if (host === undefined || finalizationRetries.has(options.pendingPublications)) return;
  const finalization = renderPublicationFinalization(host);
  if (finalization === null) return;
  finalizationRetries.add(options.pendingPublications);
  void finalization.then(() => {
    finalizationRetries.delete(options.pendingPublications);
    try {
      flushPendingNativePublications(options, rootEpoch);
    } catch (error: unknown) {
      // A retry has no synchronous caller; a transaction it advanced would not fail again.
      if (options.reportFailure !== undefined) options.reportFailure(error);
      else
        queueMicrotask(() => {
          throw error;
        });
    }
    return undefined;
  });
}

export function publishAcknowledgedNativeCommit(options: {
  readonly acknowledgement: NativeFacadeCommitAcknowledgement;
  readonly applied: NativeAppliedCommit;
  readonly currentArtifacts: NativeFacadeCurrentArtifacts;
  readonly currentAuthority?: () => NativeFacadeCommitAuthority;
  /** Defer publication while the host still owns the prepared render lease. */
  readonly deferPublicationUntilCommit?: boolean;
  readonly interaction: InputInteractionHost | undefined;
  readonly onNativeOverlayFollowup?: (pending: NativeFacadePendingCommit) => void;
  readonly onAcceptedAppliedCommit?: (commit: NativeAppliedCommit) => void;
  readonly onPublished: (commit: NativeCommitEvidence) => void;
  readonly pendingCommits: Map<string, NativeFacadePendingCommit>;
  readonly pendingPublications: NativeFacadePendingPublication[];
  readonly routeBridge: NativeInteractionRouteBridge | null;
  readonly reportFailure?: ((error: unknown) => void) | undefined;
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
  const authority = nativeFacadeCommitAuthorityForApplied(options, applied);
  const currentArtifacts = authority.artifacts;
  if (!isNativeFacadeCommitCurrent(pending, authority)) return;
  if (applied.transaction !== acknowledgement.transaction) {
    throw new Error("native applied commit witness does not match its acknowledgement");
  }
  const evidence = acknowledgedNativeEvidence(pending, pending.artifacts, applied);
  const witness = applied;
  const overlayFollowup =
    options.skipNativeOverlayFollowup === true ? null : pending.nativeOverlayFollowup?.(witness);
  if (overlayFollowup !== null && overlayFollowup !== undefined) {
    if (options.onNativeOverlayFollowup === undefined) {
      throw new Error("native overlay follow-up has no admission queue");
    }
    options.onNativeOverlayFollowup(overlayFollowup);
    return;
  }
  retainRootProjection(options.interaction, pending, applied, evidence, options.routeBridge);
  options.onAcceptedAppliedCommit?.(
    Object.freeze({
      ...applied,
      ...(evidence.commit.geometry === undefined ? {} : { geometry: evidence.commit.geometry }),
    }),
  );
  if (shouldDeferNativePublication(options, currentArtifacts, pending.artifacts)) {
    queuePendingNativePublication(options, evidence, witness.rootEpoch);
    return;
  }
  const publication = publishNativeEvidence(
    omitUndefinedFor({
      evidence,
      interaction: options.interaction,
      onPublished: options.onPublished,
      pendingPublications: options.pendingPublications,
      routeBridge: options.routeBridge,
      currentAuthority: options.currentAuthority,
    }),
  );
  if (publication !== "busy" && publication !== "deferred") return;
  queuePendingNativePublication(options, evidence, witness.rootEpoch);
  if (publication === "busy") retryAfterRenderFinalization(options, witness.rootEpoch);
}

function acknowledgedNativeEvidence(
  pending: NativeFacadePendingCommit,
  artifacts: InputInteractionArtifactSnapshot,
  applied: NativeAppliedCommit,
): NativeInteractionEvidence {
  const geometry = applied.geometry;
  if (geometry === undefined || geometry.witness === undefined) {
    throw new Error("native applied commit is missing its geometry witness");
  }
  const nativeFrame = applied.nativeFrame;
  if (
    nativeFrame !== undefined &&
    nativeFrame.unicodeProfile !== (pending.context.unicodeProfile ?? DEFAULT_UNICODE_PROFILE)
  ) {
    throw new Error("native applied frame Unicode profile does not match its admitted context");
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
  const normalizedGeometry =
    pending.nativeOverlayPlan === undefined
      ? geometry
      : normalizeNativeOverlayGeometry(geometry, pending.nativeOverlayPlan);
  return nativeEvidence(
    Object.freeze({
      acknowledged: true,
      transaction: applied.transaction,
      sessionGeneration: applied.sessionGeneration,
      sceneRevision: applied.sceneRevision,
      rootEpoch: applied.rootEpoch,
      viewport: Object.freeze({ columns: applied.columns, rows: applied.rows }),
      geometry: normalizedGeometry,
      ...(nativeFrame === undefined ? {} : { nativeFrame }),
    }),
    artifacts,
    normalizedGeometry,
    pending.context.targetBindings,
  );
}

export async function stageAcknowledgedNativeRender(
  interaction: InputInteractionHost | undefined,
  pending: NativeFacadePendingCommit | undefined,
  applied: NativeAppliedCommit,
): Promise<NativeRenderLayoutDecision | undefined> {
  if (interaction === undefined || pending?.artifacts === undefined) return undefined;
  try {
    return await stageNativeRenderLayout(
      interaction,
      pending.context,
      pending.artifacts,
      acknowledgedNativeEvidence(pending, pending.artifacts, applied),
    );
  } catch (cause: unknown) {
    failNativeRenderLayout(interaction, cause);
    throw cause;
  }
}

export function publishAcknowledgedNativeMotionCommit(options: {
  readonly acknowledgement: NativeFacadeCommitAcknowledgement;
  readonly applied: NativeAppliedCommit;
  readonly context: NativeCommitContext;
  readonly artifacts: InputInteractionArtifactSnapshot;
  readonly nativeOverlayPlan?: NativeOverlayPlan;
  readonly currentArtifacts: InputInteractionArtifactSnapshot | null | undefined;
  readonly currentAuthority?: () => NativeFacadeCommitAuthority;
  readonly semanticCommitPending: boolean;
  readonly deferPublicationUntilCommit: boolean;
  readonly interaction: InputInteractionHost | undefined;
  readonly onPublished: (commit: NativeCommitEvidence) => void;
  readonly pendingPublications: NativeFacadePendingPublication[];
  readonly routeBridge: NativeInteractionRouteBridge | null;
  readonly reportFailure?: ((error: unknown) => void) | undefined;
}): void {
  if (options.routeBridge === null || options.context.targetBindings === undefined) return;
  const { acknowledgement, applied, context } = options;
  const rawGeometry = validateNativeMotionWitness(options);
  // Motion outlives the semantic pending commit but retains its overlay identities.
  const geometry =
    options.nativeOverlayPlan === undefined
      ? rawGeometry
      : normalizeNativeOverlayGeometry(rawGeometry, options.nativeOverlayPlan);
  const nativeFrame = applied.nativeFrame;
  const commit: NativeCommitEvidence = Object.freeze({
    acknowledged: true,
    transaction: acknowledgement.transaction,
    sessionGeneration: applied.sessionGeneration,
    sceneRevision: applied.sceneRevision,
    rootEpoch: applied.rootEpoch,
    viewport: Object.freeze({ columns: applied.columns, rows: applied.rows }),
    geometry,
    ...(nativeFrame === undefined ? {} : { nativeFrame }),
  });
  const evidence = nativeEvidence(commit, options.artifacts, geometry, context.targetBindings);
  const authority = options.currentAuthority?.();
  const publicationState = motionPublicationState(options, authority);
  if (publicationState === "stale") return;
  if (publicationState === "deferred") {
    queuePendingNativePublication(
      { pendingPublications: options.pendingPublications },
      evidence,
      applied.rootEpoch,
    );
    return;
  }
  const publication = publishNativeEvidence(
    omitUndefinedFor({
      evidence,
      interaction: options.interaction,
      onPublished: options.onPublished,
      pendingPublications: options.pendingPublications,
      routeBridge: options.routeBridge,
      currentAuthority: options.currentAuthority,
    }),
  );
  if (publication === "busy" || publication === "deferred") {
    queuePendingNativePublication(
      { pendingPublications: options.pendingPublications },
      evidence,
      applied.rootEpoch,
    );
  }
  if (publication === "busy") retryAfterRenderFinalization(options, applied.rootEpoch);
}

function validateNativeMotionWitness(options: {
  readonly acknowledgement: NativeFacadeCommitAcknowledgement;
  readonly applied: NativeAppliedCommit;
  readonly context: NativeCommitContext;
  readonly artifacts: InputInteractionArtifactSnapshot;
}): NativeInteractionGeometry {
  if (!options.acknowledgement.accepted) {
    throw new Error("native session rejected an admitted motion commit");
  }
  const { acknowledgement, applied, context, artifacts } = options;
  if (
    applied.transaction !== acknowledgement.transaction ||
    applied.sessionGeneration !== context.sessionGeneration ||
    applied.sceneRevision !== context.sceneRevision ||
    applied.rootEpoch !== context.rootEpoch ||
    applied.columns !== context.columns ||
    applied.rows !== context.rows ||
    (context.frame !== undefined && context.frame !== applied.frame)
  ) {
    throw new Error("native motion applied witness does not match its semantic context");
  }
  const geometry = applied.geometry;
  if (geometry === undefined || geometry.witness === undefined) {
    throw new Error("native motion applied commit is missing its geometry witness");
  }
  if (
    applied.nativeFrame !== undefined &&
    applied.nativeFrame.unicodeProfile !== (context.unicodeProfile ?? DEFAULT_UNICODE_PROFILE)
  ) {
    throw new Error("native motion applied frame Unicode profile does not match its context");
  }
  if (
    artifacts.sessionGeneration !== context.sessionGeneration ||
    artifacts.sceneRevision !== context.sceneRevision
  ) {
    throw new Error("native motion artifacts do not match its applied scene");
  }
  return geometry;
}

function motionPublicationState(
  options: Parameters<typeof publishAcknowledgedNativeMotionCommit>[0],
  authority: NativeFacadeCommitAuthority | undefined,
): "stale" | "deferred" | "publish" {
  const { applied } = options;
  if (
    authority !== undefined &&
    (authority.rootEpoch !== applied.rootEpoch ||
      authority.columns !== applied.columns ||
      authority.rows !== applied.rows ||
      (authority.artifacts !== undefined &&
        authority.artifacts !== null &&
        authority.artifacts.sessionGeneration !== applied.sessionGeneration))
  ) {
    return "stale";
  }
  const currentArtifacts = authority?.artifacts ?? options.currentArtifacts;
  const currentSceneRevision =
    currentArtifacts === undefined || currentArtifacts === null
      ? null
      : BigInt(currentArtifacts.sceneRevision);
  const appliedSceneRevision = BigInt(applied.sceneRevision);
  if (currentSceneRevision !== null && currentSceneRevision > appliedSceneRevision) return "stale";
  if (
    options.semanticCommitPending ||
    currentSceneRevision === null ||
    currentSceneRevision < appliedSceneRevision ||
    shouldDeferNativePublication(
      {
        deferPublicationUntilCommit: options.deferPublicationUntilCommit,
        routeBridge: options.routeBridge,
      },
      currentArtifacts,
      options.artifacts,
    )
  ) {
    return "deferred";
  }
  return "publish";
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
  } catch (cause: unknown) {
    throw new Error("native interaction artifacts have a non-numeric scene revision", {
      cause,
    });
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
    const publication = publishNativeEvidence(
      omitUndefinedFor({ ...options, evidence: pending.evidence }),
    );
    if (publication === "busy" || publication === "deferred") {
      if (publication === "busy") retryAfterRenderFinalization(options, rootEpoch);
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
  reportFailure?: (error: unknown) => void,
): void {
  flushPendingNativePublications(
    {
      interaction,
      onPublished,
      pendingPublications,
      routeBridge,
      ...(currentAuthority === undefined ? {} : { currentAuthority }),
      ...(reportFailure === undefined ? {} : { reportFailure }),
    },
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
  reportFailure?: (error: unknown) => void,
): void {
  if (rootEpoch <= 0n) return;
  flushPendingNativePublicationsForEpoch(
    routeBridge,
    interaction,
    pendingPublications,
    onPublished,
    rootEpoch.toString(10),
    currentAuthority,
    reportFailure,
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
    } catch (cause: unknown) {
      throw new Error("native interaction artifacts have a non-numeric scene revision", {
        cause,
      });
    }
  }
  const origin = ROOT_ORIGINS.get(options.evidence);
  const before = origin?.prepare();
  const observation =
    before === undefined ? undefined : observeNativeRootProjection(routeBridge, options.evidence);
  let published: ReturnType<NativeInteractionRouteBridge["publish"]>;
  let projected: NativeRootProjectionReceipt | undefined;
  try {
    published = routeBridge.publish(options.evidence);
    if (published.ok) projected = observation?.finish();
  } finally {
    observation?.cancel();
  }
  if (published.ok) {
    ROOT_ORIGINS.delete(options.evidence);
    const receipt =
      before === undefined || projected === undefined
        ? undefined
        : origin?.complete(before, projected);
    if (receipt !== undefined) ROOT_DELIVERIES.set(options.evidence.commit, receipt);
    try {
      options.onPublished(options.evidence.commit);
    } finally {
      ROOT_DELIVERIES.delete(options.evidence.commit);
    }
    return "published";
  }
  if (isRendererPublicationBusy(published.error)) return "busy";
  if (isDiscardableNativePublication(published.error)) return "stale";
  throw new Error(published.error.remedy, { cause: published.error });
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
  } catch (cause: unknown) {
    throw new Error("native interaction artifacts have a non-numeric scene revision", {
      cause,
    });
  }
}

type NativePublicationResult = "busy" | "deferred" | "published" | "stale";

function isRendererPublicationBusy(error: {
  readonly operation: string;
  readonly received: readonly string[];
}): boolean {
  return (
    (error.operation === "interaction.publication" &&
      error.received.length === 1 &&
      error.received[0] === "render publication is finalizing") ||
    (error.operation === "interaction.artifacts.replace" &&
      error.received.includes("renderer publication is in progress")) ||
    ((error.operation === "interaction.artifacts.prepare" ||
      error.operation === "interaction.artifacts.commit") &&
      error.received.includes(
        "direct artifact publication is blocked while a renderer owns the lease",
      ))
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

export function publishSelectionPaintEvidence(
  ticket: NativeSelectionPaintTicket,
  commit: NativeCommitEvidence,
  published: (commit: NativeCommitEvidence) => void,
): void {
  ticket.assertCurrent();
  withSelectionPaintEvidence(commit, ticket, () => published(commit));
}

function retainRootProjection(
  interaction: InputInteractionHost | undefined,
  pending: NativeFacadePendingCommit,
  applied: NativeAppliedCommit,
  evidence: NativeInteractionEvidence,
  bridge: NativeInteractionRouteBridge,
): void {
  const origin =
    interaction === undefined
      ? undefined
      : ROOT_PUBLISHERS.get(interaction)?.capture(pending, applied, evidence, bridge);
  if (origin !== undefined) ROOT_ORIGINS.set(evidence, origin);
}

export interface ProjectionOrigin {
  prepare(): object | undefined;
  complete(
    before: object,
    receipt: NativeRootProjectionReceipt,
  ): ((success: boolean) => void) | undefined;
}
export interface RootPublisher {
  capture(
    pending: NativeFacadePendingCommit,
    applied: NativeAppliedCommit,
    evidence: NativeInteractionEvidence,
    bridge: NativeInteractionRouteBridge,
  ): ProjectionOrigin | undefined;
  reset(): void;
}
const ROOT_PUBLISHERS = new WeakMap<InputInteractionHost, RootPublisher>();
const ROOT_ORIGINS = new WeakMap<NativeInteractionEvidence, ProjectionOrigin>();
const ROOT_DELIVERIES = new WeakMap<NativeCommitEvidence, (success: boolean) => void>();

export function takeRootProjectionDelivery(
  interaction: InputInteractionHost | undefined,
  commit: NativeCommitEvidence | null,
): ((success: boolean) => void) | undefined {
  if (commit === null) {
    if (interaction !== undefined) ROOT_PUBLISHERS.get(interaction)?.reset();
    return undefined;
  }
  const delivery = ROOT_DELIVERIES.get(commit);
  ROOT_DELIVERIES.delete(commit);
  return delivery;
}

export function registerRootProjectionPublisher(
  interaction: InputInteractionHost,
  publisher: RootPublisher,
): void {
  ROOT_PUBLISHERS.set(interaction, publisher);
}
