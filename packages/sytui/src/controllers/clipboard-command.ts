import { startTimer, type Timer } from "../runtime/timers.ts";
import {
  adapterFailure,
  clipboardFailure,
  type ClipboardError,
  type ClipboardOperationContext,
  type ClipboardOperationOptions,
  type ClipboardReadReceipt,
  type ClipboardResult,
  type ClipboardWriteReceipt,
} from "./clipboard-snapshot.ts";
import {
  MAX_CLIPBOARD_TIMEOUT_MS,
  normalizeOperationOptions,
  normalizeRoute,
  readSignalState,
  sanitizeClipboardText,
  validateTimeout,
} from "./clipboard-validation.ts";
import type { ClipboardCapabilityState } from "./clipboard-state.ts";
import { success } from "../runtime/result.ts";

export async function readClipboardText(
  state: ClipboardCapabilityState,
  options: ClipboardOperationOptions,
): Promise<ClipboardResult<ClipboardReadReceipt>> {
  const operation = "clipboard.read-text" as const;
  const normalized = normalizeOperationOptions(options, operation);
  if (!normalized.ok) return normalized;
  const operationOptions = normalized.value;
  const permission = permissionFor(state, "read-text", operationOptions);
  if (!permission.ok) return permission;
  if (state.reader === undefined) {
    return clipboardFailure(
      "clipboard-unavailable",
      operation,
      ["a configured clipboard reader"],
      ["unconfigured"],
      "provide a host clipboard reader before requesting paste",
    );
  }
  const reader = state.reader;
  const valueResult = await invokeClipboard(state, "read-text", operationOptions, (context) =>
    reader(context),
  );
  if (!valueResult.ok) return valueResult;
  const value = valueResult.value;
  if (typeof value !== "string") {
    return clipboardFailure(
      "clipboard-adapter-failed",
      operation,
      ["a string clipboard value"],
      [typeof value],
      "return text from the injected clipboard reader",
    );
  }
  const sanitized = sanitizeClipboardText(value, state.maxBytes, operation);
  if (!sanitized.ok) return sanitized;
  return success(
    Object.freeze({
      operation: "read-text" as const,
      status: "accepted" as const,
      ...sanitized.value,
    }),
  );
}

export async function writeClipboardText(
  state: ClipboardCapabilityState,
  text: string,
  options: ClipboardOperationOptions,
): Promise<ClipboardResult<ClipboardWriteReceipt>> {
  const operation = "clipboard.write-text" as const;
  const normalized = normalizeOperationOptions(options, operation);
  if (!normalized.ok) return normalized;
  const operationOptions = normalized.value;
  const permission = permissionFor(state, "write-text", operationOptions);
  if (!permission.ok) return permission;
  const writer = state.writer;
  if (writer === undefined) {
    return clipboardFailure(
      "clipboard-unavailable",
      operation,
      ["a configured clipboard writer"],
      ["unconfigured"],
      "provide a host clipboard writer before requesting copy",
    );
  }
  if (typeof text !== "string") {
    return clipboardFailure(
      "clipboard-invalid-input",
      operation,
      ["a string clipboard value"],
      [typeof text],
      "send a string to the clipboard writer",
    );
  }
  const sanitized = sanitizeClipboardText(text, state.maxBytes, operation);
  if (!sanitized.ok) return sanitized;
  const acceptedResult = await invokeClipboard(state, "write-text", operationOptions, (context) =>
    writer(sanitized.value.text, context),
  );
  if (!acceptedResult.ok) return acceptedResult;
  const accepted = acceptedResult.value;
  if (accepted !== undefined && typeof accepted !== "boolean") {
    return clipboardFailure(
      "clipboard-adapter-failed",
      operation,
      ["a boolean or undefined writer result"],
      [typeof accepted],
      "return true or undefined after accepting clipboard text",
    );
  }
  if (accepted === false) {
    return clipboardFailure(
      "clipboard-rejected",
      operation,
      ["a host writer that accepts the text"],
      ["rejected"],
      "retry after making the host clipboard available",
    );
  }
  return success(
    Object.freeze({
      operation: "write-text" as const,
      status: "accepted" as const,
      bytes: sanitized.value.bytes,
      removedControls: sanitized.value.removedControls,
    }),
  );
}

function permissionFor(
  state: ClipboardCapabilityState,
  operation: ClipboardOperationContext["operation"],
  options: ClipboardOperationOptions,
): ClipboardResult<undefined> {
  const permission = operation === "read-text" ? state.policy.read : state.policy.write;
  const operationName = operation === "read-text" ? "clipboard.read-text" : "clipboard.write-text";
  if (permission === "deny") {
    return clipboardFailure(
      "clipboard-permission-denied",
      operationName,
      ["an operation allowed by the clipboard policy"],
      ["permission denied"],
      `enable clipboard ${operation === "read-text" ? "read" : "write"} permission before retrying`,
    );
  }
  const requiresGesture =
    operation === "read-text" ? state.policy.requireReadGesture : state.policy.requireUserGesture;
  if (requiresGesture && options.userGesture !== true) {
    return clipboardFailure(
      "clipboard-permission-denied",
      operationName,
      ["a direct user gesture"],
      ["missing user gesture"],
      "retry from a direct user-initiated clipboard action",
    );
  }
  return success(undefined);
}

interface ClipboardOperationState {
  settled: boolean;
}

interface ClipboardCancellation<Value> {
  readonly promise: Promise<ClipboardResult<Value>>;
  cleanup(): void;
}

