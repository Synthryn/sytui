import { startTimer, type Timer } from "./runtime/timers.ts";
import { SytuiAppError, type SytuiError } from "./errors.ts";
import {
  adapterFailure,
  DEFAULT_EDITOR_TIMEOUT_MS,
  editorAdapterClosed,
  editorCancelled,
  editorReceipt,
  readEditorHandoffOptions,
  readEditorRequest,
  readEditorTimeout,
  raceWithAbort,
  type EditorAbortReason,
  type ActiveEditorHandoff,
} from "./adapters-internals.ts";
import { isAbortSignal } from "./runtime/guards.ts";

export {
  runSytuiTransaction,
  type SytuiTransactionContext,
  type SytuiTransactionOptions,
  type SytuiTransactionReceipt,
  type SytuiTransactionRollbackOutcome,
} from "./adapters-transaction.ts";

/** Result returned by the public, side-effect-free adapter contracts. */
export type SytuiAdapterResult<Value> =
  | Readonly<{ ok: true; value: Value }>
  | Readonly<{ ok: false; error: SytuiError }>;

export type SytuiExternalEditorMode = "open" | "save";

export interface SytuiExternalEditorRequest {
  readonly content: string;
  readonly filePath: string;
  readonly maxBytes?: number;
  readonly mode: SytuiExternalEditorMode;
  readonly requestId: string;
}

export type SytuiExternalEditorOutcome = "cancelled" | "completed" | "failed";

export interface SytuiExternalEditorCompletion {
  readonly content?: string;
  readonly error?: unknown;
  readonly outcome: SytuiExternalEditorOutcome;
}

export interface SytuiExternalEditorHandoffContext {
  readonly signal: AbortSignal;
}

export interface SytuiExternalEditorHandoffOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface SytuiExternalEditorReceipt {
  readonly bytes: number;
  readonly content: string | null;
  readonly error: SytuiError | null;
  readonly filePath: string;
  readonly outcome: SytuiExternalEditorOutcome;
  readonly requestId: string;
}

export type SytuiExternalEditorHandoff = (
  request: SytuiExternalEditorRequest,
  context?: SytuiExternalEditorHandoffContext,
) => SytuiExternalEditorCompletion | Promise<SytuiExternalEditorCompletion>;

export interface SytuiExternalEditorAdapter {
  handoff(
    request: SytuiExternalEditorRequest,
    options?: SytuiExternalEditorHandoffOptions,
  ): Promise<SytuiAdapterResult<SytuiExternalEditorReceipt>>;
  dispose(): void;
}

export interface SytuiExternalEditorAdapterOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

function linkEditorSignal(
  signal: AbortSignal,
  reason: EditorAbortReason,
  controller: AbortController,
  abortReason: { value: EditorAbortReason | null },
  detachSignals: Array<() => void>,
): void {
  if (signal.aborted) {
    abortReason.value ??= reason;
    controller.abort();
    return;
  }
  const abort = (): void => {
    abortReason.value ??= reason;
    controller.abort();
  };
  signal.addEventListener("abort", abort, { once: true });
  detachSignals.push(() => signal.removeEventListener("abort", abort));
}

function scheduleEditorTimeout(
  controller: AbortController,
  abortReason: { value: EditorAbortReason | null },
  timeoutMs: number,
): Timer {
  return startTimer(() => {
    abortReason.value ??= "timeout";
    controller.abort();
  }, timeoutMs);
}

function createEditorAbortState(
  adapterSignal: AbortSignal | undefined,
  handoffSignal: AbortSignal | undefined,
): {
  readonly abortReason: { value: EditorAbortReason | null };
  readonly controller: AbortController;
  readonly detachSignals: Array<() => void>;
} {
  const controller = new AbortController();
  const abortReason: { value: EditorAbortReason | null } = { value: null };
  const detachSignals: Array<() => void> = [];
  if (adapterSignal !== undefined) {
    linkEditorSignal(adapterSignal, "cancelled", controller, abortReason, detachSignals);
  }
  if (handoffSignal !== undefined) {
    linkEditorSignal(handoffSignal, "cancelled", controller, abortReason, detachSignals);
  }
  return { abortReason, controller, detachSignals };
}

