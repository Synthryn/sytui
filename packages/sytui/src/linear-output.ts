import { processEnvironment, type Environment } from "./env/env.ts";
import {
  onProcessTerminal,
  standForProcessOutput,
  terminalVariables,
} from "./host/process-terminal.ts";
import { fieldEcho, type LinearFieldSource } from "./linear-echo.ts";
import { releaseStderr, watchTerminal, writeRestore } from "./host/held-output.ts";
import type { SytuiFrameAccessibility, SytuiOutputStream } from "./facade-types.ts";
import {
  describeNode,
  errorWords,
  focusLine,
  rowLine,
  rowWords,
  spokenValue,
  validated,
  type FrameNode,
} from "./linear-speech.ts";
import type { RunOptions } from "./react-app.ts";
import { startTimer, type Timer } from "./runtime/timers.ts";

type FrameObserver = (frame: SytuiFrameAccessibility) => void;
/** A frame observer that may have a line waiting; `stop` drops it. */
type FrameSpeaker = FrameObserver & { stop(): void };

/** Echoes the focused text field between the spoken lines. */
type FieldEcho = Pick<ReturnType<typeof fieldEcho>, "focus" | "say" | "draw">;

/** How long a focused control's value rests before it is said, so a held key gives one line. */
const VALUE_QUIET_MS = 250;

/** Says a value once it stops changing; `flush` says one still resting, `stop` drops it. */
function restingValue(say: (text: string) => void) {
  let timer: Timer | undefined;
  let held = "";
  const stop = (): void => {
    timer?.cancel();
    timer = undefined;
  };
  const flush = (): void => {
    if (timer === undefined) return;
    stop();
    say(held);
  };
  return {
    stop,
    flush,
    rest(text: string): void {
      stop();
      held = text;
      timer = startTimer(flush, VALUE_QUIET_MS, { unref: true });
    },
  };
}

/** What the last frame left said, so that only a change of it is said again. */
interface Said {
  focus: string;
  value: string;
  error: string;
  row: string;
}

/**
 * Turns committed frames into plain lines: the focused control when focus or its state changes, a
 * changed value once it rests, the error of an invalid control once, the row its
 * `aria-activedescendant` names when another one is named or its state changes, a dialog's name
 * and its description or text when it opens, and each live region's new text. A live text that
 * only grew is spoken from where it was left. With an `echo`, the focused text field stays on the
 * last line, or returns to it after a quiet moment.
 */
export function frameSpeaker(
  emit: (line: string) => void,
  echo?: FieldEcho,
  fields?: () => LinearFieldSource | undefined,
): FrameSpeaker {
  const spoken = new Map<string, string>();
  const said: Said = { focus: "", value: "", error: "", row: "" };
  let dialogs: readonly string[] = [];
  const say = (text: string): void => {
    // Application text never reaches the terminal as control sequences.
    const line = text.replace(/[\p{Cc}\s]+/gu, " ").trim();
    if (line === "") return;
    if (echo === undefined) emit(line);
    else echo.say(line);
  };
  const resting = restingValue((text) => {
    say(text);
    echo?.draw();
  });

  /** Says the dialogs that opened; true when one of them holds the focus itself. */
  const openDialogs = (nodes: readonly FrameNode[], focused: FrameNode | undefined): boolean => {
    const open: string[] = [];
    let announced = false;
    for (const dialog of nodes) {
      if (dialog.role !== "dialog" && dialog.role !== "alertdialog") continue;
      open.push(dialog.id);
      if (dialogs.includes(dialog.id)) continue;
      resting.flush();
      say(describeNode(dialog));
      say(dialog.description ?? fields?.()?.dialogBody(BigInt(dialog.id)) ?? "");
      if (dialog.id === focused?.id) announced = true;
    }
    // Where the focus returns is said even when it reads like the last control in the dialog.
    if (dialogs.some((id) => !open.includes(id))) said.focus = "";
    dialogs = open;
    return announced;
  };
  /** The focused control when it reads differently; a changed value alone once it rests. */
  const focusChange = (focused: FrameNode | undefined, echoed: boolean, announced: boolean) => {
    const described = focused === undefined ? "" : describeNode(focused);
    const value = focused === undefined ? "" : spokenValue(focused, echoed);
    if (described !== said.focus) {
      resting.flush();
      said.focus = described;
      said.value = value;
      if (!announced && focused !== undefined) say(focusLine(focused, value));
    } else if (value !== said.value) {
      said.value = value;
      resting.rest(value);
    }
  };
  /** The row the focused control highlights without leaving it. */
  const rowChange = (nodes: readonly FrameNode[], focused: FrameNode | undefined): void => {
    const id = focused?.state.activeDescendant;
    const active = id === undefined ? undefined : nodes.find((node) => node.id === id);
    const row = active === undefined ? "" : `${focused?.id} ${active.id} ${rowWords(active)}`;
    if (row === said.row) return;
    said.row = row;
    if (active === undefined) return;
    resting.flush();
    say(rowLine(active));
  };
  const speak = ({ accessibility }: SytuiFrameAccessibility): void => {
    const { nodes, liveUpdates } = accessibility;
    const found = nodes.find((node) => node.id === accessibility.focusedNodeId);
    const focused = found === undefined ? undefined : validated(found, nodes);
    const node = focused === undefined ? null : BigInt(focused.id);
    const field = node === null ? null : (fields?.()?.field(node) ?? null);
    echo?.focus(node, focused?.name.replace(/[\p{Cc}\s]+/gu, " ").trim() ?? "", field);
    const announced = openDialogs(nodes, focused);
    focusChange(focused, field !== null, announced);
    const error =
      focused?.state.invalid === true ? `${focused.id} ${focused.description ?? ""}` : "";
    if (error !== said.error) {
      said.error = error;
      // A dialog's own description has just been said with its name.
      if (focused !== undefined && error !== "" && !announced) {
        say(errorWords(focused, liveUpdates));
      }
    }
    rowChange(nodes, focused);
    for (const update of liveUpdates) {
      const before = spoken.get(update.nodeId);
      spoken.set(update.nodeId, update.text);
      const grown = before !== undefined && update.text.startsWith(before);
      const fresh = grown ? update.text.slice(before.length) : update.text;
      if (fresh.trim() === "") continue;
      say(update.politeness === "assertive" ? `Alert: ${fresh}` : fresh);
    }
    echo?.draw();
  };
  return Object.assign(speak, { stop: resting.stop });
}

