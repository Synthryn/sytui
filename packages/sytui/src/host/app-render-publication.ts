import {
  markTerminalPresentationAttempt,
  beginNativeRenderLayout,
  retireTerminalPresentationLease,
  type TerminalPresentation,
} from "./render-publication-private.ts";
import { applicationFrameRemedy } from "./application-frame.ts";
import type { InteractionError } from "../core/interaction-shared.ts";
import type { TerminalAppErrorCode } from "./app-error.ts";
import {
  describeCause,
  isTerminalAppNativeOnlyRenderOutput,
  isTerminalAppRenderOutput,
} from "./app-support.ts";
import {
  createNativeFrameTransaction,
  createNativeOutputTransaction,
} from "./native-frame-transaction.ts";
import {
  rejectInteractionOnAbort,
  getInteractionHandlerCause,
  runInteractionOperation,
  runSynchronousInteractionCallback,
  trackInteractionWork,
  retainInteractionWorkFailure,
} from "./interaction-handlers.ts";
import { isNativeOutputAbortCancellation } from "./native-output.ts";
import { getRenderPublicationControl } from "./render-publication-control.ts";
import { adoptRenderProjection, sameProjectedParts } from "./native-interaction-projection.ts";
import {
  type RenderPublicationAttempt,
  type InputInteractionArtifactPreparation,
  type InputInteractionHost,
  type InputInteractionArtifactSnapshot,
  type InputInteractionHostSnapshot,
  type InputInteractionReceipt,
  type InputInteractionPublicationLease,
} from "./interaction-host.ts";
import type { NodeHostWriteReceipt, NodeTerminalHost } from "./host-node.ts";
import type { ResourceProfile, TerminalTransaction, CellFrame } from "../spec/index.ts";

export type TerminalAppRenderReason = "initial" | "input" | "refresh";

export interface TerminalAppRenderContext {
  readonly events: readonly InputInteractionReceipt[];
  readonly interaction: InputInteractionHostSnapshot;
  readonly previousFrame: CellFrame | null;
  readonly reason: TerminalAppRenderReason;
  /** Width and height owned by the renderer for this screen mode. */
  readonly width?: number;
  readonly height?: number;
  /** Complete terminal dimensions, distinct from the render region. */
  readonly terminalWidth?: number;
  readonly terminalHeight?: number;
  /** Aborts when the app begins teardown; renderers may use it for cooperative cancellation. */
  readonly signal?: AbortSignal;
}

interface TerminalAppRenderOutputLifecycle {
  readonly artifacts?: InputInteractionArtifactSnapshot;
  /** Permit a frame-only update only when the published artifact identity is unchanged. */
  readonly reuseArtifacts?: true;
  /** Stage a render after artifact preparation and before its host write. */
  readonly onPrepare?: () => void;
  /** Discard a staged render when its host write or publication fails. */
  readonly onAbort?: () => void;
  /** Runs only after the frame write and interaction publication both succeed. */
  readonly onCommit?: () => void;
}

export interface TerminalAppRenderOutput extends TerminalAppRenderOutputLifecycle {
  readonly frame: CellFrame;
  readonly nativeOnly?: false;
}

export interface TerminalAppNativeOnlyRenderOutput extends TerminalAppRenderOutputLifecycle {
  readonly frame?: never;
  /** Numeric frame identity used to correlate native output with this render. */
  readonly nativeFrameId: string;
  readonly nativeOnly: true;
}

export type TerminalAppRenderResult =
  | CellFrame
  | TerminalAppRenderOutput
  | TerminalAppNativeOnlyRenderOutput;

const SCHEDULED_RENDER_WAITS = new WeakMap<object, () => Promise<void>>();

export function waitForScheduledTerminalAppRender(app: object): Promise<void> {
  const wait = SCHEDULED_RENDER_WAITS.get(app);
  if (wait === undefined) throw new Error("unrecognized terminal app render owner");
  return wait();
}

export function registerTerminalAppRenderWait(app: object, wait: () => Promise<void>): void {
  if (SCHEDULED_RENDER_WAITS.has(app))
    throw new Error("terminal app render wait already registered");
  SCHEDULED_RENDER_WAITS.set(app, wait);
}

