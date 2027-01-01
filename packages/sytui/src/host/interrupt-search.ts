import { isCtrlCInterruptKey, isLoneInterrupt } from "./interrupt-key.ts";
import { inputArrivalRanges } from "./stdio-utils.ts";
import { TerminalInputDecoder } from "./terminal-input-decoder.ts";

/** The parser gives up a paste after this silence, and what follows it until the next one. */
const PASTE_LOST_MS = 5_000;
/** More bytes than any report of a key has. */
export const LONGEST_KEY = 64;

const CTRL_C = "\u0003";
const ESC = "\u001b";
const PASTE_START = `${ESC}[200~`;
const PASTE_END = `${ESC}[201~`;
/**
 * The byte, or a report of the C key in the Kitty protocol or xterm's, with its modifiers and event.
 * Every repetition is bounded: megabytes of digits are searched in proportion to their length.
 */
const INTERRUPT_KEY = new RegExp(
  String.raw`\u0003|${ESC}\[[\d:]{0,24}99[\d:]{0,24};(?<held>\d{1,5})(?<event>:\d{1,5})?[\d:;]{0,64}u|${ESC}\[27;(?<xtermHeld>\d{1,5});99~`,
  "gu",
);
const BEGUN_KEY = new RegExp(String.raw`${ESC}(?:\[[\d:;]*)?$`, "u");
const CONTROL_BIT = 4;
const RELEASED = ":3";

/** One character per byte, so that an index is an offset. */
export function characters(input: Uint8Array): string {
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
  /** The end of the input before, if a key may have begun there. */
  readonly begunKey: string;
}

/** Where the input stands at the end of a chunk, as far as that decides how the next one is read. */
export class InputPosition {
  #paste: "none" | "open" | "lost" = "none";
  #begunMarker = "";
  #begunKey = "";
  #atMs: number | undefined;

  get pasting(): boolean {
    return this.#paste !== "none";
  }

  clone(): InputPosition {
    const copy = new InputPosition();
    copy.#paste = this.#paste;
    copy.#begunMarker = this.#begunMarker;
    copy.#begunKey = this.#begunKey;
    copy.#atMs = this.#atMs;
    return copy;
  }

  /** `atMs`: when the input arrived, if its arrival ranges do not say it. */
  pass(input: Uint8Array, atMs?: number): Passage {
    this.#loseSilentPaste(input, atMs);
    const text = this.#begunMarker + characters(input);
    const carried = this.#begunMarker.length;
    const begunKey = this.#begunKey;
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
    this.#begunMarker = begunMarker(text, this.pasting ? PASTE_END : PASTE_START);
    this.#begunKey = this.pasting ? "" : keyBegunIn(input, typed.at(-1), begunKey);
    return { typed, pasteEnd, begunKey };
  }

  #loseSilentPaste(input: Uint8Array, arrivedAtMs: number | undefined): void {
    const ranges = inputArrivalRanges(input);
    const since = this.#atMs;
    const atMs = arrivedAtMs ?? ranges[0]?.arrivedAtMs;
    this.#atMs = arrivedAtMs ?? ranges.at(-1)?.arrivedAtMs;
    if (!this.pasting) return;
    if (since !== undefined && atMs !== undefined && atMs - since >= PASTE_LOST_MS) {
      this.#paste = this.#paste === "open" ? "lost" : "none";
    }
    if (this.#paste === "lost" && isLoneInterrupt(input)) this.#paste = "none";
    if (!this.pasting) this.#begunMarker = "";
  }
}

function keyBegunIn(input: Uint8Array, last: TypedPart | undefined, before: string): string {
  if (last === undefined) return "";
  const end = characters(input.subarray(Math.max(last.start, last.end - LONGEST_KEY), last.end));
  const text = last.start === 0 && end.length < LONGEST_KEY ? before + end : end;
  return BEGUN_KEY.exec(text.slice(-LONGEST_KEY))?.[0] ?? "";
}

/** Whether a Ctrl+C can be in `text`, pressed or pasted. */
export function mayHoldInterrupt(text: string): boolean {
  return text.search(INTERRUPT_KEY) >= 0;
}

/**
 * The offset of the first Ctrl+C pressed in the typed parts of `input`; below zero if the key began
 * in the input before. Only what can be that key is parsed: megabytes may wait.
 */
export function pressedInterrupt(input: Uint8Array, { typed, begunKey }: Passage): number | null {
  for (const { start, end } of typed) {
    const before = start === 0 ? begunKey : "";
    const text = before + characters(input.subarray(start, end));
    for (const match of text.matchAll(INTERRUPT_KEY)) {
      if (isPressedInterrupt(match)) return start + match.index - before.length;
    }
  }
  return null;
}

function isPressedInterrupt({ 0: key, groups }: RegExpMatchArray): boolean {
  if (key === CTRL_C) return true;
  const held = Number(groups?.["held"] ?? groups?.["xtermHeld"]) - 1;
  if ((held & CONTROL_BIT) === 0 || groups?.["event"] === RELEASED) return false;
  return new TerminalInputDecoder()
    .feed(key, { atMs: 0 })
    .some((event) => event.type === "key" && isCtrlCInterruptKey(event));
}
