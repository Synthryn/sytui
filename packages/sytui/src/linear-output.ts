import { environmentValue } from "./env/env.ts";
import { fieldEcho, type LinearFieldSource } from "./linear-echo.ts";
import type { SytuiFrameAccessibility, SytuiOutputStream } from "./facade-types.ts";
import type { RunOptions } from "./react-app.ts";

type FrameNode = SytuiFrameAccessibility["accessibility"]["nodes"][number];
type FrameObserver = (frame: SytuiFrameAccessibility) => void;
/** A frame observer that may have a line waiting; `stop` drops it. */
type FrameSpeaker = FrameObserver & { stop(): void };

/** How long a focused control's value rests before it is said, so a held key gives one line. */
const VALUE_QUIET_MS = 250;
/** Roles whose value is what the control shows; a text field's is echoed instead. */
const VALUED: ReadonlySet<FrameNode["role"]> = new Set(["separator", "slider", "spinbutton"]);

/** The value said with a focused control; a field with an echo already shows its own. */
function spokenValue(node: FrameNode, echoed: boolean): string {
  return !echoed && VALUED.has(node.role) ? (node.value ?? "") : "";
}

/** What a screen reader says of a control's state. */
function states({ state }: FrameNode): string[] {
  const { current } = state;
  return [
    state.disabled ? "disabled" : "",
    state.pressed === true ? "pressed" : state.pressed === "mixed" ? "partly pressed" : "",
    state.checked === true ? "checked" : state.checked === "mixed" ? "mixed" : "",
    state.selected ? "selected" : "",
    state.expanded === true ? "expanded" : "",
    current === undefined ? "" : current === true ? "current" : `current ${current}`,
    state.readOnly === true ? "read-only" : "",
    state.required === true ? "required" : "",
    state.invalid === true ? "invalid" : "",
    state.level === undefined ? "" : `level ${state.level}`,
  ];
}

/** `2 of 7`, where an item stands in its list or in its branch of a tree. */
function place({ state: { posInSet, setSize } }: FrameNode): string {
  return posInSet === undefined || setSize === undefined ? "" : `${posInSet} of ${setSize}`;
}

function sentence(parts: readonly string[]): string {
  return parts.filter((part) => part !== "").join(", ");
}

/** `name, role[, state]`; the value and the place are added by who says them. */
function describeNode(node: FrameNode): string {
  return sentence([node.name, node.role, ...states(node)]);
}

/** A radio takes `required` and `invalid`, and the words of its error, from its group. */
function validated(node: FrameNode, nodes: readonly FrameNode[]): FrameNode {
  if (node.role !== "radio") return node;
  let group = nodes.find((candidate) => candidate.id === node.parentId);
  while (group !== undefined && group.role !== "radiogroup") {
    const { parentId } = group;
    group = nodes.find((candidate) => candidate.id === parentId);
  }
  if (group === undefined) return node;
  const { required, invalid } = group.state;
  return {
    ...node,
    description: node.description ?? group.description,
    state: {
      ...node.state,
      ...(required === true ? { required } : {}),
      ...(invalid === true ? { invalid } : {}),
    },
  };
}

/** Echoes the focused text field between the spoken lines. */
type FieldEcho = Pick<ReturnType<typeof fieldEcho>, "focus" | "say" | "draw">;

/**
 * Turns committed frames into plain lines: the focused control when focus or its state changes, a
 * changed value once it rests, the error of an invalid control once, a dialog's name and its
 * description or text when it opens, and each live region's new text. A live text that only grew is spoken from where it was left. With an
 * `echo`, the focused text field stays on the last line, or returns to it after a quiet moment.
 */
export function frameSpeaker(
  emit: (line: string) => void,
  echo?: FieldEcho,
  fields?: () => LinearFieldSource | undefined,
): FrameSpeaker {
  const spoken = new Map<string, string>();
  let focus = "";
  let value = "";
  let error = "";
  let dialogs: readonly string[] = [];
  let resting: ReturnType<typeof setTimeout> | undefined;
  let held = "";
  const say = (text: string): void => {
    // Application text never reaches the terminal as control sequences.
    const line = text.replace(/[\p{Cc}\s]+/gu, " ").trim();
    if (line === "") return;
    if (echo === undefined) emit(line);
    else echo.say(line);
  };
  const stop = (): void => {
    clearTimeout(resting);
    resting = undefined;
    held = "";
  };
  /** Says a value still resting: what follows it is about something else. */
  const flush = (): void => {
    if (resting === undefined) return;
    const last = held;
    stop();
    say(last);
  };
  const rest = (text: string): void => {
    clearTimeout(resting);
    held = text;
    resting = setTimeout(() => {
      resting = undefined;
      say(held);
      echo?.draw();
    }, VALUE_QUIET_MS).unref();
  };
  const speak = ({ accessibility }: SytuiFrameAccessibility): void => {
    const { nodes, liveUpdates } = accessibility;
    const found = nodes.find((node) => node.id === accessibility.focusedNodeId);
    const focused = found === undefined ? undefined : validated(found, nodes);
    const described = focused === undefined ? "" : describeNode(focused);
    const node = focused === undefined ? null : BigInt(focused.id);
    const field = node === null ? null : (fields?.()?.field(node) ?? null);
    echo?.focus(node, focused?.name.replace(/[\p{Cc}\s]+/gu, " ").trim() ?? "", field);
    const open: string[] = [];
    let announced = false;
    for (const dialog of nodes) {
      if (dialog.role !== "dialog" && dialog.role !== "alertdialog") continue;
      open.push(dialog.id);
      if (dialogs.includes(dialog.id)) continue;
      flush();
      say(describeNode(dialog));
      say(dialog.description ?? fields?.()?.dialogBody(BigInt(dialog.id)) ?? "");
      // A dialog that holds the focus itself has just been said.
      if (dialog.id === focused?.id) announced = true;
    }
    // Where the focus returns is said even when it reads like the last control in the dialog.
    if (dialogs.some((id) => !open.includes(id))) focus = "";
    dialogs = open;
    const now = focused === undefined ? "" : spokenValue(focused, field !== null);
    if (described !== focus) {
      flush();
      focus = described;
      value = now;
      if (!announced && focused !== undefined) {
        say(sentence([focused.name, focused.role, now, ...states(focused), place(focused)]));
      }
    } else if (now !== value) {
      value = now;
      rest(now);
    }
    // An invalid control's error is said once, without the words a live region says in this frame.
    const invalid =
      focused?.state.invalid === true ? `${focused.id} ${focused.description ?? ""}` : "";
    if (invalid !== error) {
      error = invalid;
      if (invalid !== "" && !announced) {
        say(
          liveUpdates.reduce(
            (rest, update) => rest.replace(update.text, ""),
            focused?.description ?? "",
          ),
        );
      }
    }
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
  return Object.assign(speak, { stop });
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