/**
 * How many times one publication renders again because a pointer press had to be cancelled
 * under it. Presses can keep arriving while a slow frame is prepared, so the bound is generous;
 * past it the render fails instead of spinning.
 */
const POINTER_CANCEL_REPLACEMENTS = 16;
interface TerminalRenderCandidate {
  readonly renderOutput: TerminalAppRenderOutput | TerminalAppNativeOnlyRenderOutput | null;
  readonly context: TerminalAppRenderContext;
  retired: boolean;
  deliveryStarted: boolean;
  fullyAccepted: boolean;
}

function retireRenderCandidate(
  candidate: TerminalRenderCandidate,
  options: TerminalRenderExecutionOptions,
): void {
  if (candidate.retired || candidate.fullyAccepted) return;
  candidate.retired = true;
  try {
    runSynchronousInteractionCallback(options.callbackOwner, () =>
      candidate.renderOutput?.onAbort?.(),
    );
  } catch (cause: unknown) {
    options.recordCleanupFailure(cause);
    throw cause;
  }
}

export function combineRenderFailures(primary: unknown, cleanup: readonly unknown[]): unknown {
  if (cleanup.every((cause) => cause === primary)) return primary;
  const pending = [primary, ...cleanup],
    failures: unknown[] = [];
  const seen = new Set<unknown>();
  while (pending.length > 0) {
    const cause = pending.shift();
    if (seen.has(cause)) continue;
    seen.add(cause);
    const errors: readonly unknown[] = cause instanceof AggregateError ? cause.errors : [];
    if (errors.length > 0) pending.push(...errors);
    else failures.push(cause);
  }
  if (failures.length === 0) return primary;
  return failures.length === 1
    ? failures[0]
    : new AggregateError(failures, "terminal render cleanup failed", { cause: primary });
}

/**
 * Whether publication moved focus after the frame was painted: a focusOnPublish request,
 * a default target appearing, or the focused node leaving. The frame then shows stale focus.
 */
function publicationMovedFocus(
  painted: InputInteractionArtifactPreparation,
  interaction: InputInteractionHost,
): boolean {
  const committed = interaction.artifacts?.accessibility.focusedNodeId ?? null;
  return painted.artifacts.accessibility.focusedNodeId !== committed;
}

export function renderOperation(reason: TerminalAppRenderReason): "requestRender" | "start" {
  return reason === "initial" ? "start" : "requestRender";
}

export interface TerminalRenderExecutionOptions {
  readonly presentation?: TerminalPresentation;
  readonly callbackOwner: object;
  readonly assertLifecycle: () => void;
  readonly cancellation: () => Error;
  readonly onReplaceCandidate: () => void;
  readonly onCommitArtifacts: (preparation: InputInteractionArtifactPreparation) => void;
  /** Publication moved focus after this frame was painted, so it shows stale focus. */
  readonly onFocusMoved?: () => void;
  readonly context: () => TerminalAppRenderContext;
  readonly createError: (
    code: TerminalAppErrorCode,
    expected: string,
    received: string,
    remedy: string,
  ) => Error;
  readonly interaction: InputInteractionHost;
  readonly lifecycleGeneration: number;
  readonly nextTransactionId: () => string;
  readonly onAcceptFrame: (frame: CellFrame | null, nativeFrameId: string | null) => void;
  /** Called once a frame's bytes are written, before any lifecycle check can discard acceptance. */
  readonly onFrameWritten: () => void;
  readonly reason: TerminalAppRenderReason;
  readonly render: (
    context: TerminalAppRenderContext,
  ) => TerminalAppRenderResult | Promise<TerminalAppRenderResult>;
  readonly renderCancellation: (
    cause: unknown,
    reason: TerminalAppRenderReason,
    lifecycleGeneration: number,
  ) => Error | null;
  readonly recordCleanupFailure: (cause: unknown) => void;
  readonly resourceProfile: ResourceProfile;
  readonly signal: AbortSignal;
  readonly sessionGeneration: string | null;
  readonly writeNativeOnly: (transaction: TerminalTransaction) => Promise<NodeHostWriteReceipt>;
  readonly writeFrame: (transaction: TerminalTransaction) => Promise<NodeHostWriteReceipt>;
  readonly host: {
    readonly nativeOutputAuthorityAttached: boolean;
    readonly snapshot: {
      readonly acceptedRoute: Pick<
        NonNullable<NodeTerminalHost["snapshot"]["acceptedRoute"]>,
        "route"
      > | null;
      readonly capabilities: Pick<NodeTerminalHost["snapshot"]["capabilities"], "capabilities">;
      readonly session: { readonly mode: { readonly epoch: string } };
    };
  };
}

