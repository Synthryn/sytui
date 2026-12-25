import { closeSync, constants, mkdirSync, openSync, writeSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { sanitizeSytuiReceiptText } from "./diagnostic-text.ts";
import { environmentValue, logSetting } from "../env/env.ts";
import { isNativeError } from "../runtime/native-safe.ts";
import { safeErrorName } from "../runtime/text.ts";

export type LogLevel = "error" | "warn" | "info" | "debug" | "trace";
/** A JSON value a log record may carry; strings are sanitized at any depth. */
export type LogValue =
  | string
  | number
  | boolean
  | null
  | readonly LogValue[]
  | { readonly [key: string]: LogValue };
const LEVELS: Readonly<Record<LogLevel, number>> = {
  error: 0,
  warn: 1,
  info: 2,
  debug: 3,
  trace: 4,
};

/** SYTUI_LOG=<level>[,file=<path>]; diagnostic I/O failures never interrupt a session. */
export function logEvent(
  level: LogLevel,
  event: string,
  fields: Readonly<Record<string, LogValue>> = {},
): Error | null {
  const setting = logSetting();
  if (setting === undefined || setting === "" || setting === "off") return null;
  try {
    const separator = setting.indexOf(",file=");
    const threshold = separator < 0 ? setting : setting.slice(0, separator);
    if (!isLogLevel(threshold)) return new TypeError(`invalid SYTUI_LOG level: ${threshold}`);
    if (LEVELS[level] > LEVELS[threshold]) return null;
    return appendLogRecord(logFilePath(), level, event, fields);
  } catch (cause: unknown) {
    return cause instanceof Error ? cause : new Error("diagnostic log write failed");
  }
}

/** Records a failure the caller degrades past (a fallback was used instead): the error name and own message, never accessors. */
export function logSuppressedFailure(event: string, error: unknown): void {
  const message = isNativeError(error)
    ? (Object.getOwnPropertyDescriptor(error, "message")?.value as unknown)
    : undefined;
  logEvent("warn", event, {
    error: safeErrorName(error),
    message: typeof message === "string" ? message : "",
  });
}

/**
 * The directory of the default log file: the user's own state directory, never the shared temp
 * directory, where another user could plant the file name. `null` without a home directory.
 * The native logger resolves the same directory from the same inputs.
 */
export function defaultLogDirectory(
  stateHome: string | undefined,
  home: string,
  platform: string,
  localAppData?: string,
): string | null {
  if (stateHome !== undefined && stateHome !== "") return join(stateHome, "sytui");
  if (platform === "win32" && localAppData !== undefined && localAppData !== "") {
    return join(localAppData, "sytui", "logs");
  }
  if (home === "") return null;
  return platform === "darwin"
    ? join(home, "Library", "Logs", "sytui")
    : join(home, ".local", "state", "sytui");
}

let preparedDirectory: string | null | undefined;

function preparedLogDirectory(): string {
  if (preparedDirectory === undefined) {
    const directory = defaultLogDirectory(
      environmentValue("XDG_STATE_HOME"),
      homedir(),
      process.platform,
      environmentValue("LOCALAPPDATA"),
    );
    preparedDirectory = null;
    if (directory !== null) {
      try {
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        preparedDirectory = directory;
      } catch {
        // A read-only home (containers) falls back to the temp directory.
      }
    }
  }
  return preparedDirectory ?? tmpdir();
}

/** The SYTUI_LOG file, or the per-process default in the user's state directory. */
export function logFilePath(): string {
  const setting = logSetting() ?? "";
  const separator = setting.indexOf(",file=");
  return (
    (separator < 0 ? "" : setting.slice(separator + 6)) ||
    join(preparedLogDirectory(), `sytui-${process.pid}.jsonl`)
  );
}

/** Append one JSONL record to `file` regardless of the log level (the caller already decided). */
export function appendLogRecord(
  file: string,
  level: LogLevel,
  event: string,
  fields: Readonly<Record<string, LogValue>>,
): Error | null {
  try {
    // Callers supply diagnostic metadata only, never terminal input or application values.
    const safeFields = Object.fromEntries(
      Object.entries(fields).map(([key, value]) => [key, sanitizeLogValue(value)]),
    );
    // A link at the path is refused: the record must not land in a file someone else chose.
    const descriptor = openSync(
      file,
      constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      writeSync(
        descriptor,
        `${JSON.stringify({ timestamp: new Date().toISOString(), level, event, ...safeFields })}\n`,
      );
    } finally {
      closeSync(descriptor);
    }
    return null;
  } catch (cause: unknown) {
    return cause instanceof Error ? cause : new Error("diagnostic log write failed");
  }
}

function sanitizeLogValue(value: LogValue): LogValue {
  if (typeof value === "string") return sanitizeSytuiReceiptText(value, 65_536);
  if (Array.isArray(value)) return value.map(sanitizeLogValue);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, sanitizeLogValue(entry)]),
    );
  }
  return value;
}

function isLogLevel(value: string): value is LogLevel {
  return Object.hasOwn(LEVELS, value);
}
