import { parseArgs, type ParseArgsOptionsConfig } from "node:util";
import { unreachable } from "../runtime/unreachable.ts";
import {
  CONSOLE_LIMITS,
  CONSOLE_VERSION,
  type ConsoleLevel,
  type ConsoleRequest,
  type ConsoleSource,
} from "./schema.ts";
import { MOST_ELEMENTS } from "./server-request.ts";

export type ConsoleCommand = "apps" | "console" | "inspect" | "screen" | "frames";

/** A wrong flag, in words for who typed it. */
export class CommandUsageError extends Error {
  override readonly name = "CommandUsageError";
}

export interface ParsedCommand {
  readonly help: boolean;
  readonly json: boolean;
  readonly app: string | null;
  /** Null for `apps`, which asks none of them. */
  readonly request: ConsoleRequest | null;
  readonly svg: string | null;
  readonly force: boolean;
}

const COMMON = `  --app <pid|name>   which app, when several run
  --json             one JSON object per line
  --help             this text
`;

export const HELP: Readonly<Record<ConsoleCommand, string>> = {
  apps: `usage: sytui apps [--json]
  The running apps with their console on: started by sytui dev, or with SYTUI_CONSOLE=1.
`,
  console: `usage: sytui console [options]
  What a running app printed, and SyTUI's own warnings.
  --follow           keep printing until the app ends
  --since <when>     only newer records: 10s, 5m, 2h, or a time such as 2027-01-31T12:00:00Z
  --level <level>    this level and worse: error, warn, info, debug or trace (default trace)
  --source <source>  app (console.log and its like), stdout, stderr or sytui
  --limit <n>        the newest n, at most ${CONSOLE_LIMITS.records} (default 200)
${COMMON}  What a password field holds is taken out as well as it can be: an earlier, shortened or changed copy stays.
`,
  inspect: `usage: sytui inspect [one selector] [options]
  The elements of a running app, with their boxes in cells from the top left corner.
  --id <id>          the element with this id
  --testid <id>      elements with this data-testid
  --role <role>      elements with this role; --name <name> narrows it
  --text <text>      elements with this text
  --at <column,row>  the element at this cell, counted from 0,0
  --styles           each style value and the class it comes from, and the classes that do not apply
  --limit <n>        at most n elements (default 500); a larger number holds the app up longer
${COMMON}`,
  screen: `usage: sytui screen [options]
  What a running app shows, one line per row.
  --svg <file>       also write a picture of it; fonts differ from the terminal's
  --force            replace the file when it is there
${COMMON}`,
  frames: `usage: sytui frames [options]
  The newest frames with their cause and times, the resizes, and input that waits.
  TIME is when the app was done with a frame and the engine began to draw it. JS MS is the time
  before it, from the cause on: handlers, rendering and any wait between them. TOTAL MS is from the
  cause to the finished drawing. The cause is the first input that asked for the frame, with the
  TARGET it went to, or state: a timer, or state that is set after a handler waited.
  --limit <n>        the newest n, at most ${CONSOLE_LIMITS.frames} (default 20)
${COMMON}`,
};

const TEXT = { type: "string" } as const;
const SWITCH = { type: "boolean" } as const;

const EVERY = { json: SWITCH, help: { type: "boolean", short: "h" } } as const;

const FLAGS: Readonly<Record<ConsoleCommand, ParseArgsOptionsConfig>> = {
  apps: EVERY,
  console: {
    ...EVERY,
    app: TEXT,
    follow: SWITCH,
    since: TEXT,
    level: TEXT,
    source: TEXT,
    limit: TEXT,
  },
  inspect: {
    ...EVERY,
    app: TEXT,
    id: TEXT,
    testid: TEXT,
    role: TEXT,
    name: TEXT,
    text: TEXT,
    at: TEXT,
    styles: SWITCH,
    limit: TEXT,
  },
  screen: { ...EVERY, app: TEXT, svg: TEXT, force: SWITCH },
  frames: { ...EVERY, app: TEXT, limit: TEXT },
};

/** The flags as typed: a text, `true` for a switch, null when it was not given. */
type Given = (flag: string) => string | null;