interface LeasedTerminalRenderExecutionOptions extends TerminalRenderExecutionOptions {
  readonly rendererSettlements: Promise<unknown>[];
  readonly lease: InputInteractionPublicationLease;
}

export async function executeTerminalRender(
  options: TerminalRenderExecutionOptions,
): Promise<NodeHostWriteReceipt | null> {
  const lease = options.interaction.acquirePublicationLease();
  if (!lease.ok) throw artifactFailure(options, lease.error);
  let output: NodeHostWriteReceipt | null = null;
  let primary: unknown;
  let failed = false;
  const rendererSettlements: Promise<unknown>[] = [];
  try {
    output = await executeLeasedTerminalRender({
      ...options,
      lease: lease.value,
      rendererSettlements,
    });
  } catch (cause: unknown) {
    primary = cause;
    failed = true;
  }
  const cleanup = releaseTerminalRenderLease(options, lease.value, rendererSettlements);
  trackInteractionWork(options.callbackOwner, cleanup);
  if (failed && options.signal.aborted) {
    void cleanup.catch((cause: unknown) =>
      retainInteractionWorkFailure(options.callbackOwner, cause),
    );
    throw primary;
  }
  try {
    await cleanup;
  } catch (cause: unknown) {
    throw combineRenderFailures(failed ? primary : cause, [cause]);
  }
  if (failed) throw primary;
  return output;
}

async function releaseTerminalRenderLease(
  options: TerminalRenderExecutionOptions,
  lease: InputInteractionPublicationLease,
  rendererSettlements: readonly Promise<unknown>[],
): Promise<void> {
  await Promise.allSettled(rendererSettlements);
  const control = getRenderPublicationControl(options.interaction);
  const failures: unknown[] = [];
  try {
    retireTerminalPresentationLease(lease);
    const released = options.interaction.releasePublicationLease(lease);
    if (!released.ok) throw artifactFailure(options, released.error);
  } catch (cause: unknown) {
    options.recordCleanupFailure(cause);
    retainInteractionWorkFailure(options.callbackOwner, cause);
    failures.push(cause);
    try {
      await control.quarantine();
    } catch (queueCause: unknown) {
      options.recordCleanupFailure(queueCause);
      failures.push(queueCause);
    }
  } finally {
    control.setFinalizing(false);
  }
  if (failures.length > 0) throw combineRenderFailures(failures[0], failures.slice(1));
}

