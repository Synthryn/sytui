import { leavesOpen } from "./input-silence.ts";
import { isInputRemainderEmpty } from "./input-remainder.ts";
import { isCtrlCInterruptKey, isLoneInterrupt } from "./interrupt-key.ts";
import {
  admittedInput,
  inputArrivalRange,
  inputArrivalRanges,
  mergeAdmittedInputs,
  sliceAdmittedInput,
  withArrivalRanges,
  type QueuedInput,
  type QueuedRead,
} from "./stdio-utils.ts";
import { TerminalInputDecoder } from "./terminal-input-decoder.ts";

/** A Ctrl+C unread for this long is no longer kept behind what was typed before it. */
const OVERDUE_MS = 5_000;
/** The parser gives up a paste after this silence, and what follows it until the next one. */
const PASTE_LOST_MS = 5_000;

const INTERRUPT = 0x03;
const ESCAPE = 0x1b;
/** Ends a half control sequence in every state of the parser and is no key in any. */
const STRING_TERMINATOR = 0x9c;

const ESC = "\u001b";
const BEL = "\u0007";
const PASTE_START = `${ESC}[200~`;
const PASTE_END = `${ESC}[201~`;
/** The byte, or a report of the C key in the Kitty protocol or xterm's. */
const INTERRUPT_KEY = new RegExp(
  String.raw`\u0003|${ESC}\[[\d:]*99[\d:]*;[\d:;]*u|${ESC}\[27;\d+;99~`,
  "gu",
);
/** What the terminal says by itself: an answer, a control string, or that it gained or lost the focus. */
const REPORT = new RegExp(
  String.raw`${ESC}(?:[\]P_][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\)|\[[?>=]?[\d:;]*\$?[cnRtyIO]|\[\?[\d;]*u)`,
  "gu",
);
const BUTTON_RELEASE = new RegExp(String.raw`${ESC}\[<[\d;]*m`, "gu");

/** One character per byte, so that an index is an offset. */
function characters(input: Uint8Array): string {
  return Buffer.from(input.buffer, input.byteOffset, input.byteLength).toString("latin1");
}

/** The longest end of `text` that begins `marker` without completing it. */
function begunMarker(text: string, marker: string): string {
  const from = text.lastIndexOf(ESC);
  if (from < 0) return "";
  const begun = text.slice(from);
  return begun.length < marker.length && marker.startsWith(begun) ? begun : "";
}

interface TypedPart {
  readonly start: number;
  readonly end: number;
}

interface Passage {
  /** The parts that no marked paste holds. */
  readonly typed: readonly TypedPart[];
  /** Where the paste ended that was open before this input. */
  readonly pasteEnd: number | null;
}

/** Where the input stands at the end of a chunk, as far as that decides how the next one is read. */
class InputPosition {
  #paste: "none" | "open" | "lost" = "none";
  #begun = "";
  #inSequence = false;
  #atMs: number | undefined;

  get pasting(): boolean {
    return this.#paste !== "none";
  }

  /** A control sequence has begun and not ended. */
  get inSequence(): boolean {
    return this.#inSequence;
  }

  clone(): InputPosition {
    const copy = new InputPosition();
    copy.#paste = this.#paste;
    copy.#begun = this.#begun;
    copy.#inSequence = this.#inSequence;
    copy.#atMs = this.#atMs;
    return copy;
  }

  pass(input: Uint8Array): Passage {
    this.#loseSilentPaste(input);
    const text = this.#begun + characters(input);
    const carried = this.#begun.length;
    const typed: TypedPart[] = [];
    let pasteEnd: number | null = null;
    for (let from = 0; ;) {
      const marker = this.pasting ? PASTE_END : PASTE_START;
      const at = text.indexOf(marker, from);
      const end = at < 0 ? text.length : at;
      if (!this.pasting) {
        typed.push({ start: Math.max(0, from - carried), end: Math.max(0, end - carried) });
      }
      if (at < 0) break;
      from = at + marker.length;
      if (this.pasting && typed.length === 0) pasteEnd = from - carried;
      this.#paste = this.pasting ? "none" : "open";
    }
    this.#begun = begunMarker(text, this.pasting ? PASTE_END : PASTE_START);
    this.#inSequence = !this.pasting && this.#endsInSequence(input);
    return { typed, pasteEnd };
  }

  #loseSilentPaste(input: Uint8Array): void {
    const ranges = inputArrivalRanges(input);
    const since = this.#atMs;
    const atMs = ranges[0]?.arrivedAtMs;
    this.#atMs = ranges.at(-1)?.arrivedAtMs;
    if (!this.pasting) return;
    if (since !== undefined && atMs !== undefined && atMs - since >= PASTE_LOST_MS) {
      this.#paste = this.#paste === "open" ? "lost" : "none";
    }
    if (this.#paste === "lost" && isLoneInterrupt(input)) this.#paste = "none";
    if (!this.pasting) this.#begun = "";
  }

  #endsInSequence(input: Uint8Array): boolean {
    const last = input.at(-1);
    // An Escape alone is a key, and the parser lets a Ctrl+C follow it.
    if (last === undefined || last === ESCAPE || last >= 0x80) return false;
    return leavesOpen(input, this.#inSequence && input[0] !== STRING_TERMINATOR);
  }
}

/** The offset of the first Ctrl+C pressed in the typed parts of `input`, or -1. */
function pressedInterrupt(input: Uint8Array, typed: readonly TypedPart[]): number {
  let decoder: TerminalInputDecoder | undefined;
  for (const { start, end } of typed) {
    for (const match of characters(input.subarray(start, end)).matchAll(INTERRUPT_KEY)) {
      const offset = start + match.index;
      if (input[offset] === INTERRUPT) return offset;
      decoder ??= new TerminalInputDecoder();
      const events = decoder.feed(match[0], { atMs: 0 });
      if (events.some((event) => event.type === "key" && isCtrlCInterruptKey(event))) return offset;
    }
  }
  return -1;
}

