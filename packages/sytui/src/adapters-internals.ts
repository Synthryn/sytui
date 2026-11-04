import { SytuiAppError, isSytuiError, type SytuiError } from "./errors.ts";
import type {
  SytuiAdapterResult,
  SytuiExternalEditorCompletion,
  SytuiExternalEditorHandoffOptions,
  SytuiExternalEditorReceipt,
  SytuiExternalEditorRequest,
} from "./adapters.ts";

const MAX_ADAPTER_ID_LENGTH = 128;
export const MAX_ADAPTER_LABEL_LENGTH = 256;
const MAX_EDITOR_CONTENT_BYTES = 4 * 1024 * 1024;
const DEFAULT_EDITOR_CONTENT_BYTES = 1024 * 1024;
export const DEFAULT_EDITOR_TIMEOUT_MS = 120_000;
const MAX_EDITOR_TIMEOUT_MS = 300_000;
export type EditorAbortReason = "cancelled" | "disposed" | "timeout";

export interface ActiveEditorHandoff {
  readonly abortReason: { value: EditorAbortReason | null };
  readonly completion: Promise<
    | { readonly ok: true; readonly completion: SytuiExternalEditorCompletion }
    | { readonly ok: false; readonly cause: unknown }
  >;
  readonly controller: AbortController;
}

export async function raceWithAbort<Value>(
  operation: Promise<Value>,
  signal: AbortSignal | undefined,
): Promise<Value | "aborted"> {
  if (signal === undefined) return operation;
  if (signal.aborted) return "aborted";
  let detach: (() => void) | undefined;
  const aborted = new Promise<"aborted">((resolve) => {
    const abort = (): void => resolve("aborted");
    signal.addEventListener("abort", abort, { once: true });
    detach = () => signal.removeEventListener("abort", abort);
  });
  try {
    return await Promise.race([operation, aborted]);
  } finally {
    detach?.();
  }
}

export function readEditorTimeout(value: unknown): SytuiAdapterResult<number> {
  try {
    if (
      typeof value !== "number" ||
      !Number.isSafeInteger(value) ||
      value <= 0 ||
      value > MAX_EDITOR_TIMEOUT_MS
    ) {
      return adapterFailure(
        "SYTUI_EDITOR_TIMEOUT_INVALID",
        "sytui external editor timeout is invalid",
        `use a whole number of milliseconds between 1 and ${MAX_EDITOR_TIMEOUT_MS}`,
      );
    }
    return success(value);
  } catch {
    return adapterFailure(
      "SYTUI_EDITOR_TIMEOUT_INVALID",
      "sytui external editor timeout is invalid",
      `use a whole number of milliseconds between 1 and ${MAX_EDITOR_TIMEOUT_MS}`,
    );
  }
}

export function readEditorHandoffOptions(
  value: unknown,
  defaultTimeoutMs: number,
): SytuiAdapterResult<SytuiExternalEditorHandoffOptions & { readonly timeoutMs: number }> {
  try {
    if (!isRecord(value)) return malformed("editor handoff options");
    const signal = value.signal;
    if (signal !== undefined && !isAbortSignal(signal)) return malformed("editor handoff signal");
    const timeout = readEditorTimeout(
      value.timeoutMs === undefined ? defaultTimeoutMs : value.timeoutMs,
    );
    if (!timeout.ok) return timeout;
    return success(Object.freeze({ signal, timeoutMs: timeout.value }));
  } catch {
    return malformed("editor handoff options");
  }
}

export function editorAdapterClosed<Value = never>(): SytuiAdapterResult<Value> {
  return adapterFailure(
    "SYTUI_EDITOR_ADAPTER_CLOSED",
    "sytui external editor adapter is closed",
    "create a fresh editor adapter before starting another handoff",
  );
}

export function editorCancelled(
  request: SytuiExternalEditorRequest,
): SytuiAdapterResult<SytuiExternalEditorReceipt> {
  return success(
    Object.freeze({
      bytes: 0,
      content: null,
      error: null,
      filePath: request.filePath,
      outcome: "cancelled" as const,
      requestId: request.requestId,
    }),
  );
}

