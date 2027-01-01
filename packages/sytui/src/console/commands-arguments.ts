import { parseArgs, type ParseArgsOptionsConfig } from "node:util";
import { unreachable } from "../runtime/unreachable.ts";
import {
  CONSOLE_LIMITS,
  CONSOLE_VERSION,
  type ConsoleLevel,
  type ConsoleRequest,
  type ConsoleSource,
} from "./schema.ts";

export type ConsoleCommand = "apps" | "console";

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
  };
  if (common.help) return { ...common, request: null };
  return { ...common, request: requestOf(command, given, on, now) };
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