async function executeLeasedTerminalRender(
  options: LeasedTerminalRenderExecutionOptions,
): Promise<NodeHostWriteReceipt | null> {
  const control = getRenderPublicationControl(options.interaction);
  let outdatedReplaced = false;
  for (let replacement = 0; replacement < POINTER_CANCEL_REPLACEMENTS; replacement += 1) {
    const { rendered, candidate } = await renderWithCancellation(options, options.context());
    try {
      options.assertLifecycle();
      const frame = renderFrameValue(rendered);
      let preparation = prepareRenderArtifacts(options, candidate.renderOutput, frame);
      const transaction = createRenderTransaction(options, candidate.renderOutput, frame);
      const attempt = createRenderPublicationAttempt(options, candidate, preparation, transaction);
      const layout =
        frame === null && preparation !== null && options.presentation === undefined
          ? beginNativeRenderLayout(options.interaction, attempt, preparation.artifacts)
          : null;
      try {
        if (layout !== null) {
          prepareTerminalRender(options, candidate, attempt);
          const { artifacts: projected, outdated } = await rejectInteractionOnAbort(
            layout.projected,
            options.signal,
            options.cancellation,
          );
          options.assertLifecycle();
          // Once per frame: layout effects that keep changing the tree must not hold it back.
          if (outdated && !outdatedReplaced) {
            outdatedReplaced = true;
            await layout.finish(true);
            retireRenderCandidate(candidate, options);
            options.onReplaceCandidate();
            continue;
          }
          // A projection that moved nothing leaves the frame's own preparation standing.
          if (preparation === null || !sameProjectedParts(projected, preparation.artifacts)) {
            // Moved geometry is prepared in full: a restamp would keep the committed arrays.
            const { unchanged: _restamp, ...moved } = projected;
            const prepared = options.interaction.prepareArtifacts(moved, options.lease);
            if (!prepared.ok) throw artifactFailure(options, prepared.error);
            preparation = prepared.value;
          }
          adoptRenderProjection(options.interaction, projected, preparation.artifacts);
        }
        if (preparation !== null) {
          const cancelled = await control.cancelPointer(preparation);
          if (!cancelled.ok) throw artifactFailure(options, cancelled.error);
          options.assertLifecycle();
          const current = control.check(preparation);
          if (!current.ok) throw artifactFailure(options, current.error);
          if (cancelled.value) {
            await layout?.finish(true);
            retireRenderCandidate(candidate, options);
            if (replacement < POINTER_CANCEL_REPLACEMENTS - 1) {
              options.onReplaceCandidate();
              continue;
            }
            throw options.createError(
              "SYTUI_APP_RENDER_FAILURE",
              "one current replacement after pointer cancellation",
              "repeated render invalidation",
              "settle pointer cancellation before rendering again",
            );
          }
        }
        if (options.presentation !== undefined) {
          markTerminalPresentationAttempt(
            attempt,
            options.interaction,
            options.lease,
            options.signal,
          );
          options.presentation.prepare(attempt, options.lease, options.signal);
        }
        if (layout === null) prepareTerminalRender(options, candidate, attempt);
        const publication = publishTerminalRender(
          options,
          candidate,
          frame,
          preparation,
          transaction,
          attempt,
        );
        void layout?.finish(false);
        return await publication;
      } finally {
        await layout?.finish(!candidate.deliveryStarted);
        layout?.retire();
      }
    } catch (cause: unknown) {
      const failures: unknown[] = [];
      // Poison synchronously, before retirement callbacks can attempt more input.
      // An aborted root never reached the terminal, so the interaction host stays usable for a rebuild.
      const cancelled =
        candidate.deliveryStarted && !isNativeOutputAbortCancellation(cause)
          ? control.quarantine()
          : null;
      try {
        retireRenderCandidate(candidate, options);
      } catch (cleanup: unknown) {
        failures.push(cleanup);
      }
      if (cancelled !== null) {
        try {
          await cancelled;
        } catch (cleanup: unknown) {
          options.recordCleanupFailure(cleanup);
          failures.push(cleanup);
        }
      }
      throw combineRenderFailures(cause, failures);
    }
  }
  throw options.cancellation();
}

function renderFailure(
  options: TerminalRenderExecutionOptions,
  cause: unknown,
  ...details: Parameters<TerminalRenderExecutionOptions["createError"]>
): Error {
  const error = options.createError(...details);
  error.cause = cause;
  return error;
}

function artifactFailure(options: TerminalRenderExecutionOptions, error: InteractionError): Error {
  const failure = options.createError(
    "SYTUI_APP_ARTIFACT_FAILURE",
    "a current interaction artifact publication",
    error.received[0] ?? error.code,
    error.remedy,
  );
  failure.cause = interactionErrorCause(error);
  return failure;
}

/** The throwable behind an interaction error: the handler's own, else one that states the error. */
function interactionErrorCause(error: InteractionError): unknown {
  return (
    getInteractionHandlerCause(error) ??
    new Error(
      `${error.code} at ${error.operation}: expected ${error.expected.join("; ")}; received ${error.received.join("; ")}`,
    )
  );
}

