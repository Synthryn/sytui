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

/** Turns text of the app into text an answer may hold. */
export type TextCleaner = (text: string) => string;

/** A cleaner that also takes out `masked`, what the password fields hold now. */
export function textCleaner(masked: readonly string[]): TextCleaner {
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
  return (text) => {
    if (text === "") return text;
    // Again after the cleaner: control codes can stand inside the value.
    const clean = withhold(
      sanitizeSytuiReceiptText(withhold(text), Number.POSITIVE_INFINITY),
    ).replace(LINE_CONTROLS, " ");
    return clean.length <= CONSOLE_LIMITS.messageBytes
      ? clean
      : `${clean.slice(0, CONSOLE_LIMITS.messageBytes).toWellFormed()}…`;
  };
}
