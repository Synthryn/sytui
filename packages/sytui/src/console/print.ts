import type { AppRecord, ConsoleLevel, ConsoleRecord } from "./schema.ts";

/** Wraps text in a style; gives it back as it is where colours are off. */
export type Paint = (style: "dim" | "red" | "yellow", text: string) => string;

const STYLES = { dim: 2, red: 31, yellow: 33 } as const;

export function painter(colors: boolean): Paint {
  return colors
    ? (style, text) => (text === "" ? "" : `\u001b[${STYLES[style]}m${text}\u001b[0m`)
    : (_style, text) => text;
}

const LEVEL_STYLES: Partial<Readonly<Record<ConsoleLevel, "red" | "yellow">>> = {
  error: "red",
  warn: "yellow",
};

/** On one line, so that no text of an app can look like a line of its own. */
export function inline(text: string, most = 200): string {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length > most ? `${line.slice(0, most - 1)}…` : line;
}

function table(rows: readonly (readonly string[])[]): string {
  const widths: number[] = [];
  for (const row of rows) {
    row.forEach((cell, index) => {
      widths[index] = Math.max(widths[index] ?? 0, cell.length);
    });
  }
  return rows
    .map(
      (row) =>
        `${row
          .map((cell, at) => cell.padEnd(widths[at] ?? 0))
          .join("  ")
          .trimEnd()}\n`,
    )
    .join("");
}

const two = (part: number): string => String(part).padStart(2, "0");

/** The time of day here, to the millisecond. */
function clockTime(iso: string): string {
  const at = new Date(iso);
  const ms = String(at.getMilliseconds()).padStart(3, "0");
  return `${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}.${ms}`;
}

export function printApps(apps: readonly AppRecord[]): string {
  return table([
    ["PID", "NAME", "STARTED", "FOLDER", "COMMAND"],
    ...apps.map((app) => [
      String(app.pid),
      inline(app.app, 40),
      clockTime(app.started),
      inline(app.folder),
      inline(app.command),
    ]),
  ]);
}

/** Further lines of a message are indented: only a record starts at the left edge. */
export function printConsole(record: ConsoleRecord, paint: Paint): string {
  const head = `${clockTime(record.time)}  ${record.level.padEnd(5)}  ${record.source.padEnd(6)}  `;
  const indent = " ".repeat(head.length);
  const style = LEVEL_STYLES[record.level];
  const message = `${record.message}${record.cut ? " … (cut)" : ""}`.replace(
    /[\n\u2028\u2029]/gu,
    `\n${indent}`,
  );
  const wrong = record.level === "error" || record.level === "warn" || record.level === "trace";
  const place = wrong ? (record.stack?.split("\n")[0] ?? "") : "";
  return (
    paint("dim", head) +
    (style === undefined ? message : paint(style, message)) +
    (place === "" ? "" : `\n${indent}${paint("dim", inline(place))}`) +
    "\n"
  );
}
