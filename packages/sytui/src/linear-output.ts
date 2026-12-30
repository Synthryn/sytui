import { environmentValue } from "./env/env.ts";
import { fieldEcho, type LinearFieldSource } from "./linear-echo.ts";
import type { SytuiFrameAccessibility, SytuiOutputStream } from "./facade-types.ts";
import type { RunOptions } from "./react-app.ts";

type FrameNode = SytuiFrameAccessibility["accessibility"]["nodes"][number];
type FrameObserver = (frame: SytuiFrameAccessibility) => void;

/** `name, role[, state]`, what a screen reader says of a control. */
function describeNode(node: FrameNode): string {
  const { state } = node;
  return [
    node.name,
    node.role,
    state.disabled ? "disabled" : "",
    state.pressed === true ? "pressed" : "",
    state.checked === true ? "checked" : "",
    state.selected ? "selected" : "",
    state.expanded === true ? "expanded" : "",
  ]
    .filter((part) => part !== "")
    .join(", ");
}

/** Echoes the focused text field between the spoken lines. */
type FieldEcho = Pick<ReturnType<typeof fieldEcho>, "focus" | "say" | "draw">;

/**
 * Turns committed frames into plain lines: the focused control when focus or its state changes, a
 * dialog's name and its description or text when it opens, and each live region's new text. A live text that only grew is spoken from where it was left. With an
 * `echo`, the focused text field stays on the last line, or returns to it after a quiet moment.
 */
export function frameSpeaker(
  emit: (line: string) => void,
  echo?: FieldEcho,
  fields?: () => LinearFieldSource | undefined,
): FrameObserver {
  const spoken = new Map<string, string>();
  let focus = "";
  let dialogs: readonly string[] = [];
  const say = (text: string): void => {
    // Application text never reaches the terminal as control sequences.
    const line = text.replace(/[\p{Cc}\s]+/gu, " ").trim();
    if (line === "") return;
    if (echo === undefined) emit(line);
    else echo.say(line);
  };
  return ({ accessibility }) => {
    const focused = accessibility.nodes.find((node) => node.id === accessibility.focusedNodeId);
    const described = focused === undefined ? "" : describeNode(focused);
    const node = focused === undefined ? null : BigInt(focused.id);
    const field = node === null ? null : (fields?.()?.field(node) ?? null);
    echo?.focus(node, focused?.name.replace(/[\p{Cc}\s]+/gu, " ").trim() ?? "", field);
    const open: string[] = [];
    let announced = false;
    for (const dialog of accessibility.nodes) {
      if (dialog.role !== "dialog" && dialog.role !== "alertdialog") continue;
      open.push(dialog.id);
      if (dialogs.includes(dialog.id)) continue;
      say(describeNode(dialog));
      say(dialog.description ?? fields?.()?.dialogBody(BigInt(dialog.id)) ?? "");
      // A dialog that holds the focus itself has just been said.
      if (dialog === focused) announced = true;
    }
    // Where the focus returns is said even when it reads like the last control in the dialog.
    if (dialogs.some((id) => !open.includes(id))) focus = "";
    dialogs = open;
    if (described !== focus) {
      focus = described;
      if (!announced) say(described);
    }
    for (const update of accessibility.liveUpdates) {
      const before = spoken.get(update.nodeId);
      spoken.set(update.nodeId, update.text);
      const grown = before !== undefined && update.text.startsWith(before);
      const fresh = grown ? update.text.slice(before.length) : update.text;
      if (fresh.trim() === "") continue;
      say(update.politeness === "assertive" ? `Alert: ${fresh}` : fresh);
    }
    echo?.draw();
  };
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
  const off = (): void => void terminal.write(PASTE_MODE_OFF);
  return (bytes) => {
    const written =
      typeof bytes === "string"
        ? bytes
        : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // The app hands the terminal back: an open line ends.
    if (written.includes(PASTE_MODE_OFF)) released();
    if (terminal.isTTY !== true) return;
    if (written.includes(PASTE_MODE_ON)) {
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
function lineTerm(): string {
  const term = environmentValue("TERM")?.trim();
  return term !== undefined && usableTerm(term) ? term : "vt100";
}

/**
 * `options` for the linear mode: the app runs as usual against a stream that reports the terminal's
 * size and discards what is drawn on it, and each frame reaches the terminal as plain lines instead.
 * The input alone decides whether the app is interactive, and it then holds raw mode as usual.
 */
export function linearOptions(options: RunOptions, terminal: SytuiOutputStream): RunOptions {
  const { advanced } = options;
  const echo = fieldEcho({
    write: (text) => void terminal.write(text),
    terminal: terminal.isTTY === true,
    rewrites: usableTerm(advanced?.environment?.term ?? environmentValue("TERM")?.trim()),
    columns: () => terminal.columns ?? 80,
    field: (node) => fields?.field(node) ?? null,
  });
  const followPasteMode = pasteModeFollower(terminal, echo.close);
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
  return {
    ...options,
    advanced: {
      ...advanced,
      output,
      // Capturing stdout would take the spoken lines with it.
      externalOutputMode: "passthrough",
      // Replacing the output must not make the terminal read as a remote, unnamed one.
      remote: advanced?.remote ?? advanced?.environment?.remote ?? ownStreams,
      environment: { term: lineTerm(), ...advanced?.environment },
    },
    onFrameAccessibility,
  };
}