/**
 * Create a bounded editor handoff. The callback is caller-owned: SyTUI never
 * spawns a process, opens a path, touches the network, or mutates a file.
 */
export function createSytuiExternalEditorAdapter(
  handoff: SytuiExternalEditorHandoff,
  options: SytuiExternalEditorAdapterOptions = {},
): SytuiExternalEditorAdapter {
  if (typeof handoff !== "function") {
    throw new SytuiAppError({
      code: "SYTUI_EDITOR_HANDOFF_INVALID",
      message: "sytui external editor handoff is invalid",
      remedy: "provide a caller-owned editor handoff function",
    });
  }
  const timeout = readEditorTimeout(options.timeoutMs ?? DEFAULT_EDITOR_TIMEOUT_MS);
  if (!timeout.ok) throw new SytuiAppError(timeout.error);
  if (options.signal !== undefined && !isAbortSignal(options.signal)) {
    throw new SytuiAppError({
      code: "SYTUI_EDITOR_SIGNAL_INVALID",
      message: "sytui external editor signal is invalid",
      remedy: "provide a standard AbortSignal or omit the signal",
    });
  }
  let disposed = false;
  let active: ActiveEditorHandoff | null = null;
  const adapter: SytuiExternalEditorAdapter = {
    async handoff(
      request: SytuiExternalEditorRequest,
      handoffOptions: SytuiExternalEditorHandoffOptions = {},
    ): Promise<SytuiAdapterResult<SytuiExternalEditorReceipt>> {
      const checked = readEditorRequest(request);
      if (!checked.ok) return checked;
      if (disposed) return editorAdapterClosed();
      if (active !== null) {
        return adapterFailure(
          "SYTUI_EDITOR_BUSY",
          "sytui external editor already has an active handoff",
          "wait for the active editor handoff to finish before retrying",
        );
      }
      const checkedOptions = readEditorHandoffOptions(handoffOptions, timeout.value);
      if (!checkedOptions.ok) return checkedOptions;
      const { abortReason, controller, detachSignals } = createEditorAbortState(
        options.signal,
        checkedOptions.value.signal,
      );
      const timeoutHandle = scheduleEditorTimeout(
        controller,
        abortReason,
        checkedOptions.value.timeoutMs,
      );
      const completionPromise = Promise.resolve()
        .then(() => handoff(checked.value, { signal: controller.signal }))
        .then(
          (completion) => ({ ok: true as const, completion }),
          (cause: unknown) => ({ ok: false as const, cause }),
        );
      const current: ActiveEditorHandoff = {
        abortReason,
        controller,
        completion: completionPromise,
      };
      active = current;
      // The raced await below reports a rejection; the lock is released either way.
      void completionPromise.then(
        () => release(current),
        () => release(current),
      );
      try {
        const result = await raceWithAbort(completionPromise, controller.signal);
        if (result === "aborted") {
          if (disposed || abortReason.value === "disposed") return editorAdapterClosed();
          if (abortReason.value === "timeout") {
            return adapterFailure(
              "SYTUI_EDITOR_TIMEOUT",
              "sytui external editor handoff timed out",
              "finish or cancel the editor handoff before retrying",
            );
          }
          return editorCancelled(checked.value);
        }
        if (disposed) return editorAdapterClosed();
        release(current);
        if (!result.ok) {
          return adapterFailure(
            "SYTUI_EDITOR_HANDOFF_FAILED",
            "sytui external editor handoff failed",
            "repair the caller-owned editor bridge and retry",
            result.cause,
          );
        }
        try {
          return editorReceipt(checked.value, result.completion);
        } catch (cause: unknown) {
          return adapterFailure(
            "SYTUI_EDITOR_HANDOFF_FAILED",
            "sytui external editor handoff failed",
            "repair the caller-owned editor bridge and retry",
            cause,
          );
        }
      } finally {
        timeoutHandle.cancel();
        for (const detach of detachSignals) detach();
      }
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      if (active !== null) {
        active.abortReason.value ??= "disposed";
        active.controller.abort();
      }
    },
  };
  return Object.freeze(adapter);

  function release(current: ActiveEditorHandoff): void {
    if (active === current) active = null;
  }
}