export function parseCommand(
  command: ConsoleCommand,
  arguments_: readonly string[],
  now: Date,
): ParsedCommand {
  let values: Readonly<Record<string, unknown>>;
  try {
    ({ values } = parseArgs({ args: [...arguments_], options: FLAGS[command], strict: true }));
  } catch (cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new CommandUsageError(message, { cause });
  }
  const given: Given = (flag) => {
    const value = values[flag];
    return typeof value === "string" ? value : null;
  };
  const on = (flag: string): boolean => values[flag] === true;
  const common = {
    help: on("help"),
    json: on("json"),
    app: given("app"),
    svg: given("svg"),
    force: on("force"),
  };
  if (common.help) return { ...common, request: null };
  if (common.force && common.svg === null) throw new CommandUsageError("--force needs --svg");
  const request = requestOf(command, given, on, now);
  if (Buffer.byteLength(JSON.stringify(request)) > CONSOLE_LIMITS.requestBytes) {
    throw new CommandUsageError(
      `what to look for is too long: a request has at most ${CONSOLE_LIMITS.requestBytes} bytes`,
    );
  }
  return { ...common, request };
}

function requestOf(
  command: ConsoleCommand,
  given: Given,
  on: (flag: string) => boolean,
  now: Date,
): ConsoleRequest | null {
  const v = CONSOLE_VERSION;
  switch (command) {
    case "apps":
      return null;
    case "console":
      return {
        v,
        kind: "console",
        follow: on("follow"),
        since: sinceOf(given("since"), now),
        level: choice<ConsoleLevel>("level", given("level"), LEVELS) ?? "trace",
        source: choice<ConsoleSource>("source", given("source"), SOURCES),
        limit: limitOf(given("limit"), 200, CONSOLE_LIMITS.records),
      };
    case "inspect":
      return { v, ...selectorOf(given), styles: on("styles"), kind: "elements" };
    case "screen":
      return { v, kind: "screen", svg: given("svg") !== null };
    case "frames":
      return { v, kind: "frames", limit: limitOf(given("limit"), 20, CONSOLE_LIMITS.frames) };
    default:
      return unreachable(command);
  }
}

const LEVELS = ["error", "warn", "info", "debug", "trace"] as const;
const SOURCES = ["app", "stdout", "stderr", "sytui"] as const;

function choice<Value extends string>(
  flag: string,
  value: string | null,
  allowed: readonly Value[],
): Value | null {
  if (value === null) return null;
  const found = allowed.find((one) => one === value);
  if (found === undefined) {
    throw new CommandUsageError(`--${flag} is one of ${allowed.join(", ")}`);
  }
  return found;
}

function limitOf(value: string | null, usual: number, most: number): number {
  if (value === null) return usual;
  const limit = /^\d{1,9}$/u.test(value) ? Number(value) : 0;
  if (limit < 1 || limit > most) {
    throw new CommandUsageError(`--limit is a whole number from 1 to ${most}`);
  }
  return limit;
}

const UNITS = { s: 1000, m: 60_000, h: 3_600_000 } as const;

function sinceOf(value: string | null, now: Date): string | null {
  if (value === null) return null;
  const [, amount = "", unit = ""] = /^(\d{1,9})([smh])$/u.exec(value) ?? [];
  const at =
    unit === "s" || unit === "m" || unit === "h"
      ? now.getTime() - Number(amount) * UNITS[unit]
      : /^\d{4}-\d\d-\d\d/u.test(value)
        ? Date.parse(value)
        : Number.NaN;
  const since = new Date(at);
  if (
    Number.isNaN(since.getTime()) ||
    since.getUTCFullYear() > 9999 ||
    since.getUTCFullYear() < 0
  ) {
    throw new CommandUsageError("--since is 10s, 5m, 2h or a time such as 2027-01-31T12:00:00Z");
  }
  return since.toISOString();
}

function selectorOf(given: Given) {
  const at = given("at");
  const selectors = {
    id: given("id"),
    testId: given("testid"),
    role: given("role"),
    text: given("text"),
    at: at === null ? null : cellOf(at),
  };
  if (Object.values(selectors).filter((one) => one !== null).length > 1) {
    throw new CommandUsageError("use one of --id, --testid, --role, --text and --at");
  }
  const name = given("name");
  if (name !== null && selectors.role === null) {
    throw new CommandUsageError("--name needs --role");
  }
  return { ...selectors, name, limit: limitOf(given("limit"), 500, MOST_ELEMENTS) };
}

function cellOf(value: string): { readonly column: number; readonly row: number } {
  const [, column, row] = /^(\d{1,6}),(\d{1,6})$/u.exec(value) ?? [];
  if (column === undefined || row === undefined) {
    throw new CommandUsageError("--at is a column and a row, such as 10,4");
  }
  return { column: Number(column), row: Number(row) };
}
