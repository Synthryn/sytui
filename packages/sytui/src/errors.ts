import { sanitizeSytuiReceiptText } from "./core/diagnostic-text.ts";

const MAX_ERROR_TEXT_LENGTH = 256;
const MAX_ERROR_CODE_LENGTH = 80;
const MAX_ERROR_NAME_LENGTH = 128;
const DEFAULT_ERROR_REMEDY = "review the application error and try again";
const UNKNOWN_ERROR_CODE = "SYTUI_UNKNOWN_ERROR";
const OWNED_PUBLIC_ERRORS = new WeakSet<object>();

/** The serializable error shape exposed by the SyTUI facade. */
export interface SytuiError {
  readonly code: string;
  readonly message: string;
  readonly remedy: string;
  /** A bounded, redacted description of the originating failure when known. */
  readonly cause?: string;
  readonly redacted: true;
}

/** Options for constructing a public application error. */
export interface SytuiAppErrorOptions {
  readonly code: string;
  readonly message: string;
  readonly remedy?: string;
  /** A failure description that is sanitized before it crosses the facade. */
  readonly cause?: unknown;
}

/**
 * A bounded, credential-redacted error owned by the public facade.
 *
 * Host-specific errors and their diagnostic context are implementation
 * details. When a cause is supplied, only a bounded diagnostic string crosses
 * the facade; the original object is never retained.
 */
export class SytuiAppError extends Error implements SytuiError {
  readonly code: string;
  readonly remedy: string;
  override readonly cause?: string;
  readonly redacted = true as const;

  constructor(options: SytuiAppErrorOptions);
  constructor(code: string, message: string, remedy?: string, cause?: unknown);
  constructor(
    optionsOrCode: SytuiAppErrorOptions | string,
    message?: string,
    remedy?: string,
    _cause?: unknown,
  ) {
    let code: unknown;
    let rawMessage: unknown;
    let rawRemedy: unknown;
    let rawCause: unknown;
    if (typeof optionsOrCode === "string") {
      code = optionsOrCode;
      rawMessage = message ?? "";
      rawRemedy = remedy;
      rawCause = _cause;
    } else {
      try {
        code = optionsOrCode.code;
        rawMessage = optionsOrCode.message;
        rawRemedy = optionsOrCode.remedy;
        rawCause = optionsOrCode.cause;
      } catch {
        code = undefined;
        rawMessage = undefined;
        rawRemedy = undefined;
        rawCause = undefined;
      }
    }
    const safeCode = sanitizeCode(code);
    const safeMessage = sanitizeDiagnostic(rawMessage, "unexpected application failure");
    const safeRemedy = sanitizeDiagnostic(rawRemedy ?? DEFAULT_ERROR_REMEDY, DEFAULT_ERROR_REMEDY);
    const safeCause =
      rawCause === undefined ? undefined : sanitizeCause(rawCause, "unknown failure cause");
    super(safeMessage);
    this.name = "SytuiAppError";
    this.code = safeCode;
    this.remedy = safeRemedy;
    OWNED_PUBLIC_ERRORS.add(this);
    if (safeCause !== undefined)
      this.stack = `${this.stack ?? `${this.name}: ${safeMessage}`}\nCaused by: ${safeCause}`;
    if (safeCause !== undefined) {
      Object.defineProperty(this, "cause", {
        configurable: false,
        enumerable: true,
        value: safeCause,
        writable: false,
      });
    }
    Object.freeze(this);
  }

  /** Return the stable public shape instead of Error's empty JSON object. */
  toJSON(): SytuiError {
    return Object.freeze({
      code: this.code,
      message: this.message,
      remedy: this.remedy,
      ...(this.cause === undefined ? {} : { cause: this.cause }),
      redacted: true as const,
    });
  }
}

/** Identify an error constructed by this package rather than a forged shape. */
export function isOwnedSytuiAppError(value: unknown): value is SytuiAppError {
  return isRecord(value) && OWNED_PUBLIC_ERRORS.has(value);
}

/** Identify a public SyTUI error, including its serialized form. */
export function isSytuiError(value: unknown): value is SytuiError {
  return readSytuiError(value) !== null;
}

/** Format a public or unknown failure without leaking raw diagnostics. */
export function formatSytuiError(value: unknown): string {
  if (isOwnedSytuiAppError(value)) {
    return formatParts(value.code, value.message, value.remedy);
  }
  return formatParts(UNKNOWN_ERROR_CODE, "unexpected application failure", DEFAULT_ERROR_REMEDY);
}

