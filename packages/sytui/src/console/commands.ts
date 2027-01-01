import { randomUUID } from "node:crypto";
import { closeSync, lstatSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { environmentValue } from "../env/env.ts";
import { unreachable } from "../runtime/unreachable.ts";
import { ask, ConsoleClientError } from "./client.ts";
import { onlyDraws } from "./client-svg.ts";
import {
  CommandUsageError,
  HELP,
  parseCommand,
  type ConsoleCommand,
  type ParsedCommand,
} from "./commands-arguments.ts";
import { ConsoleFolderError, consolePlace, findApps, type ConsolePlace } from "./folder.ts";
import { REAL_CLOCK, type ConsoleClock } from "./log-clock.ts";
import {
  painter,
  printApps,
  printConsole,
  printElements,
  printFrames,
  printPress,
  printScreen,
} from "./print.ts";
import {
  CONSOLE_LIMITS,
  type AnswerRecord,
  type AppRecord,
  type ConsoleRequest,
  type ElementRecord,
} from "./schema.ts";

/** What the commands end with. */
const EXIT = Object.freeze({
  done: 0,
  nothing: 1,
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
    if (parsed.svg !== null) refuseFile(parsed.svg, parsed.force);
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
  { json, svg, force }: ParsedCommand,
  place: ConsolePlace,
  system: CommandSystem,
  say: (text: string) => void,
): Promise<number> {
  const paint = painter(system.colors);
  const records: AnswerRecord[] = [];
  let printed = 0;
  for await (const record of ask(pid, request, { ...system, place })) {
    if (record.type === "screen" && svg !== null) {
      if (record.svg === null) throw new CommandEnd(EXIT.nothing, "the app has no picture yet");
      if (!onlyDraws(record.svg)) {
        throw new ConsoleClientError("the app sent a picture that does more than draw");
      }
      writePicture(svg, record.svg, force);
      say(`wrote ${svg}`);
    }
    if (record.type !== "hello") printed += 1;
    if (json) {
      // The picture is in its file, not in the line.
      await system.write(jsonLine(record.type === "screen" ? { ...record, svg: null } : record));
    } else if (record.type === "console") {
      await system.write(printConsole(record, paint));
    } else if (record.type === "dropped") {
      await system.write(paint("dim", `(${record.count} records left out: read too slowly)\n`));
    } else {
      records.push(record);
    }
  }
  if (printed === 0) return nothingFound(request, say);
  await system.write(printAnswer(records));
  const found = records.find((record) => record.type === "element");
  if (request.kind === "elements" && found !== undefined && found.pointer !== null) {
    const receiver = await receiverOf(found, (id) =>
      ask(pid, { ...request, at: null, id, styles: false }, { ...system, place }),
    );
    await system.write(printPress(found, receiver));
  }
  if (request.kind === "elements" && printed === request.limit) {
    say(`only the first ${request.limit} elements; --limit <n> shows more`);
  }
  return EXIT.done;
}

/** The element a press goes to; `record` has only its id, so the app is asked for that one too. */
async function receiverOf(
  record: ElementRecord,
  askFor: (id: string) => AsyncIterable<AnswerRecord>,
): Promise<ElementRecord | undefined> {
  const id = record.pointer?.id ?? null;
  if (id === null) return undefined;
  if (id === record.id) return record;
  for await (const other of askFor(id)) {
    if (other.type === "element") return other;
  }
  return undefined;
}

function printAnswer(records: readonly AnswerRecord[]): string {
  const elements = records.filter((record) => record.type === "element");
  return [
    elements.length === 0 ? "" : printElements(elements),
    ...records.filter((record) => record.type === "screen").map(printScreen),
    printFrames(
      records.filter(
        (record) => record.type === "frame" || record.type === "resize" || record.type === "input",
      ),
    ),
  ].join("");
}

function nothingFound(request: ConsoleRequest, say: (text: string) => void): number {
  switch (request.kind) {
    case "console":
      say("nothing printed yet");
      return EXIT.done;
    case "elements":
      say("no element matches");
      return EXIT.nothing;
    case "screen":
      say("the app has not drawn yet");
      return EXIT.nothing;
    case "frames":
      say("no frame yet");
      return EXIT.nothing;
    default:
      return unreachable(request);
  }
}

/** Throws before the app is asked when the picture could not be written. */
function refuseFile(path: string, force: boolean): void {
  const found = lstatSync(path, { throwIfNoEntry: false });
  if (found === undefined) return;
  if (!force) throw new CommandEnd(EXIT.usage, `${path} exists: --force replaces it`);
  if (!found.isFile()) throw new CommandEnd(EXIT.usage, `${path} is a link or no file`);
}

/**
 * Always a new file, put in the place of an old one: somebody else may own that one, or it may have
 * a second name elsewhere.
 */
function writePicture(path: string, picture: string, force: boolean): void {
  refuseFile(path, force);
  const made = force ? join(dirname(path), `.sytui-${randomUUID()}.tmp`) : path;
  let isOurs = false;
  try {
    const descriptor = openSync(made, "wx", 0o600);
    isOurs = true;
    try {
      writeFileSync(descriptor, picture);
    } finally {
      closeSync(descriptor);
    }
    if (force) renameSync(made, path);
  } catch (cause: unknown) {
    if (isOurs) rmSync(made, { force: true });
    const why = cause instanceof Error ? cause.message : String(cause);
    throw new CommandEnd(EXIT.usage, `${path} cannot be written: ${why}`);
  }
}