function createRenderPublicationAttempt(
  options: TerminalRenderExecutionOptions,
  candidate: TerminalRenderCandidate,
  preparation: InputInteractionArtifactPreparation | null,
  transaction: TerminalTransaction,
): RenderPublicationAttempt {
  const viewport = candidate.context.interaction.viewport;
  return Object.freeze({
    attempt: Object.freeze({}),
    hostWriteTransactionId: transaction.transactionId,
    targetFrameId: transaction.targetFrameId,
    sessionGeneration: preparation?.artifacts.sessionGeneration ?? null,
    sceneRevision: preparation?.artifacts.sceneRevision ?? null,
    viewport:
      viewport === null ? null : Object.freeze({ columns: viewport.columns, rows: viewport.rows }),
    sourceArtifacts: candidate.renderOutput?.artifacts ?? null,
  });
}

async function renderWithCancellation(
  options: LeasedTerminalRenderExecutionOptions,
  context: TerminalAppRenderContext,
): Promise<{
  readonly rendered: TerminalAppRenderResult;
  readonly candidate: TerminalRenderCandidate;
}> {
  let abandoned = false;
  const actual = runInteractionOperation(options.callbackOwner, () => options.render(context))
    .then((rendered) => {
      const candidate: TerminalRenderCandidate = {
        context,
        renderOutput: renderOutputValue(rendered),
        retired: false,
        deliveryStarted: false,
        fullyAccepted: false,
      };
      if (abandoned) retireRenderCandidate(candidate, options);
      return { rendered, candidate };
    })
    .catch((cause: unknown) => {
      if (abandoned) {
        options.recordCleanupFailure(cause);
        retainInteractionWorkFailure(options.callbackOwner, cause);
      }
      throw cause;
    });
  trackInteractionWork(options.callbackOwner, actual);
  getRenderPublicationControl(options.interaction).trackWork(actual);
  options.rendererSettlements.push(actual);
  try {
    return await rejectInteractionOnAbort(actual, options.signal, () => {
      abandoned = true;
      return options.cancellation();
    });
  } catch (cause: unknown) {
    const cancellation = options.renderCancellation(
      cause,
      options.reason,
      options.lifecycleGeneration,
    );
    if (cancellation !== null) throw cancellation;
    throw renderFailure(
      options,
      cause,
      "SYTUI_APP_RENDER_FAILURE",
      "a renderer that returns a framed or native-only result",
      describeCause(cause),
      causeRemedy(cause),
    );
  }
}

/** The remedy the cause carries, or one that is true for a component that threw. */
function causeRemedy(cause: unknown): string {
  const remedy: unknown = cause instanceof Error ? Reflect.get(cause, "remedy") : undefined;
  if (typeof remedy === "string" && remedy.length > 0) return remedy;
  return (
    applicationFrameRemedy(cause) ??
    "fix the component named in the cause, or wrap it in an error boundary to keep the rest of the app"
  );
}

function renderOutputValue(
  rendered: TerminalAppRenderResult,
): TerminalAppRenderOutput | TerminalAppNativeOnlyRenderOutput | null {
  return isTerminalAppNativeOnlyRenderOutput(rendered) || isTerminalAppRenderOutput(rendered)
    ? rendered
    : null;
}

function renderFrameValue(rendered: TerminalAppRenderResult): CellFrame | null {
  if (isTerminalAppNativeOnlyRenderOutput(rendered)) return null;
  return isTerminalAppRenderOutput(rendered) ? rendered.frame : rendered;
}