/** Read and validate the complete public shape as one snapshot. */
function readSytuiError(value: unknown): SytuiError | null {
  if (!isRecord(value)) return null;
  try {
    // A serialized error owns every required field. Accepting inherited marker
    // fields lets an unrelated prototype masquerade as a public error.
    if (
      !Object.hasOwn(value, "redacted") ||
      !Object.hasOwn(value, "code") ||
      !Object.hasOwn(value, "message") ||
      !Object.hasOwn(value, "remedy")
    ) {
      return null;
    }
    const code = value.code;
    const message = value.message;
    const remedy = value.remedy;
    const cause = Object.hasOwn(value, "cause") ? value.cause : undefined;
    if (
      value.redacted !== true ||
      !isSafeCode(code) ||
      !isSafeDiagnostic(message) ||
      !isSafeDiagnostic(remedy) ||
      (cause !== undefined &&
        (typeof cause !== "string" || sanitizeSytuiReceiptText(cause, 65_536) !== cause))
    ) {
      return null;
    }
    return Object.freeze({
      code,
      message,
      remedy,
      ...(cause === undefined ? {} : { cause }),
      redacted: true as const,
    });
  } catch {
    // Host objects can expose throwing getters. Treat an unreadable shape as
    // unknown rather than allowing a raw diagnostic through a formatter.
    return null;
  }
}

function formatParts(code: string, message: string, remedy: string): string {
  return `${code}: ${message} — ${remedy}`;
}

function sanitizeCode(value: unknown): string {
  return isSafeCode(value) ? value : "SYTUI_APP_FAILURE";
}

function isSafeCode(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_ERROR_CODE_LENGTH &&
    /^[A-Za-z][A-Za-z0-9_.-]*$/u.test(value) &&
    sanitizeSytuiReceiptText(value, MAX_ERROR_CODE_LENGTH) === value
  );
}

function isBoundedText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_ERROR_TEXT_LENGTH;
}

function isSafeDiagnostic(value: unknown): value is string {
  return isBoundedText(value) && sanitizeDiagnostic(value, "") === value;
}

function sanitizeDiagnostic(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  if (value.length > MAX_ERROR_TEXT_LENGTH) return `<text:length=${value.length}>`;
  const sanitized = sanitizeSytuiReceiptText(value, MAX_ERROR_TEXT_LENGTH)
    .replace(/\s+/gu, " ")
    .trim();
  if (sanitized.length === 0) return fallback;
  return sanitized;
}

function sanitizeCause(value: unknown, fallback: string): string {
  if (typeof value === "string") return sanitizeSytuiReceiptText(value, 65_536);
  try {
    if (value instanceof Error)
      return sanitizeSytuiReceiptText(value.stack ?? value.message, 65_536);
    // Only an own message is provenance we can safely attribute to a plain
    // diagnostic record. Inherited values can be supplied by an unrelated
    // prototype and may execute surprising accessors while crossing the
    // public boundary.
    if (isRecord(value) && Object.hasOwn(value, "message")) {
      return sanitizeDiagnostic(value.message, fallback);
    }
  } catch {
    return fallback;
  }
  return fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** A bounded ASCII error name read without running accessors; a hostile or unnamed value is "Error". */
export function safeErrorName(cause: unknown): string {
  if (cause === null) return "null";
  if (typeof cause !== "object" && typeof cause !== "function") return typeof cause;
  let current: object | null = cause;
  for (let depth = 0; depth < 8 && current !== null; depth += 1) {
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(current, "name");
    } catch {
      return "Error";
    }
    if (descriptor !== undefined) {
      if ("value" in descriptor && typeof descriptor.value === "string") {
        return boundedErrorName(descriptor.value);
      }
      if (descriptor.get !== undefined || descriptor.set !== undefined) return "Error";
    }
    try {
      current = Reflect.getPrototypeOf(current);
    } catch {
      return "Error";
    }
  }
  return "Error";
}

function boundedErrorName(value: string): string {
  if (value.length === 0 || value.length > MAX_ERROR_NAME_LENGTH) return "Error";
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    const asciiWord =
      (code >= 0x30 && code <= 0x39) ||
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a) ||
      code === 0x2e ||
      code === 0x2d ||
      code === 0x5f;
    if (!asciiWord) return "Error";
  }
  return value;
}
