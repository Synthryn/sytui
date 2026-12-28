import { SytuiAppError, type SytuiError } from "./errors.ts";
import type {
  SytuiAdapterResult,
  SytuiExternalEditorCompletion,
  SytuiExternalEditorHandoffOptions,
  SytuiExternalEditorReceipt,
  SytuiExternalEditorRequest,
} from "./adapters.ts";
import { success } from "./runtime/result.ts";
import { utf8ByteLength } from "./runtime/text.ts";
import { isRecord, isAbortSignal } from "./runtime/guards.ts";

const MAX_ADAPTER_ID_LENGTH = 128;
const MAX_ADAPTER_LABEL_LENGTH = 256;
const MAX_EDITOR_CONTENT_BYTES = 4 * 1024 * 1024;
const DEFAULT_EDITOR_CONTENT_BYTES = 1024 * 1024;
// The longest delay a timer takes.
const MAX_EDITOR_TIMEOUT_MS = 2_147_483_647;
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
}

export function readEditorHandoffOptions(
  value: unknown,
  defaultTimeoutMs: number | undefined,
): SytuiAdapterResult<SytuiExternalEditorHandoffOptions> {
  try {
    if (!isRecord(value)) return malformed("editor handoff options");
    const signal = value.signal;
    if (signal !== undefined && !isAbortSignal(signal)) return malformed("editor handoff signal");
    const requested = value.timeoutMs ?? defaultTimeoutMs;
    const timeout = requested === undefined ? null : readEditorTimeout(requested);
    if (timeout !== null && !timeout.ok) return timeout;
    return success(
      Object.freeze({
        ...(signal === undefined ? {} : { signal }),
        ...(timeout === null ? {} : { timeoutMs: timeout.value }),
      }),
    );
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
      bytes: content === null ? 0 : utf8ByteLength(content),
      content,
      error:
        checkedCompletion.value.error === undefined
          ? null
          : toPublicError(
              "SYTUI_EDITOR_HANDOFF_FAILED",
              withCauseText("sytui external editor handoff failed", checkedCompletion.value.error),
              "repair the caller-owned editor bridge and retry",
              checkedCompletion.value.error,
            ),
      filePath: request.filePath,
      outcome: checkedCompletion.value.outcome,
      requestId: request.requestId,
    }),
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
      !isBoundedText(value.filePath, MAX_ADAPTER_LABEL_LENGTH) ||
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

/** A headline that carries the cause's message, so the reader sees what actually went wrong. */
export function withCauseText(headline: string, cause: unknown): string {
  const reason = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
  return reason === "" ? headline : `${headline}: ${reason}`;
}

export function adapterFailure<Value = never>(
  code: string,
  message: string,
  remedy: string,
  cause?: unknown,
): SytuiAdapterResult<Value> {
  return Object.freeze({ ok: false as const, error: toPublicError(code, message, remedy, cause) });
}

function malformed<Value>(subject: string): SytuiAdapterResult<Value> {
  return adapterFailure(
    "SYTUI_ADAPTER_INPUT_INVALID",
    `sytui ${subject} is malformed`,
    `provide a complete bounded ${subject}`,
  );
}

export function isSafeIdentifier(value: unknown): value is string {
  return isBoundedText(value, MAX_ADAPTER_ID_LENGTH);
}

function isBoundedText(value: unknown, maxLength: number): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maxLength &&
    isSafeText(value, false)
  );
}

function isSafeContent(value: unknown, maxBytes: number): value is string {
  return typeof value === "string" && isSafeText(value, true) && utf8ByteLength(value) <= maxBytes;
}

function isSafeText(value: string, allowWhitespace: boolean): boolean {
  if (!value.isWellFormed()) return false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 0x1b || code === 0x7f || (code >= 0x80 && code <= 0x9f)) return false;
    const whitespace = code === 0x09 || code === 0x0a || code === 0x0d;
    if (code <= 0x1f && !(allowWhitespace && whitespace)) return false;
  }
  return true;
}
