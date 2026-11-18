import { closeSync, constants, mkdirSync, openSync, writeSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { sanitizeSytuiReceiptText } from "./core/diagnostic-text.ts";
import { environmentValue, logSetting } from "./env/env.ts";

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

/**
 * The directory of the default log file: the user's own state directory, never the shared temp
 * directory, where another user could plant the file name. `null` without a home directory.
 * The native logger resolves the same directory from the same inputs.
 */
export function defaultLogDirectory(
  stateHome: string | undefined,
  home: string,
  platform: string,
): string | null {
  if (stateHome !== undefined && stateHome !== "") return join(stateHome, "sytui");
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
    );
    preparedDirectory = null;
    if (directory !== null) {
      try {
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        preparedDirectory = directory;
      } catch {
        // A home that cannot hold the directory (a read-only container) falls back to the temp directory.
        preparedDirectory = null;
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

export interface LogRecord {
  readonly level: LogLevel;
  readonly event: string;
  readonly fields: Readonly<Record<string, LogValue>>;
  /** ISO timestamp taken when the record was produced; defaults to the time of the write. */
  readonly at?: string;
}

/** Append one JSONL record to `file` regardless of the log level (the caller already decided). */
export function appendLogRecord(
  file: string,
  level: LogLevel,
  event: string,
  fields: Readonly<Record<string, LogValue>>,
): Error | null {
  return appendLogRecords(file, [{ level, event, fields }]);
}

/** Append several records with one open and one write, for callers that batch per-frame output. */
export function appendLogRecords(file: string, records: readonly LogRecord[]): Error | null {
  try {
    const written = new Date().toISOString();
    // Callers supply diagnostic metadata only, never terminal input or application values.
    const lines = records
      .map(({ level, event, fields, at = written }) => {
        const safeFields = Object.fromEntries(
          Object.entries(fields).map(([key, value]) => [key, sanitizeLogValue(value)]),
        );
        return `${JSON.stringify({ timestamp: at, level, event, ...safeFields })}\n`;
      })
      .join("");
    // A link at the path is refused: the record must not land in a file someone else chose.
    const descriptor = openSync(
      file,
      constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      writeSync(descriptor, lines);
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
