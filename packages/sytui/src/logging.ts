import { appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sanitizeSytuiReceiptText } from "./core/index.ts";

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
  const setting = process.env.SYTUI_LOG;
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

/** The SYTUI_LOG file, or the per-process default beside it. */
export function logFilePath(): string {
  const setting = process.env.SYTUI_LOG ?? "";
  const separator = setting.indexOf(",file=");
  return (
    (separator < 0 ? "" : setting.slice(separator + 6)) ||
    join(tmpdir(), `sytui-${process.pid}.jsonl`)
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
    appendFileSync(
      file,
      `${JSON.stringify({ timestamp: new Date().toISOString(), level, event, ...safeFields })}\n`,
      { mode: 0o600 },
    );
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
