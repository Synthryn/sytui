import {
  CJK_UNICODE_WIDTH_RANGES,
  DEFAULT_UNICODE_WIDTH_RANGES,
  EMOJI_VARIATION_WIDTH_RANGES,
  type UnicodeWidthRange,
} from "./unicode-profile-widths.ts";

/** Stable profile identifiers understood by the native text pipeline. */
export type UnicodeProfileId = "sytui-unicode-17-narrow-v1" | "sytui-unicode-17-cjk-wide-v1";

export const UNICODE_PROFILE_IDS = Object.freeze([
  "sytui-unicode-17-narrow-v1",
  "sytui-unicode-17-cjk-wide-v1",
] as const satisfies readonly UnicodeProfileId[]);

export const DEFAULT_UNICODE_PROFILE: UnicodeProfileId = UNICODE_PROFILE_IDS[0];

export function isUnicodeProfileId(value: unknown): value is UnicodeProfileId {
  if (typeof value !== "string") return false;
  for (const profile of UNICODE_PROFILE_IDS) {
    if (profile === value) return true;
  }
  return false;
}

const MARK_PATTERN = /^\p{Mark}$/u;
/** Return the native cell width for one already-segmented grapheme. */
export function unicodeProfileCellWidth(value: string, profile: UnicodeProfileId): number {
  if (!isUnicodeProfileId(profile) || value.length === 0) return 0;
  for (const character of value) {
    if (isLineBreak(character.codePointAt(0) ?? 0)) return 0;
  }
  let width = 0;
  let componentWidth = 0;
  let hasZeroWidthComponent = false;
  let visible = false;
  let regionalIndicators = 0;
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    const characterWidth = unicodeProfileCharacterWidth(codePoint, profile);
    componentWidth = Math.max(componentWidth, characterWidth);
    hasZeroWidthComponent ||= characterWidth === 0;
    if (characterWidth > 0) visible = true;
    width = Math.max(width, characterWidth);
    if (isRegionalIndicator(codePoint)) regionalIndicators += 1;
  }
  const emojiLigature =
    isKeycapSequence(value) || hasEmojiVariationSelector(value) || regionalIndicators >= 2;
  if (emojiLigature) width = Math.max(width, 2);
  if (hasZeroWidthComponent && componentWidth <= 1 && !emojiLigature) width = Math.min(1, width);
  return visible ? width : 1;
}

/** Return profile-aware widths for each runtime grapheme in a string. */
export function unicodeProfileGraphemeWidths(
  value: string,
  profile: UnicodeProfileId,
): readonly number[] {
  if (!isUnicodeProfileId(profile)) return Object.freeze([]);
  const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
  return Object.freeze(
    [...segmenter.segment(value)].map(({ segment }) => unicodeProfileCellWidth(segment, profile)),
  );
}

function unicodeProfileCharacterWidth(codePoint: number, profile: UnicodeProfileId): number {
  const ranges =
    profile === "sytui-unicode-17-cjk-wide-v1"
      ? CJK_UNICODE_WIDTH_RANGES
      : DEFAULT_UNICODE_WIDTH_RANGES;
  const canonicalWidth = lookupUnicodeWidth(codePoint, ranges);
  if (canonicalWidth !== undefined) return canonicalWidth;
  if (
    codePoint < 0x20 ||
    (codePoint >= 0x7f && codePoint < 0xa0) ||
    MARK_PATTERN.test(String.fromCodePoint(codePoint)) ||
    isZeroWidthFormat(codePoint)
  ) {
    return 0;
  }
  return 1;
}

function isZeroWidthFormat(codePoint: number): boolean {
  return (
    (codePoint >= 0xfe00 && codePoint <= 0xfe0f) ||
    (codePoint >= 0xe0100 && codePoint <= 0xe01ef) ||
    codePoint === 0x200b ||
    codePoint === 0x200d ||
    codePoint === 0x2060 ||
    codePoint === 0xfeff
  );
}

function isLineBreak(codePoint: number): boolean {
  return (
    codePoint === 0x0a ||
    codePoint === 0x0b ||
    codePoint === 0x0c ||
    codePoint === 0x0d ||
    codePoint === 0x85 ||
    codePoint === 0x2028 ||
    codePoint === 0x2029
  );
}

function isRegionalIndicator(codePoint: number): boolean {
  return codePoint >= 0x1f1e6 && codePoint <= 0x1f1ff;
}

function hasEmojiVariationSelector(value: string): boolean {
  if (!value.includes("\u{fe0f}")) return false;
  const codePoint = value.codePointAt(0);
  return codePoint !== undefined && isInRange(codePoint, EMOJI_VARIATION_WIDTH_RANGES);
}

function isKeycapSequence(value: string): boolean {
  return /^(?:[0-9#*])(?:\u{fe0f})?\u{20e3}$/u.test(value);
}

function lookupUnicodeWidth(
  codePoint: number,
  ranges: readonly UnicodeWidthRange[],
): 2 | 3 | undefined {
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    const range = ranges[middle];
    if (range === undefined || codePoint < range[0]) {
      high = middle;
    } else if (codePoint > range[1]) {
      low = middle + 1;
    } else {
      return range[2];
    }
  }
  return undefined;
}

function isInRange(
  codePoint: number,
  ranges: readonly (readonly [start: number, end: number])[],
): boolean {
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    const range = ranges[middle];
    if (range === undefined || codePoint < range[0]) {
      high = middle;
    } else if (codePoint > range[1]) {
      low = middle + 1;
    } else {
      return true;
    }
  }
  return false;
}