export function editorReceipt(
  request: SytuiExternalEditorRequest,
  completion: SytuiExternalEditorCompletion,
): SytuiAdapterResult<SytuiExternalEditorReceipt> {
  const checkedCompletion = readEditorCompletion(
    completion,
    request.maxBytes ?? DEFAULT_EDITOR_CONTENT_BYTES,
  );
  if (!checkedCompletion.ok) return checkedCompletion;
  const content = checkedCompletion.value.content ?? null;
  return success(
    Object.freeze({
      bytes: content === null ? 0 : utf8Bytes(content),
      content,
      error:
        checkedCompletion.value.error === undefined
          ? null
          : toPublicError(
              "SYTUI_EDITOR_HANDOFF_FAILED",
              "sytui external editor handoff failed",
              "repair the caller-owned editor bridge and retry",
              checkedCompletion.value.error,
            ),
      filePath: request.filePath,
      outcome: checkedCompletion.value.outcome,
      requestId: request.requestId,
    }),
  );
}

export function isAbortSignal(value: unknown): value is AbortSignal {
  try {
    return (
      isRecord(value) &&
      typeof value.aborted === "boolean" &&
      typeof value.addEventListener === "function" &&
      typeof value.removeEventListener === "function"
    );
  } catch {
    return false;
  }
}

/** Normalize a caller-provided adapter result before its value crosses a boundary. */
export function readAdapterResult<Value>(
  value: SytuiAdapterResult<Value>,
  subject: string,
): SytuiAdapterResult<Value>;
export function readAdapterResult(value: unknown, subject: string): SytuiAdapterResult<unknown>;
export function readAdapterResult(value: unknown, subject: string): SytuiAdapterResult<unknown> {
  try {
    if (!isRecord(value)) return invalidAdapterResult(subject);
    if (value.ok === true && Object.hasOwn(value, "value")) return success(value.value);
    if (value.ok !== false) return invalidAdapterResult(subject);
    const error = readPublicError(value.error);
    return error.ok
      ? Object.freeze({ ok: false as const, error: error.value })
      : adapterFailure(
          "SYTUI_ADAPTER_RESULT_INVALID",
          `sytui ${subject} returned an invalid error`,
          `return a complete redacted error from the ${subject}`,
        );
  } catch {
    return invalidAdapterResult(subject, true);
  }
}

function invalidAdapterResult<Value>(
  subject: string,
  unreadable = false,
): SytuiAdapterResult<Value> {
  return adapterFailure(
    "SYTUI_ADAPTER_RESULT_INVALID",
    `sytui ${subject} returned an ${unreadable ? "unreadable" : "invalid"} result`,
    `return a complete bounded result from the ${subject}`,
  );
}

export function readAbortSignalOption(
  value: unknown,
  subject: string,
): SytuiAdapterResult<AbortSignal | undefined> {
  try {
    if (!isRecord(value)) return malformed(subject);
    const signal = value.signal;
    if (signal !== undefined && !isAbortSignal(signal)) return malformed(`${subject} signal`);
    return success(signal);
  } catch {
    return malformed(subject);
  }
}

export function readEditorRequest(value: unknown): SytuiAdapterResult<SytuiExternalEditorRequest> {
  try {
    if (!isRecord(value)) return malformed("editor request");
    const maxBytes = value.maxBytes === undefined ? DEFAULT_EDITOR_CONTENT_BYTES : value.maxBytes;
    if (
      !isSafeIdentifier(value.requestId) ||
      !isBoundedText(value.filePath, MAX_ADAPTER_LABEL_LENGTH, false) ||
      (value.mode !== "open" && value.mode !== "save") ||
      typeof maxBytes !== "number" ||
      !Number.isSafeInteger(maxBytes) ||
      maxBytes <= 0 ||
      maxBytes > MAX_EDITOR_CONTENT_BYTES
    ) {
      return invalidEditorRequest();
    }
    if (!isSafeContent(value.content, maxBytes)) return invalidEditorRequest();
    return success(
      Object.freeze({
        content: value.content,
        filePath: value.filePath,
        maxBytes,
        mode: value.mode,
        requestId: value.requestId,
      }),
    );
  } catch {
    return invalidEditorRequest();
  }
}

