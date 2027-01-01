import { writeSync } from "node:fs";
import type {
  SytuiEnvironment,
  SytuiTerminalTitle,
  SytuiTerminalTitleReceipt,
} from "../capabilities.ts";
import {
  encodeTerminalTitle,
  MAX_TERMINAL_TITLE,
  screenSafe,
  encodeTitleRestore,
  PUSH_TERMINAL_TITLE,
  sanitizeTerminalTitle,
} from "./sequences.ts";
import { writeSequence, type SequenceSessionSource } from "./send.ts";

type Refusal = Extract<SytuiTerminalTitleReceipt, { readonly set: false }>;

function refused(reason: Refusal["reason"], message: string): Refusal {
  return Object.freeze({ set: false, reason, message });
}

const SET: SytuiTerminalTitleReceipt = Object.freeze({ set: true });

/** Terminal title for an app without a physical native terminal. */
export const UNAVAILABLE_TERMINAL_TITLE: SytuiTerminalTitle = () =>
  Promise.resolve(refused("unavailable", "a terminal title needs a native physical terminal"));

/**
 * The terminal title through the bridge's current native session. The first set pushes the
 * person's title on the terminal's title stack; `null`, or `restore` when the app closes, pops it.
 */
export function nativeTerminalTitle(
  bridge: SequenceSessionSource,
  environment?: () => SytuiEnvironment,
): {
  readonly terminalTitle: SytuiTerminalTitle;
  readonly restore: () => Promise<void>;
} {
  let pushed = false;
  const restoreBytes = (): Uint8Array => encodeTitleRestore(environment?.().terminal.value);
  // `process.exit()` closes nothing, so the person's title is put back here.
  const atExit = (): void => {
    try {
      writeSync(1, restoreBytes());
    } catch {
      // The terminal is gone, and the process is ending.
    }
  };
  const setPushed = (value: boolean): void => {
    pushed = value;
    process.removeListener("exit", atExit);
    if (value) process.on("exit", atExit);
  };
  const pop = async (): Promise<SytuiTerminalTitleReceipt> => {
    if (!pushed) return SET;
    setPushed(false);
    const bytes = restoreBytes();
    const outcome = await writeSequence(bridge, bytes, { kind: "title", from: bytes.length });
    if (outcome.written) return SET;
    return refused(outcome.available ? "failed" : "unavailable", outcome.message);
  };
  const terminalTitle: SytuiTerminalTitle = async (title) => {
    if (title === null) return pop();
    if (typeof title !== "string")
      return refused("invalid", "a terminal title is a string or null");
    const text = sanitizeTerminalTitle(title);
    if (text.length > MAX_TERMINAL_TITLE) {
      return refused("invalid", `a terminal title is at most ${MAX_TERMINAL_TITLE} characters`);
    }
    const push = !pushed;
    setPushed(true);
    const screen = environment?.().multiplexer.value === "screen";
    const body = encodeTerminalTitle(screen ? screenSafe(text) : text);
    const sequence = new Uint8Array(push ? PUSH_TERMINAL_TITLE.length + body.length : body.length);
    if (push) sequence.set(PUSH_TERMINAL_TITLE);
    sequence.set(body, push ? PUSH_TERMINAL_TITLE.length : 0);
    const from = sequence.length - body.length;
    const outcome = await writeSequence(bridge, sequence, { kind: "title", from });
    if (outcome.written) return SET;
    if (push) setPushed(false);
    return refused(outcome.available ? "failed" : "unavailable", outcome.message);
  };
  const restore = async (): Promise<void> => {
    // A write that waits for the loan to end is dropped when the app closes during it, so the
    // person's title is put back straight away.
    if (pushed && bridge.gate?.lent === true) {
      setPushed(false);
      atExit();
      return;
    }
    await pop();
  };
  return { terminalTitle, restore };
}
