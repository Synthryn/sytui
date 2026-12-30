/** Signs of Unicode's format characters that are drawn: Arabic, Syriac and Kaithi number marks. */
const DRAWN = String.raw`\u0600-\u0605\u06dd\u070f\u0890\u0891\u08e2\u{110bd}\u{110cd}`;
/** Signs that take the vowel off an Indic letter; a joiner beside one shapes the letters. */
const VIRAMA = String.raw`[\u094d\u09cd\u0a4d\u0acd\u0b4d\u0bcd\u0c4d\u0ccd\u0d4d\u0dca]`;
const EMOJI_JOINER = String.raw`(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\ufe0f])\u200d(?=\p{Extended_Pictographic})`;
const INDIC_JOINER = String.raw`(?<=${VIRAMA})\u200d|\u200d(?=${VIRAMA})`;
const FLAG_TAG = String.raw`(?<=\u{1f3f4}[\u{e0020}-\u{e007e}]*)[\u{e0020}-\u{e007f}]`;
/**
 * Bidi controls, blank Hangul fillers and other characters that draw nothing, which can reorder or
 * hide text. Kept: what spelling needs (ZWNJ, the joiner beside a virama) and the joiner and tags
 * that hold one emoji together.
 */
const INVISIBLE = new RegExp(
  String.raw`(?![\u200c${DRAWN}]|${EMOJI_JOINER}|${INDIC_JOINER}|${FLAG_TAG})[\p{Cf}\u115f\u1160\u3164\uffa0]`,
  "gu",
);

export function withoutInvisible(text: string): string {
  return text.replace(INVISIBLE, "");
}

/**
 * Text from outside the program made safe to write to the terminal yourself (`console.log`,
 * `process.stdout.write`): every C0, DEL and C1 control except newline and tab is removed, so
 * it cannot start an escape sequence, and so are direction controls and other characters that
 * draw nothing, so the line reads as what it is. Components take care of such text on their own.
 */
export function terminalSafe(text: string): string {
  return withoutInvisible(text.replace(/(?![\n\t])\p{Cc}/gu, ""));
}