/** `queued` as inputs that hide nothing in a remainder. */
function unfolded(queued: QueuedInput): readonly QueuedInput[] {
  const parts: QueuedInput[] = [];
  let rest: QueuedInput | null = queued;
  while (rest !== null) {
    const length: number = rest.input.byteLength;
    parts.push(wholeInput(rest.input));
    rest = isInputRemainderEmpty(rest.remainder)
      ? null
      : admittedInput(rest.remainder, rest.remainderArrivalRanges, rest.retainedBytes - length);
  }
  return parts;
}

function wholeInput(input: Uint8Array): QueuedInput {
  return Object.freeze({
    outcome: "input" as const,
    input,
    remainder: new Uint8Array(),
    remainderArrivalRanges: [],
    retainedBytes: input.byteLength,
  });
}

/** What of the typed input in front of the key still counts: the terminal says it only once. */
function reportsIn(parts: readonly Uint8Array[]): readonly Uint8Array[] {
  const input = mergeAdmittedInputs(parts);
  const text = characters(input);
  const release = [...text.matchAll(BUTTON_RELEASE)].at(-1);
  return [...text.matchAll(REPORT), ...(release === undefined ? [] : [release])].map((match) =>
    sliceAdmittedInput(input, match.index, match.index + match[0].length),
  );
}

interface Overtaking {
  /** How many of the first queued reads `reads` replaces. */
  readonly replaced: number;
  readonly reads: readonly QueuedRead[];
}

/**
 * Lets a Ctrl+C that was typed and not read for {@link OVERDUE_MS} overtake what was typed before
 * it, as a terminal in line mode does: that input is dropped, and the key is read next. Who takes
 * the key decides what it does, as always.
 *
 * The `StalledInterruptWatch` is for an app that stands still and reads nothing any more: it ends
 * the app. This is for one that reads on but has too much before the key.
 */
export class InterruptOvertaking {
  /** Where the input stands that was handed out. */
  readonly #position = new InputPosition();
  /** The last input that was looked at and held no such key. */
  #searchedTo = 0n;

  get pasting(): boolean {
    return this.#position.pasting;
  }

  handedOut(input: Uint8Array): void {
    this.#position.pass(input);
  }

  overtake(queue: readonly QueuedRead[], nowMs: number): Overtaking | null {
    const overdue = this.#overdue(queue, nowMs);
    if (overdue === 0) return null;
    const position = this.#position.clone();
    const passed: QueuedRead[] = [];
    const typedBefore: Uint8Array[] = [];
    // The app has the beginning of this paste already, so it gets the rest.
    let pasted: Uint8Array[] = [];
    let inFirstPaste = position.pasting;
    for (const [index, read] of queue.slice(0, overdue).entries()) {
      if (read.outcome !== "input") {
        passed.push(read);
        continue;
      }
      const parts = unfolded(read);
      for (const [part, { input }] of parts.entries()) {
        const { typed, pasteEnd } = position.pass(input);
        if (inFirstPaste) {
          if (pasteEnd !== null) pasted.push(sliceAdmittedInput(input, 0, pasteEnd));
          else if (typed.length === 0) pasted.push(input);
          // The parser gave this paste up and drops the rest of it too.
          else pasted = [];
          inFirstPaste = typed.length === 0;
        }
        const key = pressedInterrupt(input, typed);
        for (const { start, end } of typed) {
          const until = key < 0 ? end : Math.min(end, key);
          if (until > start) typedBefore.push(sliceAdmittedInput(input, start, until));
        }
        if (key < 0) continue;
        const kept = [...this.#sequenceEnd(input), ...pasted, ...reportsIn(typedBefore)];
        return {
          replaced: index + 1,
          reads: [
            ...passed,
            ...kept.map(wholeInput),
            wholeInput(sliceAdmittedInput(input, key, input.byteLength)),
            ...parts.slice(part + 1),
          ],
        };
      }
    }
    this.#searchedTo = arrivalOf(queue[overdue - 1]) ?? this.#searchedTo;
    return null;
  }

  /** How many reads to search: those that waited too long, if one not searched yet may hold the key. */
  #overdue(queue: readonly QueuedRead[], nowMs: number): number {
    let overdue = 0;
    let mayHoldKey = false;
    for (const [index, read] of queue.entries()) {
      if (read.outcome !== "input") continue;
      const range = inputArrivalRanges(read.input)[0];
      if (range?.arrivedAtMs === undefined || nowMs - range.arrivedAtMs < OVERDUE_MS) break;
      overdue = index + 1;
      mayHoldKey ||=
        range.sequenceStartArrival > this.#searchedTo &&
        unfolded(read).some(({ input }) => characters(input).search(INTERRUPT_KEY) >= 0);
    }
    if (mayHoldKey) return overdue;
    this.#searchedTo = arrivalOf(queue[overdue - 1]) ?? this.#searchedTo;
    return 0;
  }

  /** What ends the sequence the parser is in, or it would take the key for a part of it. */
  #sequenceEnd(key: Uint8Array): readonly Uint8Array[] {
    const range = inputArrivalRanges(key)[0];
    if (!this.#position.inSequence || range === undefined) return [];
    const end = Uint8Array.of(STRING_TERMINATOR);
    return [
      withArrivalRanges(end, inputArrivalRange(1, range.sequenceStartArrival, range.arrivedAtMs)),
    ];
  }
}

function arrivalOf(read: QueuedRead | undefined): bigint | undefined {
  return read?.outcome === "input"
    ? inputArrivalRanges(read.input)[0]?.sequenceStartArrival
    : undefined;
}
