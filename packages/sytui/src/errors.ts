import { sanitizeSytuiReceiptText } from "./core/diagnostic-text.ts";
import { isRecord } from "./runtime/guards.ts";

const MAX_ERROR_TEXT_LENGTH = 256;
/** How much of a text is searched for credentials before it is cut. */
const MAX_REDACTED_TEXT_LENGTH = 65_536;
const MAX_ERROR_CODE_LENGTH = 80;
const DEFAULT_ERROR_REMEDY = "review the application error and try again";
const UNKNOWN_ERROR_CODE = "SYTUI_UNKNOWN_ERROR";
const UNKNOWN_ERROR_MESSAGE = "unexpected application failure";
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
    cause?: unknown,
  ) {
    let code: unknown;
    let rawMessage: unknown;
    let rawRemedy: unknown;
    let rawCause: unknown;
    if (typeof optionsOrCode === "string") {
      code = optionsOrCode;
      rawMessage = message ?? "";
      rawRemedy = remedy;
      rawCause = cause;
    } else {
      try {
        code = optionsOrCode.code;
        rawMessage = optionsOrCode.message;
        rawRemedy = optionsOrCode.remedy;
        rawCause = optionsOrCode.cause;
      } catch {
        // Throwing accessors make the options unreadable; fall through to the defaults.
        code = undefined;
        rawMessage = undefined;
        rawRemedy = undefined;
        rawCause = undefined;
      }
    }
    const safeCode = sanitizeCode(code);
    const safeMessage = sanitizeDiagnostic(rawMessage, UNKNOWN_ERROR_MESSAGE);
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
  if (!isOwnedSytuiAppError(value)) {
    return formatParts(UNKNOWN_ERROR_CODE, foreignMessage(value), DEFAULT_ERROR_REMEDY);
  }
  const line = formatParts(value.code, value.message, value.remedy);
  const cause = sanitizeDiagnostic(value.cause?.split("\n", 1)[0], "");
  // A cause that only repeats the message would print the same sentence twice.
  return cause.includes(value.message) || cause === "" ? line : `${line}\nCaused by: ${cause}`;
}

function foreignMessage(value: unknown): string {
  try {
    if (value instanceof Error) return sanitizeDiagnostic(value.message, UNKNOWN_ERROR_MESSAGE);
  } catch {
    // A hostile error whose message throws is reported with the fallback text.
  }
  return UNKNOWN_ERROR_MESSAGE;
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
        (typeof cause !== "string" ||
          sanitizeSytuiReceiptText(cause, MAX_REDACTED_TEXT_LENGTH) !== cause))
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

function isBoundedErrorText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_ERROR_TEXT_LENGTH + 1;
}

function isSafeDiagnostic(value: unknown): value is string {
  return isBoundedErrorText(value) && sanitizeDiagnostic(value, "") === value;
}

function sanitizeDiagnostic(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  // Redact before cutting: half a credential no longer looks like one and would be shown.
  const sanitized = sanitizeSytuiReceiptText(
    value.slice(0, MAX_REDACTED_TEXT_LENGTH),
    MAX_REDACTED_TEXT_LENGTH,
  )
    .replace(/\s+/gu, " ")
    .trim();
  if (sanitized.length === 0) return fallback;
  if (sanitized.length <= MAX_ERROR_TEXT_LENGTH && value.length <= MAX_REDACTED_TEXT_LENGTH)
    return sanitized;
  // Not between the two halves of a surrogate pair.
  return `${sanitized.slice(0, MAX_ERROR_TEXT_LENGTH).replace(/[\uD800-\uDBFF]$/u, "")}…`;
}

function sanitizeCause(value: unknown, fallback: string): string {
  if (typeof value === "string") return sanitizeSytuiReceiptText(value, MAX_REDACTED_TEXT_LENGTH);
  try {
    if (value instanceof Error)
      return sanitizeSytuiReceiptText(value.stack ?? value.message, MAX_REDACTED_TEXT_LENGTH);
    // Only an own message is provenance we can safely attribute to a plain
    // diagnostic record. Inherited values can be supplied by an unrelated
    // prototype and may execute surprising accessors while crossing the
    // public boundary.
    if (isRecord(value) && Object.hasOwn(value, "message")) {
      return sanitizeDiagnostic(value.message, fallback);
    }
  } catch {
    // A hostile error whose message throws is reported with the fallback text.
    return fallback;
  }
  return fallback;
}
