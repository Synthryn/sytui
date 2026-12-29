import type {
  SytuiEnvironment,
  SytuiSequenceReceipt,
  SytuiWriteSequence,
} from "../capabilities.ts";
import { screenSafe } from "./sequences.ts";
import { writeSequence, type SequenceSessionSource } from "./send.ts";

type Refusal = Extract<SytuiSequenceReceipt, { readonly written: false }>;

/** The most one native terminal write takes. */
const MAX_SEQUENCE_BYTES = 2 * 1024 * 1024;
const OSC = "\x1b]";
const TMUX = "\x1bPtmux;";
const ENCODER = new TextEncoder();
const WRITTEN: SytuiSequenceReceipt = Object.freeze({ written: true });

function refused(reason: Refusal["reason"], message: string): Refusal {
  return Object.freeze({ written: false, reason, message });
}

/** `writeSequence` for an app without a physical native terminal. */
export const UNAVAILABLE_WRITE_SEQUENCE: SytuiWriteSequence = () =>
  Promise.resolve(refused("unavailable", "terminal writes need a native physical terminal"));

/** Where the OSC string that starts at `start` ends, or -1 when it is not one complete string. */
function oscEnd(text: string, start: number): number {
  for (let at = start + OSC.length; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    if (code === 0x07) return at + 1;
    if (code === 0x1b) return text[at + 1] === "\\" ? at + 2 : -1;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return -1;
  }
  return -1;
}

/** The tmux passthrough at `start`: where it ends and what tmux sends on, or null when it is not complete. */
function passthrough(
  text: string,
  start: number,
): { readonly end: number; readonly inner: string } | null {
  let inner = "";
  let from = start + TMUX.length;
  for (;;) {
    const escape = text.indexOf("\x1b", from);
    if (escape === -1) return null;
    inner += text.slice(from, escape);
    const next = text[escape + 1];
    if (next === "\\") return { end: escape + 2, inner };
    // Inside passthrough every ESC is doubled.
    if (next !== "\x1b") return null;
    inner += "\x1b";
    from = escape + 2;
  }
}

/** Whether `text` is nothing but complete OSC strings, bare or in tmux passthrough. */
function isOscOnly(text: string): boolean {
  let at = 0;
  while (at < text.length) {
    if (text.startsWith(OSC, at)) {
      at = oscEnd(text, at);
      if (at === -1) return false;
    } else if (text.startsWith(TMUX, at)) {
      const wrapped = passthrough(text, at);
      if (wrapped === null || !isOscOnly(wrapped.inner)) return false;
      at = wrapped.end;
    } else {
      return false;
    }
  }
  return text.length > 0;
}

/** Application-written OSC strings through the bridge's current native session. */
export function nativeWriteSequence(
  bridge: SequenceSessionSource,
  environment?: () => SytuiEnvironment,
): SytuiWriteSequence {
  return async (sequence) => {
    if (typeof sequence !== "string" || !isOscOnly(sequence)) {
      return refused("invalid", "a sequence is one or more complete OSC strings");
    }
    // Screen reads only the low byte of each character, so others become ESC or BEL there.
    const screen = environment?.().multiplexer.value === "screen";
    const bytes = ENCODER.encode(screen ? screenSafe(sequence, "\x07\x1b") : sequence);
    if (bytes.length > MAX_SEQUENCE_BYTES) {
      return refused("invalid", `a sequence is at most ${MAX_SEQUENCE_BYTES} bytes`);
    }
    const outcome = await writeSequence(bridge, bytes);
    if (outcome.written) return WRITTEN;
    return refused(outcome.available ? "failed" : "unavailable", outcome.message);
  };
}
