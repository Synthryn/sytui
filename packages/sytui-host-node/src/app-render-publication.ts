import type { TerminalAppRenderOutput, TerminalAppRenderReason } from "./app.ts";
import type { InputInteractionArtifactPreparation } from "./interaction-host.ts";
import type { NodeHostWriteReceipt } from "./host-node.ts";

export interface DeferredInputRender {
  readonly promise: Promise<NodeHostWriteReceipt>;
  readonly resolve: (receipt: NodeHostWriteReceipt | PromiseLike<NodeHostWriteReceipt>) => void;
  readonly reject: (cause?: unknown) => void;
}

const NOOP_INPUT_RENDER: (value?: unknown) => void = () => undefined;

export function createDeferredInputRender(): DeferredInputRender {
  let resolveInput: DeferredInputRender["resolve"] = NOOP_INPUT_RENDER;
  let rejectInput: DeferredInputRender["reject"] = NOOP_INPUT_RENDER;
  const promise = new Promise<NodeHostWriteReceipt>((resolve, reject) => {
    resolveInput = resolve;
    rejectInput = reject;
  });
  return { promise, resolve: resolveInput, reject: rejectInput };
}

export interface TerminalRenderPublicationOptions {
  readonly renderOutput: TerminalAppRenderOutput | null;
  readonly preparation: InputInteractionArtifactPreparation | null;
  readonly assertLifecycle: () => void;
  readonly write: () => Promise<NodeHostWriteReceipt>;
  readonly commitArtifacts: (preparation: InputInteractionArtifactPreparation) => void;
  readonly acceptFrame: () => void;
  readonly preparationFailure: (cause: unknown) => Error;
  readonly writeFailure: (outcome: string) => Error;
  readonly commitCallbackFailure: (cause: unknown) => Error;
}

export function renderOperation(reason: TerminalAppRenderReason): "requestRender" | "start" {
  return reason === "initial" ? "start" : "requestRender";
}

/** Stage, write, publish, and finally commit one render in order. */
export async function publishTerminalRender(
  options: TerminalRenderPublicationOptions,
): Promise<NodeHostWriteReceipt> {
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
    if (output.session.outcome !== "completed") {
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
