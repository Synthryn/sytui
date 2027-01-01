import { isInputRemainderEmpty } from "./input-remainder.ts";
import {
  characters,
  InputPosition,
  LONGEST_KEY,
  mayHoldInterrupt,
  pressedInterrupt,
} from "./interrupt-search.ts";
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

/** A Ctrl+C unread for this long is no longer kept behind what was typed before it. */
const OVERDUE_MS = 5_000;
/**
 * Brings the parser to rest from every state but a paste, and is no key in any: two bytes that no
 * sequence, mouse report or character goes on with, and the terminator of a string.
 */
const TO_REST = [0xff, 0xff, 0x9c];

const ESC = "\u001b";
const BEL = "\u0007";
/** The one-byte terminator ends a string too. */
const IN_STRING = String.raw`[^${BEL}${ESC}\u009c]*`;
/** What the terminal says by itself: an answer, a control string, or that it gained or lost the focus. */
const REPORT = new RegExp(
  String.raw`${ESC}(?:\]${IN_STRING}(?:${BEL}|${ESC}\\)|[P_]${IN_STRING}${ESC}\\|\[[?>=]?[\d:;]*\$?[cnRtyIO]|\[\?[\d;]*u)`,
  "gu",
);
const BUTTON_RELEASE = new RegExp(String.raw`${ESC}\[<[\d;]*m`, "gu");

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
  /** The parser is at rest: the last that was handed out brought it there. */
  #atRest = false;
  /** The last input that was looked at and held no such key. */
  #searchedTo = 0n;

  get pasting(): boolean {
    return this.#position.pasting;
  }

  handedOut(input: Uint8Array): void {
    this.#position.pass(input);
    this.#atRest = TO_REST.every((byte, index) => input.at(index - TO_REST.length) === byte);
  }

  overtake(queue: readonly QueuedRead[], nowMs: number): Overtaking | null {
    const overdue = this.#overdue(queue, nowMs);
    if (overdue === 0) return null;
    const position = this.#position.clone();
    const passed: QueuedRead[] = [];
    let typedBefore: Uint8Array[] = [];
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
        const passage = position.pass(input);
        const { typed, pasteEnd } = passage;
        if (inFirstPaste) {
          if (pasteEnd !== null) pasted.push(sliceAdmittedInput(input, 0, pasteEnd));
          else if (typed.length === 0) pasted.push(input);
          // The parser gave this paste up and drops the rest of it too.
          else pasted = [];
          inFirstPaste = typed.length === 0;
        }
        const key = pressedInterrupt(input, passage);
        for (const { start, end } of typed) {
          const until = key === null ? end : Math.min(end, key);
          if (until > start) typedBefore.push(sliceAdmittedInput(input, start, until));
        }
        if (key === null) continue;
        const pressed = [sliceAdmittedInput(input, Math.max(0, key), input.byteLength)];
        if (key < 0) {
          const before = mergeAdmittedInputs(typedBefore);
          const start = before.byteLength + key;
          // The app has the beginning of the key already, so nothing stands before the rest.
          if (start < 0) return null;
          typedBefore = [sliceAdmittedInput(before, 0, start)];
          pressed.unshift(sliceAdmittedInput(before, start, before.byteLength));
        }
        const kept = [...pasted, ...reportsIn(typedBefore)];
        return {
          replaced: index + 1,
          reads: [
            ...passed,
            ...kept.map(wholeInput),
            ...(this.#atRest && kept.length === 0 ? [] : [wholeInput(toRest(input))]),
            wholeInput(mergeAdmittedInputs(pressed)),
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
    let before = "";
    for (const [index, read] of queue.entries()) {
      if (read.outcome !== "input") continue;
      const range = inputArrivalRanges(read.input)[0];
      if (range?.arrivedAtMs === undefined || nowMs - range.arrivedAtMs < OVERDUE_MS) break;
      overdue = index + 1;
      if (mayHoldKey) continue;
      const isNew = range.sequenceStartArrival > this.#searchedTo;
      for (const { input } of unfolded(read)) {
        mayHoldKey ||= isNew && mayHoldInterrupt(before + characters(input));
        before = (before + characters(input.subarray(-LONGEST_KEY))).slice(-LONGEST_KEY);
      }
    }
    if (mayHoldKey) return overdue;
    this.#searchedTo = arrivalOf(queue[overdue - 1]) ?? this.#searchedTo;
    return 0;
  }
}

/** What goes before a key, or a parser in the middle of something would take the key for a part of it. */
function toRest(key: Uint8Array): Uint8Array {
  const range = inputArrivalRanges(key)[0];
  return withArrivalRanges(
    Uint8Array.from(TO_REST),
    range === undefined
      ? []
      : inputArrivalRange(TO_REST.length, range.sequenceStartArrival, range.arrivedAtMs),
  );
}

function arrivalOf(read: QueuedRead | undefined): bigint | undefined {
  return read?.outcome === "input"
    ? inputArrivalRanges(read.input)[0]?.sequenceStartArrival
    : undefined;
}