async function invokeClipboard<Value>(
  state: ClipboardCapabilityState,
  operation: ClipboardOperationContext["operation"],
  options: ClipboardOperationOptions,
  invoke: (context: ClipboardOperationContext) => Value | PromiseLike<Value>,
): Promise<ClipboardResult<Awaited<Value>>> {
  const operationName = operation === "read-text" ? "clipboard.read-text" : "clipboard.write-text";
  const route = options.route === undefined ? state.route : normalizeRoute(options.route);
  if (options.route !== undefined && route === null) {
    return clipboardFailure(
      "clipboard-route-stale",
      operationName,
      ["a valid current clipboard route"],
      ["invalid route identity"],
      "retry with the current route ID and generation",
    );
  }
  const timeoutMs = options.timeoutMs ?? state.timeoutMs;
  let deadline: number;
  try {
    deadline = validateTimeout(timeoutMs);
  } catch {
    // A non-numeric or out-of-range timeout is invalid input; the failure below names the allowed range.
    return clipboardFailure(
      "clipboard-invalid-input",
      operationName,
      [`a timeout from 0 through ${MAX_CLIPBOARD_TIMEOUT_MS} milliseconds`],
      ["invalid timeout"],
      "retry with a bounded clipboard timeout",
    );
  }
  const signal = options.signal;
  const callerAborted = readSignalState(signal, operationName);
  if (!callerAborted.ok) return callerAborted;
  if (callerAborted.value) {
    return clipboardFailure(
      "clipboard-cancelled",
      operationName,
      ["an active clipboard operation"],
      ["caller cancelled"],
      "retry the clipboard operation after cancellation has settled",
    );
  }
  const controller = new AbortController();
  const operationState: ClipboardOperationState = { settled: false };
  const cancellation = createSafeCancellation<Awaited<Value>>(
    signal,
    deadline,
    operationName,
    controller,
    operationState,
  );
  if (!cancellation.ok) return cancellation;
  const context: ClipboardOperationContext = Object.freeze({
    operation,
    signal: controller.signal,
    route,
    privacy: options.privacy ?? state.policy.privacy,
    userGesture: options.userGesture === true,
  });
  let operationResult: Promise<ClipboardResult<Awaited<Value>> | null>;
  try {
    operationResult = Promise.resolve(invoke(context)).then(
      (value) => {
        if (operationState.settled) return null;
        operationState.settled = true;
        return success<Awaited<Value>>(value);
      },
      (cause: unknown) => {
        if (operationState.settled) return null;
        operationState.settled = true;
        return adapterFailure<Awaited<Value>>(
          operationName,
          cause,
          operation === "read-text" ? "read clipboard text" : "write clipboard text",
        );
      },
    );
  } catch (cause: unknown) {
    operationResult = Promise.resolve(
      adapterFailure<Awaited<Value>>(
        operationName,
        cause,
        operation === "read-text" ? "read clipboard text" : "write clipboard text",
      ),
    );
  }
  try {
    const result = await Promise.race([operationResult, cancellation.value.promise]);
    if (result === null) {
      return clipboardFailure<Awaited<Value>>(
        "clipboard-cancelled",
        operationName,
        ["an active clipboard operation"],
        ["operation superseded"],
        "retry the clipboard operation after cancellation has settled",
      );
    }
    return result;
  } finally {
    cancellation.value.cleanup();
  }
}

function createSafeCancellation<Value>(
  signal: AbortSignal | undefined,
  timeoutMs: number,
  operation: ClipboardError["operation"],
  controller: AbortController,
  state: ClipboardOperationState,
): ClipboardResult<ClipboardCancellation<Value>> {
  try {
    return success(createCancellation(signal, timeoutMs, operation, controller, state));
  } catch {
    // A non-subscribable signal is invalid input; the failure below reports it.
    controller.abort();
    return clipboardFailure(
      "clipboard-invalid-input",
      operation,
      ["a subscribable AbortSignal"],
      ["malformed cancellation signal"],
      "retry with an AbortSignal from the current clipboard operation",
    );
  }
}

function createCancellation<Value>(
  signal: AbortSignal | undefined,
  timeoutMs: number,
  operation: ClipboardError["operation"],
  controller: AbortController,
  state: ClipboardOperationState,
): ClipboardCancellation<Value> {
  let timeoutHandle: Timer | undefined;
  let removeAbortListener: (() => void) | undefined;
  const promise = new Promise<ClipboardResult<Value>>((resolve) => {
    const cancel = (): void => {
      if (state.settled) return;
      state.settled = true;
      controller.abort();
      resolve(
        clipboardFailure(
          "clipboard-cancelled",
          operation,
          ["an active clipboard operation"],
          ["caller cancelled"],
          "retry the clipboard operation after cancellation has settled",
        ),
      );
    };
    if (signal !== undefined) {
      signal.addEventListener("abort", cancel, { once: true });
      removeAbortListener = () => signal.removeEventListener("abort", cancel);
    }
    timeoutHandle = startTimer(() => {
      if (state.settled) return;
      state.settled = true;
      controller.abort();
      resolve(
        clipboardFailure(
          "clipboard-timeout",
          operation,
          [`completion within ${timeoutMs} milliseconds`],
          ["deadline elapsed"],
          "retry with an available clipboard provider or a larger bounded timeout",
        ),
      );
    }, timeoutMs);
  });
  return {
    promise,
    cleanup: () => {
      timeoutHandle?.cancel();
      removeAbortListener?.();
    },
  };
}
