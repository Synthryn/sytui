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

/**
 * Whether an app runs on the terminal this process was started on: it has one of the process's
 * streams, or says with `remote: false` that the streams it opened lead to the same place. Any other
 * app is on a terminal of its own, as when a server passes it an SSH channel: the clipboard,
 * the tmux, the browser, the signals, the typed input and the variables of this process are not its
 * own.
 */
export function onProcessTerminal(place: TerminalPlace = {}): boolean {
  const { input = process.stdin, output = process.stdout } = place;
  return (
    input === process.stdin ||
    output === process.stdout ||
    output === process.stderr ||
    stands.has(output) ||
    (place.remote ?? place.environment?.remote) === false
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