const PASTE_MODE_ON = "\u001b[?2004h";
const PASTE_MODE_OFF = "\u001b[?2004l";

/**
 * Passes on the one mode that changes what the app reads: without bracketed paste every pasted
 * newline is Enter. Everything else written to the replaced stream only draws.
 */
function pasteModeFollower(
  terminal: SytuiOutputStream,
  released: () => void,
): (bytes: Uint8Array | string) => void {
  // The line mode, which a killed process leaves raw, is put back with it.
  const watched = terminal === process.stdout;
  // A terminal that stopped reading must not keep the process from ending: the watcher writes the
  // sequence once it reads again.
  const off = (): void => {
    if (!watched) {
      terminal.write(PASTE_MODE_OFF);
      return;
    }
    writeRestore(PASTE_MODE_OFF);
    releaseStderr();
  };
  return (bytes) => {
    const written =
      typeof bytes === "string"
        ? bytes
        : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // The app hands the terminal back: an open line ends.
    if (written.includes(PASTE_MODE_OFF)) released();
    if (terminal.isTTY !== true) return;
    if (written.includes(PASTE_MODE_ON)) {
      if (watched) watchTerminal(PASTE_MODE_OFF);
      terminal.write(PASTE_MODE_ON);
      process.on("exit", off);
    }
    if (written.includes(PASTE_MODE_OFF)) {
      process.removeListener("exit", off);
      off();
    }
  };
}

const fieldListeners = new WeakMap<FrameObserver, (source: LinearFieldSource) => void>();

/** Gives the observer that linear mode installed the app's text fields; other observers get none. */
export function attachLinearFields(
  observer: FrameObserver | undefined,
  source: LinearFieldSource | undefined,
): void {
  if (observer !== undefined && source !== undefined) fieldListeners.get(observer)?.(source);
}

function usableTerm(term: string | undefined): boolean {
  return term !== undefined && term !== "" && !/^(?:dumb|unknown)$/iu.test(term);
}

/** A terminal name that admits raw input: lines are written whatever the terminal can draw. */
function lineTerm(variables: Environment): string {
  const term = variables.TERM?.trim();
  return term !== undefined && usableTerm(term) ? term : "vt100";
}

/**
 * `options` for the linear mode: the app runs as usual against a stream that reports the terminal's
 * size and discards what is drawn on it, and each frame reaches the terminal as plain lines instead.
 * The input alone decides whether the app is interactive, and it then holds raw mode as usual.
 */
export function linearOptions(options: RunOptions, terminal: SytuiOutputStream): RunOptions {
  const { advanced } = options;
  const variables = terminalVariables(advanced) ?? processEnvironment();
  const echo = fieldEcho({
    write: (text) => void terminal.write(text),
    terminal: terminal.isTTY === true,
    rewrites: usableTerm(advanced?.environment?.term ?? variables.TERM?.trim()),
    columns: () => terminal.columns ?? 80,
    field: (node) => fields?.field(node) ?? null,
  });
  const followPasteMode = pasteModeFollower(terminal, () => {
    speak.stop();
    echo.close();
  });
  let fields: LinearFieldSource | undefined;
  const speak = frameSpeaker(
    (line) => void terminal.write(`${line}\r\n`),
    echo,
    () => fields,
  );
  const onFrameAccessibility: FrameObserver = (frame) => {
    speak(frame);
    options.onFrameAccessibility?.(frame);
  };
  fieldListeners.set(onFrameAccessibility, (source) => {
    fields = source;
    source.observeSubmit(echo.submit);
  });
  const ownStreams =
    (advanced?.input ?? process.stdin) !== process.stdin || terminal !== process.stdout;
  const output: SytuiOutputStream = {
    get columns() {
      return terminal.columns ?? 80;
    },
    get rows() {
      return terminal.rows ?? 24;
    },
    isTTY: true,
    on: (event, listener) => terminal.on(event, listener),
    removeListener: (event, listener) => terminal.removeListener(event, listener),
    write: (bytes, encoding?: string | (() => void), callback?: () => void) => {
      followPasteMode(bytes);
      const done = typeof encoding === "function" ? encoding : callback;
      if (done !== undefined) queueMicrotask(done);
      return true;
    },
  };
  if (onProcessTerminal(advanced)) standForProcessOutput(output);
  return {
    ...options,
    advanced: {
      ...advanced,
      output,
      // Capturing stdout would take the spoken lines with it.
      externalOutputMode: "passthrough",
      // Replacing the output must not make the terminal read as a remote, unnamed one.
      remote: advanced?.remote ?? advanced?.environment?.remote ?? ownStreams,
      environment: { term: lineTerm(variables), ...advanced?.environment },
    },
    onFrameAccessibility,
  };
}
