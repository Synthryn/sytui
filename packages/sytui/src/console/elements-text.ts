import { sanitizeSytuiReceiptText } from "../core/diagnostic-text.ts";
import { CONSOLE_LIMITS } from "./schema.ts";

/** What stands for text that may not be shown. */
export const WITHHELD = "<redacted>";

/**
 * A shorter hidden value is taken out only where it is the whole text: a password of one letter,
 * taken out of every word, would spoil the page and spell itself by the gaps.
 */
const SHORTEST_PART = 4;
/** The cleaner keeps these, but a record is one line and carries no control codes. */
const LINE_CONTROLS = /[\t\n\r\u2028\u2029]+/gu;

/** What is cleaned at least beyond the longest text shown, so that a secret at its end is still seen. */
const MARGIN: number = CONSOLE_LIMITS.messageBytes;
/** A token or an address that holds a password is known only once its middle or its end is read. */
const KNOWN_LATE = /eyJ|eyI|:\/\//u;

/** Turns text of the app into text an answer may hold. */
export type TextCleaner = (text: string) => string;

/** Up to this length a text is remembered: names, classes and values stand on a page many times. */
const LONGEST_KNOWN = 256;

/** `clean`, which remembers what it was asked. It is made for one answer, and forgets with it. */
function remembering(clean: TextCleaner): TextCleaner {
  const known = new Map<string, string>();
  return (text) => {
    if (text.length > LONGEST_KNOWN) return clean(text);
    let found = known.get(text);
    if (found === undefined) {
      found = clean(text);
      known.set(text, found);
    }
    return found;
  };
}

/**
 * A cleaner that also takes out `masked`, what the password fields hold now. It reads all of a
 * text, and withholds all of it for a known secret anywhere in it.
 */
export function textCleaner(masked: readonly string[]): TextCleaner {
  const cleaned = wholeCleaner(masked);
  return remembering((text) => {
    const clean = cleaned(text);
    return clean.length <= CONSOLE_LIMITS.messageBytes
      ? clean
      : shortened(clean, CONSOLE_LIMITS.messageBytes);
  });
}

/**
 * As `textCleaner`, for text of any length: the app waits while it is cleaned, so no more is read
 * than it takes to show its start.
 */
export function startCleaner(masked: readonly string[]): TextCleaner {
  const whole = textCleaner(masked);
  const cleaned = wholeCleaner(masked);
  // What is taken out can leave a longer text behind: a masked value of four letters becomes ten.
  const margin = masked.reduce((most, { length }) => Math.max(most, length * 3), MARGIN);
  return (text) => {
    if (text.length <= CONSOLE_LIMITS.messageBytes + margin) return whole(text);
    const clean = cleaned(text.slice(0, CONSOLE_LIMITS.messageBytes + margin));
    if (clean === WITHHELD) return clean;
    const most = Math.min(CONSOLE_LIMITS.messageBytes, Math.max(0, clean.length - margin));
    return shortened(clean, beforeTorn(clean, most));
  };
}

const shortened = (text: string, length: number): string =>
  `${text.slice(0, length).toWellFormed()}…`;

/** Where to cut `text`, whose end is missing: at `most`, or before a word that may be a secret. */
export function beforeTorn(text: string, most: number): number {
  let end = most;
  while (isWordPart(text, end)) end += 1;
  if (end < text.length) return most;
  let start = most;
  while (isWordPart(text, start - 1)) start -= 1;
  return KNOWN_LATE.test(text.slice(start)) ? start : most;
}

/** Secrets are written in ASCII; other scripts can go on for pages without a blank. */
function isWordPart(text: string, index: number): boolean {
  const code = text.charCodeAt(index);
  return code > 0x20 && code < 0x7f;
}

function wholeCleaner(masked: readonly string[]): TextCleaner {
  // The longest first: a shorter one inside it would leave the rest standing.
  const hidden = masked.filter((value) => value !== "").toSorted((a, b) => b.length - a.length);
  const withhold = (text: string): string => {
    let left = text;
    for (const value of hidden) {
      if (left.trim() === value.trim()) return WITHHELD;
      if (value.length >= SHORTEST_PART) left = left.replaceAll(value, WITHHELD);
    }
    return left;
  };
  return (text) =>
    text === ""
      ? text
      : // Again after the cleaner: control codes can stand inside the value.
        withhold(sanitizeSytuiReceiptText(withhold(text), Number.POSITIVE_INFINITY)).replace(
          LINE_CONTROLS,
          " ",
        );
}
