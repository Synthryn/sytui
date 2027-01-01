import { environmentValue } from "../env/env.ts";
import { ask, ConsoleClientError } from "./client.ts";
import {
  CommandUsageError,
  HELP,
  parseCommand,
  type ConsoleCommand,
  type ParsedCommand,
} from "./commands-arguments.ts";
import { ConsoleFolderError, consolePlace, findApps, type ConsolePlace } from "./folder.ts";
import { REAL_CLOCK, type ConsoleClock } from "./log-clock.ts";
import { painter, printApps, printConsole } from "./print.ts";
import {
  CONSOLE_LIMITS,
  type AnswerRecord,
  type AppRecord,
  type ConsoleRequest,
} from "./schema.ts";

/** What the commands end with. */
const EXIT = Object.freeze({
  done: 0,
  usage: 2,
  noApp: 3,
  severalApps: 4,
  unreachable: 5,
});

/** What a command reads and where it writes. */
export interface CommandSystem {
  /** Resolves once the reader of the output took it. */
  readonly write: (text: string) => Promise<void>;
  /** For people: never a part of the result. */
  readonly note: (text: string) => void;
  readonly colors: boolean;
  readonly place: () => ConsolePlace;
  readonly clock: ConsoleClock;
  readonly timeoutMs: number;
}

/** A command that ends here, with what it says and its exit code. */
class CommandEnd extends Error {
  override readonly name = "CommandEnd";
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

/** Runs one command on this process's own streams. */
export function runCommand(
  command: ConsoleCommand,
  arguments_: readonly string[],
): Promise<number> {
  const { stdout, stderr } = process;
  // `sytui console | head` closes the pipe once it has enough: that is no failure.
  stdout.on("error", (cause: NodeJS.ErrnoException) => {
    if (cause.code === "EPIPE") process.exit(EXIT.done);
    throw cause;
  });
  return executeCommand(command, arguments_, {
    write: (text) => new Promise((resolve) => void stdout.write(text, () => resolve())),
    note: (text) => void stderr.write(text),
    colors: stdout.isTTY && (environmentValue("NO_COLOR") ?? "") === "",
    place: consolePlace,
    clock: REAL_CLOCK,
    timeoutMs: CONSOLE_LIMITS.answerTimeoutMs,
  });
}

/** Resolves with the exit code. */
export async function executeCommand(
  command: ConsoleCommand,
  arguments_: readonly string[],
  system: CommandSystem,
): Promise<number> {
  const say = (text: string): void => system.note(`sytui ${command}: ${text}\n`);
  try {
    const parsed = parseCommand(command, arguments_, system.clock.now());
    if (parsed.help) {
      await system.write(HELP[command]);
      return EXIT.done;
    }
    const place = system.place();
    const apps = await findApps(place);
    if (parsed.request === null) return await listApps(apps, parsed.json, system);
    const { pid } = chooseApp(apps, parsed.app);
    return await show(pid, parsed.request, parsed, place, system, say);
  } catch (cause: unknown) {
    if (cause instanceof CommandEnd) {
      say(cause.message);
      return cause.code;
    }
    if (cause instanceof CommandUsageError) {
      say(`${cause.message}\n${HELP[command].trimEnd()}`);
      return EXIT.usage;
    }
    if (cause instanceof ConsoleClientError || cause instanceof ConsoleFolderError) {
      say(cause.message);
      return EXIT.unreachable;
    }
    throw cause;
  }
}

const NO_APP =
  "no running app has its console on: start it with sytui dev, or with SYTUI_CONSOLE=1";

async function listApps(
  apps: readonly AppRecord[],
  json: boolean,
  system: CommandSystem,
): Promise<number> {
  if (apps.length === 0) throw new CommandEnd(EXIT.noApp, NO_APP);
  await system.write(json ? apps.map(jsonLine).join("") : printApps(apps));
  return EXIT.done;
}

function chooseApp(apps: readonly AppRecord[], wanted: string | null): AppRecord {
  const byPid = apps.filter((app) => String(app.pid) === wanted);
  const named =
    wanted === null ? apps : byPid.length > 0 ? byPid : apps.filter((app) => app.app === wanted);
  const [first, second] = named;
  if (first === undefined) {
    throw new CommandEnd(
      EXIT.noApp,
      apps.length === 0
        ? NO_APP
        : `no such app among those that run:\n${printApps(apps).trimEnd()}`,
    );
  }
  if (second !== undefined) {
    throw new CommandEnd(
      EXIT.severalApps,
      `several apps run, name one with --app <pid|name>:\n${printApps(named).trimEnd()}`,
    );
  }
  return first;
}

function jsonLine(record: AnswerRecord | AppRecord): string {
  return `${JSON.stringify(record)}\n`;
}

async function show(
  pid: number,
  request: ConsoleRequest,
  { json }: ParsedCommand,
  place: ConsolePlace,
  system: CommandSystem,
  say: (text: string) => void,
): Promise<number> {
  const paint = painter(system.colors);
  let printed = 0;
  for await (const record of ask(pid, request, { ...system, place })) {
    if (record.type !== "hello") printed += 1;
    if (json) {
      await system.write(jsonLine(record));
    } else if (record.type === "console") {
      await system.write(printConsole(record, paint));
    } else if (record.type === "dropped") {
      await system.write(paint("dim", `(${record.count} records left out: read too slowly)\n`));
    }
  }
  if (printed === 0) say("nothing printed yet");
  return EXIT.done;
}