function prepareRenderArtifacts(
  options: LeasedTerminalRenderExecutionOptions,
  renderOutput: TerminalAppRenderOutput | TerminalAppNativeOnlyRenderOutput | null,
  frame: CellFrame | null,
): InputInteractionArtifactPreparation | null {
  const artifacts = renderOutput?.artifacts;
  const publishedArtifacts = options.interaction.artifacts;
  const reuseArtifacts = renderOutput?.reuseArtifacts === true;
  if (publishedArtifacts !== null && artifacts === undefined && !reuseArtifacts) {
    throw options.createError(
      "SYTUI_APP_ARTIFACT_FAILURE",
      "a complete interaction artifact snapshot or explicit artifact reuse",
      "render omitted interaction artifacts after a complete publication",
      "return artifacts for the new scene or set reuseArtifacts when the scene revision is unchanged",
    );
  }
  if (
    publishedArtifacts !== null &&
    artifacts === undefined &&
    reuseArtifacts &&
    frame !== null &&
    publishedArtifacts.sceneRevision !== frame.sceneRevision
  ) {
    throw options.createError(
      "SYTUI_APP_ARTIFACT_FAILURE",
      "reused artifacts with the same scene revision as the rendered frame",
      `frame ${frame.sceneRevision}; published artifacts ${publishedArtifacts.sceneRevision}`,
      "return complete artifacts when the scene revision changes",
    );
  }
  if (
    artifacts !== undefined &&
    frame !== null &&
    artifacts.sceneRevision !== frame.sceneRevision
  ) {
    throw options.createError(
      "SYTUI_APP_ARTIFACT_FAILURE",
      "artifacts with the same scene revision as the rendered frame",
      `frame ${frame.sceneRevision}; artifacts ${artifacts.sceneRevision}`,
      "derive the frame and interaction artifacts from one scene revision",
    );
  }
  if (
    artifacts !== undefined &&
    options.sessionGeneration !== null &&
    artifacts.sessionGeneration !== options.sessionGeneration
  ) {
    throw options.createError(
      "SYTUI_APP_ARTIFACT_FAILURE",
      "artifacts with the same session generation as the active terminal app",
      `app ${options.sessionGeneration}; artifacts ${artifacts.sessionGeneration}`,
      "derive the frame and interaction artifacts from one terminal UI session",
    );
  }
  if (artifacts === undefined) return null;
  const prepared = options.interaction.prepareArtifacts(artifacts, options.lease);
  if (!prepared.ok) {
    const failure = options.createError(
      "SYTUI_APP_ARTIFACT_FAILURE",
      "a complete interaction artifact snapshot accepted by the host",
      prepared.error.received[0] ?? prepared.error.code,
      prepared.error.remedy,
    );
    failure.cause = interactionErrorCause(prepared.error);
    throw failure;
  }
  return prepared.value;
}

function createRenderTransaction(
  options: TerminalRenderExecutionOptions,
  renderOutput: TerminalAppRenderOutput | TerminalAppNativeOnlyRenderOutput | null,
  frame: CellFrame | null,
): TerminalTransaction {
  const host = options.host.snapshot;
  const accepted = host.acceptedRoute;
  if (accepted === null) {
    throw options.createError(
      "SYTUI_APP_INVALID_STATE",
      "an accepted terminal route before rendering",
      "missing accepted terminal route",
      "open the terminal app before rendering a frame",
    );
  }
  if (frame === null) {
    if (renderOutput === null || !isTerminalAppNativeOnlyRenderOutput(renderOutput)) {
      throw options.createError(
        "SYTUI_APP_RENDER_FAILURE",
        "a valid native-only render output with a native frame identity",
        "a malformed native-only render result",
        "return nativeOnly with a numeric nativeFrameId and no frame field",
      );
    }
    if (!options.host.nativeOutputAuthorityAttached) {
      throw options.createError(
        "SYTUI_APP_WRITE_FAILURE",
        "an attached native output authority",
        "native-only render has no attached native output authority",
        "attach a framed native output bridge before starting the terminal app",
      );
    }
    try {
      return createNativeOutputTransaction({
        transactionId: options.nextTransactionId(),
        targetFrameId: renderOutput.nativeFrameId,
        routeEvidence: accepted.route,
        capabilitySnapshot: host.capabilities.capabilities,
        resourceProfile: options.resourceProfile,
        modeEpoch: host.session.mode.epoch,
      });
    } catch (cause: unknown) {
      throw options.createError(
        "SYTUI_APP_WRITE_FAILURE",
        "a native-only frame identity accepted by the terminal host",
        describeCause(cause),
        "return a numeric native frame identity before writing the native frame",
      );
    }
  }
  try {
    return createNativeFrameTransaction({
      transactionId: options.nextTransactionId(),
      frame,
      routeEvidence: accepted.route,
      capabilitySnapshot: host.capabilities.capabilities,
      resourceProfile: options.resourceProfile,
      modeEpoch: host.session.mode.epoch,
    });
  } catch (cause: unknown) {
    throw options.createError(
      "SYTUI_APP_WRITE_FAILURE",
      "a frame accepted by the native terminal renderer",
      describeCause(cause),
      "repair the native render boundary before writing the frame again",
    );
  }
}

