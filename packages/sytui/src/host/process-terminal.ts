import { fstatSync, statSync } from "node:fs";
import { isatty, ReadStream, WriteStream } from "node:tty";
import type { Environment } from "../env/env.ts";

/** The options that say where an app reads and draws. */
interface TerminalPlace {
  readonly input?: object | undefined;
  readonly output?: object | undefined;
  readonly remote?: unknown;
  readonly environment?:
    | {
        readonly remote?: unknown;
        readonly term?: unknown;
        readonly colorTerm?: unknown;
      }
    | undefined;
}

const stands = new WeakSet<object>();

/** Count `output` as the process's own: it passes on what is written to standard output. */
export function standForProcessOutput(output: object): void {
  stands.add(output);
}

const STANDARD_STREAMS = [0, 1, 2];

function deviceOf(read: () => { readonly rdev: number }): number | null {
  try {
    return read().rdev;
  } catch {
    return null;
  }
}

/** A terminal stream keeps its descriptor on its handle; only those of the process have `fd`. */
function descriptorOf(stream: object): number | null {
  const handle: unknown = Reflect.get(stream, "_handle");
  const holder = "fd" in stream || typeof handle !== "object" || handle === null ? stream : handle;
  const fd: unknown = Reflect.get(holder, "fd");
  return typeof fd === "number" && fd >= 0 ? fd : null;
}

/**
 * Whether `stream` is open on the terminal this process was started on, as a program in a pipeline
 * opens `/dev/tty`. A channel has no terminal device, and a pty the program opened is another one. A
 * Windows process has one console, so every stream on a console (`CONIN$`, `CONOUT$`) is on its own.
 */
export function leadsToProcessTerminal(stream: object): boolean {
  if (
    process.platform === "win32" &&
    (stream instanceof ReadStream || stream instanceof WriteStream)
  ) {
    return true;
  }
  const fd = descriptorOf(stream);
  if (fd === null || !isatty(fd)) return false;
  if (process.platform === "win32") return true;
  const device = deviceOf(() => fstatSync(fd));
  if (device === null) return false;
  return (
    device === deviceOf(() => statSync("/dev/tty")) ||
    STANDARD_STREAMS.some((own) => isatty(own) && device === deviceOf(() => fstatSync(own)))
  );
}

/**
 * Whether an app runs on the terminal this process was started on: it has one of the process's
 * streams, one that leads to the same terminal, or says so with `remote: false`. Any other
 * app is on a terminal of its own, as when a server passes it an SSH channel: the clipboard,
 * the tmux, the browser, the signals, the typed input and the variables of this process are not its
 * own.
 */
export function onProcessTerminal(place: TerminalPlace = {}): boolean {
  const { input = process.stdin, output = process.stdout } = place;
  const remote = place.remote ?? place.environment?.remote;
  return (
    input === process.stdin ||
    output === process.stdout ||
    output === process.stderr ||
    stands.has(output) ||
    remote === false ||
    (remote !== true && (leadsToProcessTerminal(input) || leadsToProcessTerminal(output)))
  );
}

/**
 * The variables that describe the terminal of an app that is not on the process's own, from what the
 * app was told of it. Undefined for the process's own, which the process environment describes.
 */
export function terminalVariables(place: TerminalPlace = {}): Environment | undefined {
  if (onProcessTerminal(place)) return undefined;
  const { term, colorTerm } = place.environment ?? {};
  const remote = (place.remote ?? place.environment?.remote) === true;
  return Object.freeze({
    ...(typeof term === "string" ? { TERM: term } : {}),
    ...(typeof colorTerm === "string" ? { COLORTERM: colorTerm } : {}),
    ...(remote ? { SSH_TTY: "remote" } : {}),
  });
}
