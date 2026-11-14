import {
  CJK_UNICODE_WIDTH_RANGES,
  DEFAULT_UNICODE_WIDTH_RANGES,
  EMOJI_PRESENTATION_WIDTH_RANGES,
  EMOJI_VARIATION_WIDTH_RANGES,
  EMOJI_TEXT_VARIATION_WIDTH_RANGES,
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

// General_Category=Mark is too broad: spacing marks retain their native width.
const GRAPHEME_EXTEND_PATTERN = /^\p{Grapheme_Extend}$/u;
const ZERO_WIDTH_PATTERN = /^(?:\p{Grapheme_Extend}|\p{Default_Ignorable_Code_Point})$/u;

interface UnicodeWidthState {
  width: number;
  componentWidth: number;
  hasZeroWidthComponent: boolean;
  visible: boolean;
  regionalIndicators: number;
  previousBaseCodePoint: number | undefined;
  previousBaseWidth: number;
  /** The code point just read is one the emoji variation selector can widen. */
  baseIsAdjacent: boolean;
  emojiPresentation: boolean;
  pendingZwj: boolean;
  pendingRegionalPair: boolean;
}

/** Return the native cell width for one already-segmented grapheme. */
export function unicodeProfileCellWidth(value: string, profile: UnicodeProfileId): number {
  if (!isUnicodeProfileId(profile) || value.length === 0) return 0;
  for (const character of value) {
    if (isLineBreak(character.codePointAt(0) ?? 0)) return 0;
  }
  if (value !== "\t" && isControlGrapheme(value)) {
    return controlEscapeWidth(value);
  }
  const state = unicodeProfileStringWidth(value, profile);
  const emojiLigature =
    value.includes("\u{200d}") ||
    isKeycapSequence(value) ||
    hasEmojiVariationSelector(value) ||
    state.regionalIndicators >= 2;
  if (state.hasZeroWidthComponent && state.componentWidth <= 1 && !emojiLigature) {
    state.width = Math.min(1, state.width);
  }
  return state.visible ? state.width : 1;
}

function unicodeProfileStringWidth(value: string, profile: UnicodeProfileId): UnicodeWidthState {
  const state: UnicodeWidthState = {
    width: 0,
    componentWidth: 0,
    hasZeroWidthComponent: false,
    visible: false,
    regionalIndicators: 0,
    previousBaseCodePoint: undefined,
    previousBaseWidth: 0,
    baseIsAdjacent: false,
    emojiPresentation: false,
    pendingZwj: false,
    pendingRegionalPair: false,
  };
  for (const character of value) {
    updateUnicodeWidthState(state, character.codePointAt(0) ?? 0, profile);
  }
  return state;
}

function updateUnicodeWidthState(
  state: UnicodeWidthState,
  codePoint: number,
  profile: UnicodeProfileId,
): void {
  const characterWidth = unicodeProfileCharacterWidth(codePoint, profile);
  state.componentWidth = Math.max(state.componentWidth, characterWidth);
  state.hasZeroWidthComponent ||= characterWidth === 0;
  if (characterWidth > 0) state.visible = true;
  if (isRegionalIndicator(codePoint)) state.regionalIndicators += 1;
  // The emoji variation selector widens only the character right before it; a combining mark
  // or joiner in between leaves the base as it was.
  const baseWasAdjacent = state.baseIsAdjacent;
  state.baseIsAdjacent = characterWidth > 0;
  if (codePoint === 0xfe0e) return updateTextVariationState(state, profile);
  if (codePoint === 0xfe0f) {
    if (baseWasAdjacent) updateEmojiVariationState(state);
    return;
  }
  if (state.pendingRegionalPair && isRegionalIndicator(codePoint)) {
    state.width -= characterWidth;
    state.pendingRegionalPair = false;
    state.emojiPresentation = true;
    return;
  }
  if (state.pendingZwj) {
    state.pendingZwj = false;
    if (isRegionalIndicator(codePoint)) {
      state.width += characterWidth;
      state.pendingRegionalPair = true;
      state.emojiPresentation = false;
      return;
    }
    if (isEmojiPresentation(codePoint) || isEmojiModifier(codePoint)) {
      state.emojiPresentation = true;
      return;
    }
  }
  if (isEmojiModifier(codePoint) && state.emojiPresentation) return;
  if (codePoint !== 0x200d && GRAPHEME_EXTEND_PATTERN.test(String.fromCodePoint(codePoint))) {
    state.emojiPresentation = false;
  }
  state.width += characterWidth;
  if (codePoint === 0x200d) {
    state.pendingZwj = state.emojiPresentation;
    state.emojiPresentation = false;
    return;
  }
  if (characterWidth > 0) {
    state.previousBaseCodePoint = codePoint;
    state.previousBaseWidth = characterWidth;
  }
  if (isEmojiPresentation(codePoint)) state.emojiPresentation = true;
}

function updateTextVariationState(state: UnicodeWidthState, profile: UnicodeProfileId): void {
  if (
    profile === "sytui-unicode-17-narrow-v1" &&
    state.previousBaseCodePoint !== undefined &&
    isInRange(state.previousBaseCodePoint, EMOJI_TEXT_VARIATION_WIDTH_RANGES)
  ) {
    state.width -= Math.max(0, state.previousBaseWidth - 1);
  }
  state.emojiPresentation = false;
  state.pendingZwj = false;
}

function updateEmojiVariationState(state: UnicodeWidthState): void {
  if (
    state.previousBaseCodePoint !== undefined &&
    isInRange(state.previousBaseCodePoint, EMOJI_VARIATION_WIDTH_RANGES)
  ) {
    state.width += Math.max(0, 2 - state.previousBaseWidth);
    state.emojiPresentation = true;
  }
}

let cachedGraphemeSegmenter: Intl.Segmenter | undefined;

// Constructing an Intl.Segmenter loads locale data; the segmenter is stateless
// across segment() calls, so one instance serves every measurement.
function graphemeSegmenter(): Intl.Segmenter {
  cachedGraphemeSegmenter ??= new Intl.Segmenter("en", { granularity: "grapheme" });
  return cachedGraphemeSegmenter;
}

/** Return profile-aware widths for each runtime grapheme in a string. */
export function unicodeProfileGraphemeWidths(
  value: string,
  profile: UnicodeProfileId,
): readonly number[] {
  if (!isUnicodeProfileId(profile)) return Object.freeze([]);
  return Object.freeze(
    [...graphemeSegmenter().segment(value)].map(({ segment }) =>
      unicodeProfileCellWidth(segment, profile),
    ),
  );
}

function unicodeProfileCharacterWidth(codePoint: number, profile: UnicodeProfileId): number {
  const ranges =
    profile === "sytui-unicode-17-cjk-wide-v1"
      ? CJK_UNICODE_WIDTH_RANGES
      : DEFAULT_UNICODE_WIDTH_RANGES;
  const canonicalWidth = lookupUnicodeWidth(codePoint, ranges);
  if (canonicalWidth !== undefined) return canonicalWidth;
  if (isControl(codePoint) || isZeroWidthCharacter(codePoint)) {
    return 0;
  }
  return 1;
}

function isZeroWidthCharacter(codePoint: number): boolean {
  // unicode-width keeps the Tifinagh Consonant Joiner at one cell.
  if (codePoint === 0x2d7f) return false;
  return (
    ZERO_WIDTH_PATTERN.test(String.fromCodePoint(codePoint)) ||
    (codePoint >= 0x1160 && codePoint <= 0x11a7) ||
    (codePoint >= 0x11a8 && codePoint <= 0x11ff) ||
    (codePoint >= 0xd7b0 && codePoint <= 0xd7c6) ||
    (codePoint >= 0xd7cb && codePoint <= 0xd7fb) ||
    codePoint === 0x0605 ||
    codePoint === 0x070f ||
    codePoint === 0x0890 ||
    codePoint === 0x0891 ||
    codePoint === 0x08e2 ||
    codePoint === 0xa8fa
  );
}

function isControlGrapheme(value: string): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (!isControl(codePoint)) return false;
  }
  return true;
}

function controlEscapeWidth(value: string): number {
  let width = 0;
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    width += codePoint === 0x1b ? 4 : 4 + codePoint.toString(16).length;
  }
  return width;
}

function isControl(codePoint: number): boolean {
  return codePoint < 0x20 || (codePoint >= 0x7f && codePoint < 0xa0);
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

function isEmojiPresentation(codePoint: number): boolean {
  return isInRange(codePoint, EMOJI_PRESENTATION_WIDTH_RANGES);
}

function isEmojiModifier(codePoint: number): boolean {
  return codePoint >= 0x1f3fb && codePoint <= 0x1f3ff;
}

function hasEmojiVariationSelector(value: string): boolean {
  if (!value.includes("\u{fe0f}")) return false;
  const codePoint = value.codePointAt(0);
  return codePoint !== undefined && isInRange(codePoint, EMOJI_VARIATION_WIDTH_RANGES);
}

function isKeycapSequence(value: string): boolean {
  return /^(?:[0-9#*])\u{fe0f}\u{20e3}$/u.test(value);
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
