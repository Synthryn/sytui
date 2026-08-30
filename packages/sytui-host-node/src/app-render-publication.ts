import type {
  TerminalAppNativeOnlyRenderOutput,
  TerminalAppRenderOutput,
  TerminalAppRenderContext,
  TerminalAppErrorCode,
  TerminalAppRenderReason,
  TerminalAppRenderResult,
} from "./app.ts";
import {
  describeCause,
  isTerminalAppNativeOnlyRenderOutput,
  isTerminalAppRenderOutput,
} from "./app-support.ts";
import {
  createNativeFrameTransaction,
  createNativeOutputTransaction,
} from "./native-frame-transaction.ts";
import { rejectInteractionOnAbort } from "./interaction-handlers.ts";
import type {
  InputInteractionArtifactPreparation,
  InputInteractionHost,
  InputInteractionPublicationLease,
} from "./interaction-host.ts";
import type { NodeHostWriteReceipt, NodeTerminalHost } from "./host-node.ts";
import type { ResourceProfile, TerminalTransaction, CellFrame } from "@sytui/spec";

export interface DeferredInputRender {
  readonly promise: Promise<NodeHostWriteReceipt | null>;
  readonly resolve: (
    receipt: NodeHostWriteReceipt | null | PromiseLike<NodeHostWriteReceipt | null>,
  ) => void;
  readonly reject: (cause?: unknown) => void;
}

const NOOP_INPUT_RENDER: (value?: unknown) => void = () => undefined;

export function createDeferredInputRender(): DeferredInputRender {
  let resolveInput: DeferredInputRender["resolve"] = NOOP_INPUT_RENDER;
  let rejectInput: DeferredInputRender["reject"] = NOOP_INPUT_RENDER;
  const promise = new Promise<NodeHostWriteReceipt | null>((resolve, reject) => {
    resolveInput = resolve;
    rejectInput = reject;
  });
  return { promise, resolve: resolveInput, reject: rejectInput };
}

export interface TerminalRenderPublicationOptions {
  readonly renderOutput: (TerminalAppRenderOutput | TerminalAppNativeOnlyRenderOutput) | null;
  readonly preparation: InputInteractionArtifactPreparation | null;
  readonly assertLifecycle: () => void;
  readonly write: () => Promise<NodeHostWriteReceipt | null>;
  readonly commitArtifacts: (preparation: InputInteractionArtifactPreparation) => void;
  readonly acceptFrame: () => void;
  readonly preparationFailure: (cause: unknown) => Error;
  readonly writeFailure: (outcome: string) => Error;
  readonly commitCallbackFailure: (cause: unknown) => Error;
}

export function renderOperation(reason: TerminalAppRenderReason): "requestRender" | "start" {
  return reason === "initial" ? "start" : "requestRender";
}

export interface TerminalRenderExecutionOptions {
  readonly assertLifecycle: () => void;
  readonly cancellation: () => Error;
  readonly commitArtifacts: (preparation: InputInteractionArtifactPreparation) => void;
  readonly context: TerminalAppRenderContext;
  readonly createError: (
    code: TerminalAppErrorCode,
    expected: string,
    received: string,
    remedy: string,
  ) => Error;
  readonly interaction: InputInteractionHost;
  readonly lease: InputInteractionPublicationLease;
  readonly lifecycleGeneration: number;
  readonly nextTransactionId: () => string;
  readonly onAcceptFrame: (frame: CellFrame | null, nativeFrameId: string | null) => void;
  readonly reason: TerminalAppRenderReason;
  readonly render: (
    context: TerminalAppRenderContext,
  ) => TerminalAppRenderResult | Promise<TerminalAppRenderResult>;
  readonly renderCancellation: (
    cause: unknown,
    reason: TerminalAppRenderReason,
    lifecycleGeneration: number,
  ) => Error | null;
  readonly resourceProfile: ResourceProfile;
  readonly signal: AbortSignal;
  readonly sessionGeneration: string | null;
  readonly writeNativeOnly: (transaction: TerminalTransaction) => Promise<NodeHostWriteReceipt>;
  readonly writeFrame: (transaction: TerminalTransaction) => Promise<NodeHostWriteReceipt>;
  readonly host: NodeTerminalHost;
}