function invalidEditorRequest(): SytuiAdapterResult<never> {
  return adapterFailure(
    "SYTUI_EDITOR_REQUEST_INVALID",
    "sytui external editor request is invalid",
    "use a bounded path, UTF-16-safe content, and a supported editor mode",
  );
}

function readEditorCompletion(
  value: unknown,
  maxBytes: number,
): SytuiAdapterResult<SytuiExternalEditorCompletion> {
  try {
    if (!isRecord(value)) return malformed("editor completion");
    const outcome = value.outcome;
    if (outcome !== "cancelled" && outcome !== "completed" && outcome !== "failed") {
      return malformed("editor outcome");
    }
    const content = value.content;
    if (outcome === "completed") {
      if (!isSafeContent(content, maxBytes) || value.error !== undefined)
        return malformed("editor content");
    } else if (content !== undefined) {
      return malformed("editor content");
    }
    if (outcome === "failed" && value.error === undefined) return malformed("editor error");
    const completion: SytuiExternalEditorCompletion = Object.freeze({
      ...(content === undefined ? {} : { content }),
      ...(value.error === undefined ? {} : { error: value.error }),
      outcome,
    });
    return success(completion);
  } catch {
    return malformed("editor completion");
  }
}

export function readPublicError(value: unknown): SytuiAdapterResult<SytuiError> {
  try {
    if (!isSytuiError(value) || !isRecord(value)) return malformed("public error");
    return success(
      Object.freeze({
        code: value.code,
        message: value.message,
        remedy: value.remedy,
        ...(value.cause === undefined ? {} : { cause: value.cause }),
        redacted: true as const,
      }),
    );
  } catch {
    return malformed("public error");
  }
}

export function toPublicError(
  code: string,
  message: string,
  remedy: string,
  cause?: unknown,
): SytuiError {
  return new SytuiAppError({
    code,
    message,
    remedy,
    ...(cause === undefined ? {} : { cause }),
  }).toJSON();
}

export function adapterFailure<Value = never>(
  code: string,
  message: string,
  remedy: string,
  cause?: unknown,
): SytuiAdapterResult<Value> {
  return Object.freeze({ ok: false as const, error: toPublicError(code, message, remedy, cause) });
}

export function malformed<Value>(subject: string): SytuiAdapterResult<Value> {
  return adapterFailure(
    "SYTUI_ADAPTER_INPUT_INVALID",
    `sytui ${subject} is malformed`,
    `provide a complete bounded ${subject}`,
  );
}

export function success<Value>(value: Value): SytuiAdapterResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function isSafeIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_ADAPTER_ID_LENGTH &&
    isSafeText(value, false)
  );
}

export function isBoundedText(
  value: unknown,
  maxLength: number,
  allowWhitespace: boolean,
): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maxLength &&
    isSafeText(value, allowWhitespace)
  );
}

function isSafeContent(value: unknown, maxBytes: number): value is string {
  return typeof value === "string" && isSafeText(value, true) && utf8Bytes(value) <= maxBytes;
}

function isSafeText(value: string, allowWhitespace: boolean): boolean {
  if (!isWellFormedText(value)) return false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 0x1b || code === 0x7f || (code >= 0x80 && code <= 0x9f)) return false;
    if (!allowWhitespace && code <= 0x1f) return false;
    if (allowWhitespace && code <= 0x1f && code !== 0x09 && code !== 0x0a && code !== 0x0d)
      return false;
  }
  return true;
}

function isWellFormedText(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff) return false;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

const utf8Bytes = (value: string): number => new TextEncoder().encode(value).byteLength;
