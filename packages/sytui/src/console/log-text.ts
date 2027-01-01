import { replaceTerminalControls, sanitizeSytuiReceiptText } from "../core/diagnostic-text.ts";
import { beforeTorn } from "./elements-text.ts";
import { CONSOLE_LIMITS } from "./schema.ts";

export const REDACTED = "<redacted>";

/** What is cleaned beyond the longest message, so that a secret cut off at its end is still seen. */
const MARGIN = 2048;
/** What is left out at the end of a shortened text: it may be the first half of a secret. */
const TORN = 1024;

/** How much of a text is looked at: the app waits while it is cleaned. */
export const LONGEST_READ = CONSOLE_LIMITS.messageBytes + MARGIN;

/** Without control codes; line ends are `\n`. */
export function plainText(value: string): string {
  return replaceTerminalControls(value).replace(/\r\n?/gu, "\n");
}

/**
 * `value` without control codes, known secrets and what masked fields hold. `masked` is null where
 * that could not be told: nothing of the text is kept then.
 */
export function cleanText(value: string, masked: readonly string[] | null): string {
  if (masked === null) return REDACTED;
  const long = value.length > LONGEST_READ;
  const read = long ? value.slice(0, LONGEST_READ) : value;
  // Secrets are looked for first: a masked value of one letter would break the words they start with.
  const clean = sanitizeSytuiReceiptText(read, Number.POSITIVE_INFINITY).replace(/\r\n?/gu, "\n");
  const text = withoutMasked(clean, masked);
  if (!long || text === REDACTED) return text;
  // Escaped inside quotes a value can be twice as long.
  const torn = masked.reduce((most, one) => Math.max(most, one.length * 2), TORN);
  return text.slice(0, beforeTorn(text, Math.max(0, text.length - torn)));
}

/** A shorter value is taken out only where it is a whole word: the gaps would give it away. */
const SHORTEST_PART = 4;

/**
 * `text` with every word that holds a masked value replaced. The whole word goes, because a field
 * shows a typed letter one frame after its handler could print it.
 */
export function withoutMasked(text: string, masked: readonly string[]): string {
  let left = text;
  for (const value of masked) {
    const part = value.length >= SHORTEST_PART;
    for (const form of printedForms(value)) left = withoutWords(left, form, part);
  }
  return left;
}

/** `value` as it can appear in printed text: as it is, or escaped inside a quoted string. */
function printedForms(value: string): ReadonlySet<string> {
  if (value.trim() === "") return new Set();
  const forms = new Set([
    value,
    sanitizeSytuiReceiptText(value, Number.POSITIVE_INFINITY),
    value.replaceAll("\\", "\\\\"),
    value.replace(/[\\']/gu, String.raw`\$&`),
    JSON.stringify(value).slice(1, -1),
  ]);
  // The cleaner gives this for a value that is a known kind of secret.
  if (value !== REDACTED) forms.delete(REDACTED);
  return forms;
}

function withoutWords(text: string, value: string, part: boolean): string {
  let at = text.indexOf(value);
  if (at < 0) return text;
  let kept = "";
  let from = 0;
  for (; at >= 0; at = text.indexOf(value, at)) {
    const after = at + value.length;
    if (!part && (isLetter(text, at - 1) || isLetter(text, after))) {
      at += 1;
      continue;
    }
    let start = at;
    while (start > from && !isSpace(text, start - 1)) start -= 1;
    let end = after;
    while (end < text.length && !isSpace(text, end)) end += 1;
    kept += text.slice(from, start) + REDACTED;
    from = end;
    at = end;
  }
  return kept + text.slice(from);
}

function isSpace(text: string, index: number): boolean {
  return /\s/u.test(text.charAt(index));
}

function isLetter(text: string, index: number): boolean {
  return /[\p{L}\p{N}]/u.test(text.charAt(index));
}

/** The start of `text` that fits into `bytes` of UTF-8, never half a character. */
export function cutToBytes(text: string, bytes: number): string {
  if (text.length * 3 <= bytes || Buffer.byteLength(text) <= bytes) return text;
  return text.slice(0, new TextEncoder().encodeInto(text, new Uint8Array(bytes)).read);
}