/** Execute one render without coupling the app lifecycle to a visual frame. */
export async function executeTerminalRender(
  options: TerminalRenderExecutionOptions,
): Promise<NodeHostWriteReceipt | null> {
  const rendered = await renderWithCancellation(options);
  options.assertLifecycle();
  const renderOutput = renderOutputValue(rendered);
  const frame = renderFrameValue(rendered);
  const preparation = prepareRenderArtifacts(options, renderOutput, frame);
  const transaction = createRenderTransaction(options, renderOutput, frame);
  options.assertLifecycle();
  const write = createRenderWriter(options, frame, transaction);
  try {
    return await publishTerminalRender({
      acceptFrame: () =>
        options.onAcceptFrame(
          frame,
          frame === null &&
            renderOutput !== null &&
            isTerminalAppNativeOnlyRenderOutput(renderOutput)
            ? renderOutput.nativeFrameId
            : null,
        ),
      assertLifecycle: options.assertLifecycle,
      commitArtifacts: options.commitArtifacts,
      commitCallbackFailure: (cause) =>
        options.createError(
          "SYTUI_APP_RENDER_FAILURE",
          "a render commit callback that completes after publication",
          describeCause(cause),
          "repair the render commit callback before running the terminal app again",
        ),
      preparation,
      preparationFailure: (cause) =>
        options.createError(
          "SYTUI_APP_RENDER_FAILURE",
          "a render preparation callback that stages before publication",
          describeCause(cause),
          "repair the render preparation callback before writing the frame",
        ),
      renderOutput,
      write,
      writeFailure: (outcome) =>
        options.createError(
          "SYTUI_APP_WRITE_FAILURE",
          "a completed terminal frame write",
          outcome,
          "restore terminal output and submit a complete frame",
        ),
    });
  } catch (cause: unknown) {
    const cancellation = options.renderCancellation(
      cause,
      options.reason,
      options.lifecycleGeneration,
    );
    if (cancellation !== null) throw cancellation;
    throw cause;
  }
}

async function renderWithCancellation(
  options: TerminalRenderExecutionOptions,
): Promise<TerminalAppRenderResult> {
  try {
    return await rejectInteractionOnAbort(
      Promise.resolve(options.render(options.context)),
      options.signal,
      options.cancellation,
    );
  } catch (cause: unknown) {
    const cancellation = options.renderCancellation(
      cause,
      options.reason,
      options.lifecycleGeneration,
    );
    if (cancellation !== null) throw cancellation;
    throw options.createError(
      "SYTUI_APP_RENDER_FAILURE",
      "a renderer that returns a framed or native-only result",
      describeCause(cause),
      "repair the renderer before running the terminal app again",
    );
  }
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
  options: TerminalRenderExecutionOptions,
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
    throw options.createError(
      "SYTUI_APP_ARTIFACT_FAILURE",
      "a complete interaction artifact snapshot accepted by the host",
      prepared.error.received[0] ?? prepared.error.code,
      prepared.error.remedy,
    );
  }
  return prepared.value;
}

function createRenderTransaction(
  options: TerminalRenderExecutionOptions,
  renderOutput: TerminalAppRenderOutput | TerminalAppNativeOnlyRenderOutput | null,
  frame: CellFrame | null,
): TerminalTransaction | null {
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

function createRenderWriter(
  options: TerminalRenderExecutionOptions,
  frame: CellFrame | null,
  transaction: TerminalTransaction | null,
): () => Promise<NodeHostWriteReceipt | null> {
  if (frame === null) {
    return (): Promise<NodeHostWriteReceipt> => {
      if (transaction === null) throw new Error("native-only render transaction was not created");
      return options.writeNativeOnly(transaction);
    };
  }
  return (): Promise<NodeHostWriteReceipt> => {
    if (transaction === null) throw new Error("framed render transaction was not created");
    return options.writeFrame(transaction);
  };
}

/** Stage, write, publish, and finally commit one render in order. */
export async function publishTerminalRender(
  options: TerminalRenderPublicationOptions,
): Promise<NodeHostWriteReceipt | null> {
  const { renderOutput } = options;
  let prepared = false;
  let committed = false;
  try {
    if (renderOutput !== null) {
      try {
        renderOutput.onPrepare?.();
      } catch (cause: unknown) {
        throw options.preparationFailure(cause);
      }
      prepared = true;
    }
    options.assertLifecycle();
    const output = await options.write();
    options.assertLifecycle();
    if (output !== null && output.session.outcome !== "completed") {
      throw options.writeFailure(output.session.outcome);
    }
    if (options.preparation !== null) options.commitArtifacts(options.preparation);
    options.acceptFrame();
    if (renderOutput !== null) {
      try {
        renderOutput.onCommit?.();
        committed = true;
      } catch (cause: unknown) {
        throw options.commitCallbackFailure(cause);
      }
    }
    return output;
  } catch (cause: unknown) {
    if (prepared && !committed) {
      try {
        renderOutput?.onAbort?.();
      } catch (abortCause: unknown) {
        throw new AggregateError([cause, abortCause], "terminal render publication aborted", {
          cause: abortCause,
        });
      }
    }
    throw cause;
  }
}