function prepareTerminalRender(
  options: TerminalRenderExecutionOptions,
  candidate: TerminalRenderCandidate,
  attempt: RenderPublicationAttempt,
): void {
  try {
    getRenderPublicationControl(options.interaction).prepare(attempt, () =>
      runSynchronousInteractionCallback(options.callbackOwner, () =>
        candidate.renderOutput?.onPrepare?.(),
      ),
    );
  } catch (cause: unknown) {
    throw renderFailure(
      options,
      cause,
      "SYTUI_APP_RENDER_FAILURE",
      "a render preparation callback that stages before publication",
      describeCause(cause),
      "repair the render preparation callback before writing the frame",
    );
  }
}

/** `notifyAccepted` cannot be taken back, so everything that can fail runs before it. */
async function publishTerminalRender(
  options: TerminalRenderExecutionOptions,
  candidate: TerminalRenderCandidate,
  frame: CellFrame | null,
  preparation: InputInteractionArtifactPreparation | null,
  transaction: TerminalTransaction,
  attempt: RenderPublicationAttempt,
): Promise<NodeHostWriteReceipt> {
  const control = getRenderPublicationControl(options.interaction);
  options.assertLifecycle();
  if (preparation !== null) {
    const current = control.check(preparation);
    if (!current.ok) throw artifactFailure(options, current.error);
  }
  candidate.deliveryStarted = true;
  const output = await (options.presentation === undefined
    ? frame === null
      ? options.writeNativeOnly(transaction)
      : options.writeFrame(transaction)
    : options.presentation.deliver(transaction));
  if (output.session.outcome === "completed") options.onFrameWritten();
  control.setFinalizing(true);
  options.assertLifecycle();
  if (output.session.outcome !== "completed") {
    throw options.createError(
      "SYTUI_APP_WRITE_FAILURE",
      "a completed terminal frame write",
      output.session.writer.error === null
        ? output.session.outcome
        : `${output.session.outcome}: ${output.session.writer.error.message}`,
      "restore terminal output and submit a complete frame",
    );
  }
  if (preparation !== null) {
    // A press can land while the write is in flight, after the pre-write cancellation.
    // Finalization already refuses new input, so retire it against the scene it targeted.
    const cancelled = await control.cancelPointer(preparation);
    if (!cancelled.ok) throw artifactFailure(options, cancelled.error);
    options.assertLifecycle();
    const committed = control.commit(preparation);
    if (!committed.ok) throw artifactFailure(options, committed.error);
    options.onCommitArtifacts(preparation);
    if (publicationMovedFocus(preparation, options.interaction)) options.onFocusMoved?.();
  }
  options.onAcceptFrame(frame, frame === null ? attempt.targetFrameId : null);
  try {
    runSynchronousInteractionCallback(options.callbackOwner, () =>
      candidate.renderOutput?.onCommit?.(),
    );
  } catch (cause: unknown) {
    throw renderFailure(
      options,
      cause,
      "SYTUI_APP_RENDER_FAILURE",
      "a render commit callback that completes after publication",
      describeCause(cause),
      "repair the render commit callback before running the terminal app again",
    );
  }
  options.assertLifecycle();
  candidate.fullyAccepted = true;
  runSynchronousInteractionCallback(options.callbackOwner, () => control.notifyAccepted(attempt));
  return output;
}
