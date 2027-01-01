import { logEvent, takesEvents } from "./core/logging.ts";
import type { HandlerErrorReporter } from "./runtime/handler-error-reporter.ts";
import { isThenable, watchHandlerResult } from "./runtime/handler-result.ts";

/** What was thrown, as text: `String` itself throws for an object without a usable conversion. */
export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  try {
    return String(error);
  } catch {
    return "[unprintable error]";
  }
}

const STACK_LINES = 20;

/** Where an error was made, one call per line; null for what has no stack that can be read. */
function callsOf(error: unknown): string | null {
  try {
    if (!(error instanceof Error)) return null;
    const { stack, message } = error;
    if (typeof stack !== "string") return null;
    // The stack begins with the message, which can hold lines that look like calls.
    const at = stack.indexOf(message);
    const calls = stack
      .slice(at < 0 ? 0 : at + message.length)
      .split("\n")
      .filter((line) => /^\s+at /u.test(line))
      .slice(0, STACK_LINES);
    return calls.length === 0 ? null : calls.map((line) => line.trim()).join("\n");
  } catch {
    return null;
  }
}

export function handlerErrorReporter(
  onError: ((error: unknown) => void) | undefined,
): HandlerErrorReporter {
  return (error) => {
    // The stack can be a getter of the app.
    if (takesEvents("error")) {
      const stack = callsOf(error);
      logEvent("error", "sytui.handler.error", {
        message: errorText(error),
        ...(stack === null ? {} : { stack }),
      });
    }
    try {
      onError?.(error);
    } catch (reportFailure: unknown) {
      logEvent("error", "sytui.handler.on-error-failed", {
        message: reportFailure instanceof Error ? reportFailure.message : String(reportFailure),
      });
    }
  };
}

/**
 * `callbacks` with every `on*` function contained: what it throws or rejects with goes to `report`,
 * and the call answers `undefined`, which an input handler reads as "not handled".
 */
export function containCallbacks<Callbacks extends object>(
  callbacks: Callbacks,
  report: HandlerErrorReporter,
): Callbacks {
  const contained = { ...callbacks };
  for (const [key, value] of Object.entries(callbacks)) {
    if (!isHandlerProp(key, value)) continue;
    const guarded: Handler = (...args) => {
      try {
        const result = value(...args);
        return isThenable(result) ? result.then(undefined, report) : result;
      } catch (error: unknown) {
        report(error);
        return undefined;
      }
    };
    Reflect.set(contained, key, guarded);
  }
  return contained;
}

/** Runs one handler, sync or async; without a reporter its failure stays the caller's. */
export async function runContained(
  run: () => unknown,
  report: HandlerErrorReporter | undefined,
): Promise<void> {
  try {
    await run();
  } catch (error: unknown) {
    if (report === undefined) throw error;
    report(error);
  }
}

type Handler = (...args: unknown[]) => unknown;

const watchedHandlers = new WeakMap<Handler, Handler>();
const watchedProps = new WeakMap<object, object>();

function isHandlerProp(key: string, value: unknown): value is Handler {
  return typeof value === "function" && /^on[A-Z]/u.test(key);
}

/** `handler` with its promise watched. The same handler always gives the same function. */
function watchHandler(handler: Handler): Handler {
  const known = watchedHandlers.get(handler);
  if (known !== undefined) return known;
  const watching: Handler = (...args) => {
    const result = handler(...args);
    watchHandlerResult(result);
    return result;
  };
  watchedHandlers.set(handler, watching);
  watchedHandlers.set(watching, watching);
  return watching;
}

/**
 * `props` with every `on*` handler watched, for a component that calls them itself or hands them
 * to a state hook: both drop the promise an async handler returns. The same props give the same
 * object, and props without handlers are returned as they are.
 */
export function watchHandlerProps<Props extends object>(props: Props): Props {
  const known = watchedProps.get(props);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the map holds the copy made from these props
  if (known !== undefined) return known as Props;
  let copy: Props | null = null;
  for (const [key, value] of Object.entries(props)) {
    if (!isHandlerProp(key, value)) continue;
    copy ??= { ...props };
    Reflect.set(copy, key, watchHandler(value));
  }
  const result = copy ?? props;
  watchedProps.set(props, result);
  return result;
}
