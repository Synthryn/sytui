import type { HandlerErrorReporter } from "./handler-error-reporter.ts";

/** The reporter of the app whose event is being delivered; `null` outside of a delivery. */
let delivering: HandlerErrorReporter | null = null;
/** A component hands a handler's promise on to the element above it, so one promise arrives twice. */
const watched = new WeakSet<PromiseLike<unknown>>();

/** Reports the rejection of a handler that returned a promise. */
export function watchHandlerResult(
  result: unknown,
  report: HandlerErrorReporter | null = delivering,
): void {
  if (report === null || !isThenable(result) || watched.has(result)) return;
  watched.add(result);
  void result.then(undefined, report);
}

/** Runs a group of handler calls, reporting what they throw or reject with. */
export function containHandlerErrors(run: () => unknown, report: HandlerErrorReporter): void {
  const outer = delivering;
  delivering = report;
  try {
    watchHandlerResult(run(), report);
  } catch (error: unknown) {
    report(error);
  } finally {
    delivering = outer;
  }
}

export function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    "then" in value &&
    typeof value.then === "function"
  );
}
