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

/**
 * Turns committed frames into plain lines: the focused control when focus or its state changes, and
 * each live region's new text. A live text that only grew is spoken from where it was left.
 */
export function frameSpeaker(emit: (line: string) => void): FrameObserver {
  const spoken = new Map<string, string>();
  let focus = "";
  const say = (text: string): void => {
    // Application text never reaches the terminal as control sequences.
    const line = text.replace(/[\p{Cc}\s]+/gu, " ").trim();
    if (line !== "") emit(line);
  };
  return ({ accessibility }) => {
    const focused = accessibility.nodes.find((node) => node.id === accessibility.focusedNodeId);
    const described = focused === undefined ? "" : describeNode(focused);
    if (described !== focus) {
      focus = described;
      say(described);
    }
    for (const update of accessibility.liveUpdates) {
      const before = spoken.get(update.nodeId);
      spoken.set(update.nodeId, update.text);
      const grown = before !== undefined && update.text.startsWith(before);
      const fresh = grown ? update.text.slice(before.length) : update.text;
      if (fresh.trim() === "") continue;
      say(update.politeness === "assertive" ? `Alert: ${fresh}` : fresh);
    }
  };
}

/**
 * `options` for the linear mode: the app runs as usual against a stream that reports the terminal's
 * size and discards what is drawn on it, and each frame reaches the terminal as plain lines instead.
 */
export function linearOptions(options: RunOptions, terminal: SytuiOutputStream): RunOptions {
  const speak = frameSpeaker((line) => terminal.write(`${line}\r\n`));
  const output: SytuiOutputStream = {
    get columns() {
      return terminal.columns ?? 80;
    },
    get rows() {
      return terminal.rows ?? 24;
    },
    isTTY: terminal.isTTY === true,
    on: (event, listener) => terminal.on(event, listener),
    removeListener: (event, listener) => terminal.removeListener(event, listener),
    write: (_bytes, encoding?: string | (() => void), callback?: () => void) => {
      const done = typeof encoding === "function" ? encoding : callback;
      if (done !== undefined) queueMicrotask(done);
      return true;
    },
  };
  return {
    ...options,
    // Capturing stdout would take the spoken lines with it.
    advanced: { ...options.advanced, output, externalOutputMode: "passthrough" },
    onFrameAccessibility: (frame) => {
      speak(frame);
      options.onFrameAccessibility?.(frame);
    },
  };
}
