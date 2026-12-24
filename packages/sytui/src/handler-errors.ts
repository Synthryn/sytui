import { logEvent } from "./core/logging.ts";

/** Takes what an event handler threw, or rejected with, so the app keeps running. */
export type HandlerErrorReporter = (error: unknown) => void;

export function handlerErrorReporter(
  onError: ((error: unknown) => void) | undefined,
): HandlerErrorReporter {
  return (error) => {
    logEvent("error", "sytui.handler.error", {
      message: error instanceof Error ? error.message : String(error),
    });
    try {
      onError?.(error);
    } catch (reportFailure: unknown) {
      logEvent("error", "sytui.handler.on-error-failed", {
        message: reportFailure instanceof Error ? reportFailure.message : String(reportFailure),
      });
    }
  };
}

/** Reports the rejection of a handler that returned a promise. */
export function watchHandlerResult(result: unknown, report: HandlerErrorReporter): void {
  if (isThenable(result)) void result.then(undefined, report);
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    "then" in value &&
    typeof value.then === "function"
  );
}

/** Runs a group of handler calls, reporting what they throw or reject with. */
export function containHandlerErrors(run: () => unknown, report: HandlerErrorReporter): void {
  try {
    watchHandlerResult(run(), report);
  } catch (error: unknown) {
    report(error);
  }
}
