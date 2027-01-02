import { closeSync, constants, mkdirSync, openSync, writeSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { sanitizeSytuiReceiptText } from "./diagnostic-text.ts";
import { consoleOutput } from "./console-output.ts";
import { environmentValue, logSetting } from "../env/env.ts";
import { isNativeError } from "../runtime/native-safe.ts";
import { safeErrorName } from "../runtime/text.ts";
import { writeWithoutHanging } from "../runtime/write-all.ts";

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

/** Whether anyone takes an event of `level`, so that what costs or runs code is read only then. */
export function takesEvents(level: LogLevel): boolean {
  if (consoleOutput.current !== null) return true;
  const threshold = (logSetting() ?? "").split(",file=", 1)[0] ?? "";
  return isLogLevel(threshold) && LEVELS[level] <= LEVELS[threshold];
}

/**
 * SYTUI_LOG=<level>[,file=<path>]; diagnostic I/O failures never interrupt a session. A console
 * gets `told` in place of `fields`.
 */
export function logEvent(
  level: LogLevel,
  event: string,
  fields: Readonly<Record<string, LogValue>> = {},
  told = fields,
): Error | null {
  consoleOutput.current?.logged(level, event, told);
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

let logFailureReported = false;

/**
 * One line on stderr when the process ends, after the terminal is restored, for a log the developer
 * asked for that is missing records.
 */
function reportLogFailure(file: string, failure: Error): void {
  if (logFailureReported || (logSetting() ?? "") === "") return;
  logFailureReported = true;
  process.once("exit", () => {
    writeWithoutHanging(
      2,
      Buffer.from(
        `sytui: the log ${file} is incomplete: ${sanitizeSytuiReceiptText(failure.message, 256)}\n`,
      ),
    );
  });
}

/** Opens the requested log once at start, so a path that cannot be written is reported. */
export function checkRequestedLog(): void {
  const setting = logSetting();
  if (setting === undefined || setting === "" || setting === "off") return;
  const file = logFilePath();
  try {
    closeSync(openLog(file));
  } catch (cause: unknown) {
    reportLogFailure(file, cause instanceof Error ? cause : new Error("the file cannot be opened"));
  }
}

function openLog(file: string): number {
  // A link at the path is refused: the record must not land in a file someone else chose.
  return openSync(
    file,
    constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW,
    0o600,
  );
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
 * The directory of the default log file: the user's own state directory. `null` without a home
 * directory, and the caller then uses the shared temp directory, where links are refused.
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
    const descriptor = openLog(file);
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
    const failure = cause instanceof Error ? cause : new Error("diagnostic log write failed");
    reportLogFailure(file, failure);
    return failure;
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
