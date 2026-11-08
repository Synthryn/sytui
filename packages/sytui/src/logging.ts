import { appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sanitizeSytuiReceiptText } from "@sytui/core";

export type LogLevel = "error" | "warn" | "info" | "debug" | "trace";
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
  fields: Readonly<Record<string, string | number | boolean | null>> = {},
): Error | null {
  const setting = process.env.SYTUI_LOG;
  if (setting === undefined || setting === "" || setting === "off") return null;
  try {
    const separator = setting.indexOf(",file=");
    const threshold = separator < 0 ? setting : setting.slice(0, separator);
    if (!isLogLevel(threshold)) return new TypeError(`invalid SYTUI_LOG level: ${threshold}`);
    if (LEVELS[level] > LEVELS[threshold]) return null;
    const file =
      (separator < 0 ? "" : setting.slice(separator + 6)) ||
      join(tmpdir(), `sytui-${process.pid}.jsonl`);
    // Callers supply diagnostic metadata only, never terminal input or application values.
    const safeFields = Object.fromEntries(
      Object.entries(fields).map(([key, value]) => [
        key,
        typeof value === "string" ? sanitizeSytuiReceiptText(value, 65_536) : value,
      ]),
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

function isLogLevel(value: string): value is LogLevel {
  return Object.hasOwn(LEVELS, value);
}
