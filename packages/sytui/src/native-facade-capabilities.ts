import {
  takeRootProjectionDelivery,
  registerRootProjectionPublisher,
  type RootPublisher,
  type ProjectionOrigin,
} from "./native-facade-publication.ts";
import { isDeepStrictEqual } from "node:util";
import {
  contextMatchesRoot,
  samePublicationRoot,
  type RootPublicationContext,
} from "./native-facade-root-apply.ts";
import type { NativeRootCommit } from "./native-root.ts";
import type { NativeFacadePendingCommit } from "./native-facade-commit.ts";
import {
  consumeNativeRootProjectionReceipt,
  type NativeRootProjectionReceipt,
} from "@sytui/host-node/_private/render-publication";
import { takeSelectionPaintEvidence } from "./selection-paint.ts";
import type {
  NativeAppliedCommit,
  NativeCommitContext,
  NativeInteractionEvidence,
  NativeInteractionRouteBridge,
  NativeCommitEvidence,
  NativeOutputProfile,
  NativeSessionHandle,
} from "@sytui/host-node";
import type { StyleEnvironment } from "@sytui/core";
import {
  nativeFacadeCommitAuthority,
  type NativeFacadeCommitAuthority,
} from "./native-facade-authority.ts";
import {
  establishNativeSessionLease,
  hasNativeSessionLease,
  markNativeSessionHostClosed,
  registerNativeSessionLease,
  releaseNativeSessionLease,
} from "./native-session-lease.ts";
import type { NativeFacadeRuntime } from "./native-facade-construction.ts";

/** Wires native session, output, source, and render capability state. */
export class NativeFacadeCapabilities<State> {
  readonly #runtime: NativeFacadeRuntime<State>;
  readonly #owner: object;

  constructor(runtime: NativeFacadeRuntime<State>, owner: object) {
    this.#runtime = runtime;
    this.#owner = owner;
  }

  setStyleEnvironment(styleEnvironment: StyleEnvironment): void {
    const current = this.#runtime.styleEnvironment;
    for (const key of Object.keys(current)) Reflect.deleteProperty(current, key);
    Object.assign(current, styleEnvironment);
  }

  setOutputProfile(profile: NativeOutputProfile): void {
    this.#runtime.outputContext = { ...this.#runtime.outputContext, profile };
  }

  prepare(): void {
    const runtime = this.#runtime;
    if (runtime.nativeOutputOwnership !== "native" || runtime.session !== null) return;
    const session = runtime.sessionFactory();
    this.establishSessionLease(session);
  }

  establishSessionLease(session: NativeSessionHandle): void {
    const runtime = this.#runtime;
    establishNativeSessionLease(
      session,
      (release, leasedSession) => this.setSessionLease(release, leasedSession),
      runtime.onSessionLease,
      runtime.onSessionLeaseFailure,
    );
  }

  setSessionLease(release: () => void, session: NativeSessionHandle): void {
    const runtime = this.#runtime;
    registerNativeSessionLease(
      this.#owner,
      release,
      runtime.nativeOutputOwnership === "native",
      runtime.sessionOwnership === "app" ? session : null,
    );
    runtime.session = session;
  }

  hasSessionLease(): boolean {
    return hasNativeSessionLease(this.#owner);
  }

  releaseSessionLease(): void {
    releaseNativeSessionLease(this.#owner);
  }

  hostClosed(): void {
    markNativeSessionHostClosed(this.#owner);
  }

  waitForFailure(): Promise<never> {
    return this.#runtime.failureSignal;
  }

  nativeCommitAuthority(): NativeFacadeCommitAuthority {
    const runtime = this.#runtime;
    return nativeFacadeCommitAuthority({
      artifacts: runtime.interaction?.artifacts,
      committedRootCommit: runtime.committedRootCommit,
      preparedRootCommit: runtime.preparedRootCommit,
      rootCommitSource: runtime.rootCommitSource,
      viewport: runtime.viewport,
    });
  }

  setLastNativeCommit(commit: NativeCommitEvidence | null): void {
    const runtime = this.#runtime;
    const paint = takeSelectionPaintEvidence(commit);
    const projected = takeRootProjectionDelivery(runtime.interaction, commit);
    let delivered = false;
    try {
      runtime.lastNativeCommit = commit;
      runtime.nativeInputCallbacks.notifyNativeCommitPublished(commit);
      if (commit === null) runtime.onAcceptedAppliedCommit?.(null);
      const frame = commit?.nativeFrame ?? null;
      if (frame !== runtime.publishedSelectionFrame) {
        runtime.publishedSelectionFrame = frame;
        runtime.selectionFrame?.(frame, paint);
      }
      delivered = true;
    } finally {
      projected?.(delivered);
    }
  }
}

/**
 * Native transaction ids are unique per commit, so the witness identity header proves two
 * witnesses describe the same applied frame without deep-comparing the whole cell table.
 */
function sameAppliedWitness(
  left: NativeAppliedCommit | null | undefined,
  right: NativeAppliedCommit | null | undefined,
): boolean {
  if (left === right) return true;
  if (left === null || left === undefined || right === null || right === undefined) return false;
  return (
    left.transaction === right.transaction &&
    left.sessionGeneration === right.sessionGeneration &&
    left.sceneRevision === right.sceneRevision &&
    left.rootEpoch === right.rootEpoch &&
    left.frame === right.frame &&
    left.columns === right.columns &&
    left.rows === right.rows &&
    left.nativeFrame?.frameHash === right.nativeFrame?.frameHash
  );
}

interface PaintBaseline<State> {
  readonly root: NativeRootCommit;
  readonly session: NonNullable<NativeFacadeRuntime<State>["session"]>;
  readonly artifacts: NonNullable<NativeFacadeRuntime<State>["interaction"]>["artifacts"];
  readonly source: State;
  readonly route: string;
  readonly routeGeneration: string;
  readonly routeEpoch: string;
  readonly modeEpoch: string;
  readonly viewportEpoch: bigint;
  readonly focus: bigint | null;
  readonly terminalFocused: boolean;
  readonly outputContext: NativeFacadeRuntime<State>["outputContext"];
  readonly style: NativeFacadeRuntime<State>["styleEnvironment"];
  readonly projectionCurrent?: () => boolean;
}
export interface PaintOwner<State> extends PaintBaseline<State> {
  readonly accepted: RootPublicationContext;
}
interface OrdinaryProjection<State> {
  readonly applied: NativeAppliedCommit;
  baseline: PaintBaseline<State>;
  readonly context: NativeCommitContext;
  readonly evidence: NativeInteractionEvidence;
  readonly bridge: NativeInteractionRouteBridge;
  projected: PaintBaseline<State>["artifacts"];
  receipt: NativeRootProjectionReceipt | null;
  notified: boolean;
}

/** Joins semantic acceptance to its one genuine ordinary native projection. */
export class SelectionPaintCustody<State> implements RootPublisher {
  readonly #runtime: NativeFacadeRuntime<State>;
  readonly #accepted: () => RootPublicationContext | null;
  readonly #leased: () => boolean;
  #staged: PaintOwner<State> | null = null;
  #projection: OrdinaryProjection<State> | null = null;
  #owner: PaintOwner<State> | null = null;
  #closed = false;

  constructor(
    runtime: NativeFacadeRuntime<State>,
    accepted: () => RootPublicationContext | null,
    leased: () => boolean,
  ) {
    this.#runtime = runtime;
    this.#accepted = accepted;
    this.#leased = leased;
    if (runtime.interaction !== undefined)
      registerRootProjectionPublisher(runtime.interaction, this);
    void runtime.failureSignal.catch(() => this.reset());
  }
  get owner(): PaintOwner<State> | null {
    return this.#owner;
  }

  private snapshot(root: NativeRootCommit): PaintBaseline<State> | null {
    const runtime = this.#runtime,
      host = runtime.selectionPaintHost;
    if (host === undefined || runtime.session === null || runtime.interaction === undefined)
      return null;
    const snapshot = host.host.snapshot,
      focus = runtime.interaction.snapshot;
    return {
      root,
      session: runtime.session,
      artifacts: runtime.interaction.artifacts,
      source: runtime.source.getSnapshot(),
      route: snapshot.capabilities.route,
      routeGeneration: snapshot.capabilities.routeGeneration,
      routeEpoch: snapshot.capabilities.epoch,
      modeEpoch: snapshot.session.mode.epoch,
      viewportEpoch: runtime.viewportEpoch,
      focus: focus.focusedNodeId,
      terminalFocused: focus.terminalFocused,
      outputContext: runtime.outputContext,
      style: structuredClone(runtime.styleEnvironment),
    };
  }
  private unchanged(baseline: PaintBaseline<State>, projectedFocus = baseline.focus): boolean {
    const runtime = this.#runtime,
      host = runtime.selectionPaintHost;
    if (
      this.#closed ||
      host === undefined ||
      runtime.interaction === undefined ||
      runtime.disposeRequested ||
      runtime.disposed ||
      runtime.disposing ||
      runtime.failure !== null ||
      runtime.session !== baseline.session ||
      !this.#leased() ||
      runtime.source.getSnapshot() !== baseline.source ||
      runtime.outputContext !== baseline.outputContext ||
      runtime.viewportEpoch !== baseline.viewportEpoch ||
      baseline.root.viewport === null ||
      runtime.viewport.columns !== baseline.root.viewport.columns ||
      runtime.viewport.rows !== baseline.root.viewport.rows ||
      !isDeepStrictEqual(runtime.styleEnvironment, baseline.style)
    )
      return false;
    const snapshot = host.host.snapshot,
      focus = runtime.interaction.snapshot;
    return (
      snapshot.state === "active" &&
      snapshot.capabilities.route === baseline.route &&
      snapshot.capabilities.routeGeneration === baseline.routeGeneration &&
      snapshot.capabilities.epoch === baseline.routeEpoch &&
      snapshot.session.mode.epoch === baseline.modeEpoch &&
      snapshot.session.routeGeneration === baseline.routeGeneration &&
      focus.focusedNodeId === projectedFocus &&
      focus.terminalFocused === baseline.terminalFocused
    );
  }
  capture(
    pending: NativeFacadePendingCommit,
    applied: NativeAppliedCommit,
    evidence: NativeInteractionEvidence,
    bridge: NativeInteractionRouteBridge,
  ): ProjectionOrigin | undefined {
    const runtime = this.#runtime;
    const root = runtime.preparedRootCommit ?? runtime.committedRootCommit;
    if (
      root === null ||
      pending.selectionPaint !== undefined ||
      runtime.nativeRecovery.has(applied.transaction) ||
      pending.context.recoveryOfTransaction !== undefined ||
      root.artifacts !== pending.artifacts ||
      !contextMatchesRoot(pending.context, root) ||
      runtime.nativeRouteBridge !== bridge ||
      !sameAppliedWitness(runtime.session?.lastAppliedCommit?.(), applied)
    )
      return undefined;
    // A foreign/duplicate receipt cannot displace a still useful unmatched projection.
    if (
      this.#projection !== null &&
      this.validProjection(
        this.#projection,
        this.#projection.projected ?? this.#projection.baseline.artifacts,
      )
    )
      return undefined;
    const baseline = this.snapshot(root);
    if (baseline === null || !this.unchanged(baseline)) return undefined;
    const projection: OrdinaryProjection<State> = {
      applied,
      baseline,
      context: pending.context,
      evidence,
      bridge,
      projected: null,
      receipt: null,
      notified: false,
    };
    this.#projection = projection;
    return {
      prepare: () =>
        this.validProjection(projection, projection.baseline.artifacts)
          ? projection.baseline
          : undefined,
      complete: (before, receipt) => {
        if (
          !consumeNativeRootProjectionReceipt(bridge, evidence, receipt) ||
          before !== projection.baseline ||
          receipt.before !== projection.baseline.artifacts ||
          !receipt.current() ||
          !this.validProjection(projection, receipt.installed, receipt.focusedNodeId)
        )
          return undefined;
        projection.projected = receipt.installed;
        projection.receipt = receipt;
        return (success) => {
          if (!success) {
            if (this.#projection === projection) this.reset();
            return;
          }
          projection.notified = true;
          this.join();
        };
      },
    };
  }
  private validProjection(
    projection: OrdinaryProjection<State>,
    artifacts?: PaintBaseline<State>["artifacts"],
    projectedFocus = projection.receipt === null
      ? projection.baseline.focus
      : projection.receipt.focusedNodeId,
  ): boolean {
    const runtime = this.#runtime,
      root = projection.baseline.root;
    return (
      this.#projection === projection &&
      this.unchanged(projection.baseline, projectedFocus) &&
      (projection.receipt === null || projection.receipt.current()) &&
      runtime.nativeRouteBridge === projection.bridge &&
      sameAppliedWitness(runtime.session?.lastAppliedCommit?.(), projection.applied) &&
      (artifacts === undefined || runtime.interaction?.artifacts === artifacts) &&
      [runtime.preparedRootCommit, runtime.committedRootCommit].some(
        (candidate) =>
          candidate !== null &&
          samePublicationRoot(candidate, root) &&
          candidate.nativeRoot === root.nativeRoot,
      )
    );
  }
  private matches(
    accepted: RootPublicationContext,
    projection: OrdinaryProjection<State>,
  ): boolean {
    const fact = accepted.fact,
      commit = projection.evidence.commit;
    return (
      samePublicationRoot(accepted.root, projection.baseline.root) &&
      accepted.root.nativeRoot === projection.baseline.root.nativeRoot &&
      accepted.attempt.sourceArtifacts === projection.baseline.root.artifacts &&
      fact.context === projection.context &&
      fact.nativeMutationTransactionId === commit.transaction &&
      fact.applied.transaction === commit.transaction &&
      fact.applied.geometry === commit.geometry &&
      fact.applied.nativeFrame === commit.nativeFrame &&
      contextMatchesRoot(fact.context, accepted.root) &&
      fact.applied.sessionGeneration === commit.sessionGeneration &&
      fact.applied.sceneRevision === commit.sceneRevision &&
      fact.applied.rootEpoch === commit.rootEpoch &&
      fact.applied.frame === fact.context.frame &&
      fact.applied.columns === commit.viewport.columns &&
      fact.applied.rows === commit.viewport.rows
    );
  }
  stage(): boolean {
    const accepted = this.#accepted();
    if (accepted === null) {
      this.reset();
      return true;
    }
    if (this.#staged?.accepted === accepted || this.#owner?.accepted === accepted) return false;
    this.#owner = null;
    const projection = this.#projection;
    let baseline = this.snapshot(accepted.root);
    if (projection !== null && this.matches(accepted, projection)) {
      if (
        projection.receipt === null &&
        baseline !== null &&
        this.unchanged(projection.baseline, baseline.focus)
      ) {
        // Only genuine semantic acceptance can bind A after the earlier applied ACK.
        projection.baseline = {
          ...projection.baseline,
          artifacts: baseline.artifacts,
          focus: baseline.focus,
        };
      }
      baseline = projection.baseline;
    }
    this.#staged = baseline === null ? null : { ...baseline, accepted };
    this.join();
    return true;
  }
  private join(): void {
    const staged = this.#staged,
      projection = this.#projection;
    if (
      staged === null ||
      projection === null ||
      !projection.notified ||
      this.#runtime.lastNativeCommit !== projection.evidence.commit ||
      this.#accepted() !== staged.accepted ||
      !this.matches(staged.accepted, projection) ||
      !this.validProjection(projection, projection.projected) ||
      staged.source !== projection.baseline.source ||
      staged.session !== projection.baseline.session ||
      staged.artifacts !== projection.baseline.artifacts ||
      !this.unchanged(
        staged,
        projection.receipt === null ? staged.focus : projection.receipt.focusedNodeId,
      )
    )
      return;
    const receipt = projection.receipt;
    if (receipt === null) return;
    const owner = {
      ...staged,
      artifacts: receipt.installed,
      focus: receipt.focusedNodeId,
      projectionCurrent: receipt.current,
    };
    this.#projection = null;
    this.#staged = null;
    this.#owner = owner;
  }
  current(owner: PaintOwner<State>): boolean {
    const runtime = this.#runtime,
      root = runtime.committedRootCommit;
    return (
      this.#owner === owner &&
      this.#accepted() === owner.accepted &&
      this.unchanged(owner) &&
      owner.projectionCurrent?.() === true &&
      runtime.started &&
      runtime.nativeOutputOwnership === "host" &&
      owner.session.headless === true &&
      runtime.preparedRootCommit === null &&
      runtime.pendingRootCommit === null &&
      runtime.interaction?.artifacts === owner.artifacts &&
      root !== null &&
      samePublicationRoot(root, owner.accepted.root) &&
      root.nativeRoot === owner.accepted.root.nativeRoot &&
      runtime.committedViewportEpoch === owner.viewportEpoch
    );
  }
  reset(): void {
    this.#owner = null;
    this.#staged = null;
    this.#projection = null;
  }
  retire(): void {
    this.#closed = true;
    this.reset();
  }
}
