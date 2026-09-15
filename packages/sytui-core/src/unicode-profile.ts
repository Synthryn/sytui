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

// These are the code points whose Unicode 17 East Asian Width changes from
// narrow to wide under the CJK profile. The native engine uses
// unicode-width's width_cjk table; keeping this bounded table here lets the
// TypeScript selection consumers validate the same profile decision.
const AMBIGUOUS_WIDTH_RANGES: readonly (readonly [number, number])[] = [
  [0xa1, 0xa1],
  [0xa4, 0xa4],
  [0xa7, 0xa7],
  [0xae, 0xae],
  [0xb0, 0xb3],
  [0xb6, 0xb7],
  [0xb9, 0xb9],
  [0xbc, 0xbf],
  [0xd7, 0xd7],
  [0xf7, 0xf7],
  [0x387, 0x387],
  [0x2010, 0x2010],
  [0x2013, 0x2016],
  [0x2018, 0x2019],
  [0x201c, 0x201d],
  [0x2020, 0x2022],
  [0x2024, 0x2027],
  [0x2030, 0x2030],
  [0x2032, 0x2033],
  [0x2035, 0x2035],
  [0x203b, 0x203b],
  [0x203e, 0x203e],
  [0x2074, 0x2074],
  [0x2081, 0x2084],
  [0x20ac, 0x20ac],
  [0x2103, 0x2103],
  [0x2105, 0x2105],
  [0x2109, 0x2109],
  [0x2116, 0x2116],
  [0x2121, 0x2122],
  [0x2150, 0x215e],
  [0x2160, 0x216b],
  [0x2170, 0x2179],
  [0x2189, 0x2189],
  [0x2190, 0x219b],
  [0x21ae, 0x21ae],
  [0x21b8, 0x21b9],
  [0x21ce, 0x21cf],
  [0x21d2, 0x21d2],
  [0x21d4, 0x21d4],
  [0x21e7, 0x21e7],
  [0x2200, 0x2200],
  [0x2202, 0x2204],
  [0x2207, 0x2209],
  [0x220b, 0x220c],
  [0x220f, 0x220f],
  [0x2211, 0x2211],
  [0x2215, 0x2215],
  [0x221a, 0x221a],
  [0x221d, 0x2220],
  [0x2223, 0x222c],
  [0x222e, 0x222e],
  [0x2234, 0x2237],
  [0x223c, 0x223d],
  [0x2241, 0x2241],
  [0x2248, 0x2249],
  [0x224c, 0x224c],
  [0x2252, 0x2252],
  [0x2260, 0x2262],
  [0x2264, 0x2267],
  [0x226a, 0x226b],
  [0x226e, 0x2271],
  [0x2282, 0x2289],
  [0x2295, 0x2295],
  [0x2299, 0x2299],
  [0x22a5, 0x22a5],
  [0x22bf, 0x22bf],
  [0x2312, 0x2312],
  [0x2460, 0x254b],
  [0x2550, 0x2574],
  [0x2580, 0x258f],
  [0x2592, 0x2595],
  [0x25a0, 0x25a1],
  [0x25a3, 0x25a9],
  [0x25b2, 0x25b3],
  [0x25b6, 0x25b7],
  [0x25bc, 0x25bd],
  [0x25c0, 0x25c1],
  [0x25c6, 0x25c8],
  [0x25cb, 0x25cb],
  [0x25ce, 0x25d1],
  [0x25e2, 0x25e5],
  [0x25ef, 0x25ef],
  [0x2605, 0x2606],
  [0x2609, 0x2609],
  [0x260e, 0x260f],
  [0x2616, 0x2617],
  [0x261c, 0x261c],
  [0x261e, 0x261e],
  [0x2640, 0x2640],
  [0x2642, 0x2642],
  [0x2660, 0x2661],
  [0x2663, 0x2665],
  [0x2667, 0x266a],
  [0x266c, 0x266d],
  [0x266f, 0x266f],
  [0x269e, 0x269f],
  [0x26bf, 0x26bf],
  [0x26c6, 0x26cd],
  [0x26cf, 0x26d3],
  [0x26d5, 0x26e1],
  [0x26e3, 0x26e3],
  [0x26e8, 0x26e9],
  [0x26eb, 0x26f1],
  [0x26f4, 0x26f4],
  [0x26f6, 0x26f9],
  [0x26fb, 0x26fc],
  [0x26fe, 0x26ff],
  [0x273d, 0x273d],
  [0x2776, 0x2793],
  [0x2b56, 0x2b59],
  [0x3248, 0x324f],
  [0xe000, 0xf8ff],
  [0xfffd, 0xfffd],
  [0x1f100, 0x1f10c],
  [0x1f110, 0x1f12d],
  [0x1f130, 0x1f169],
  [0x1f170, 0x1f18d],
  [0x1f18f, 0x1f190],
  [0x1f19b, 0x1f1ac],
  [0xf0000, 0xffffd],
  [0x100000, 0x10fffd],
];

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
    value.includes("\u{200d}") ||
    value.includes("\u{20e3}") ||
    value.includes("\u{fe0f}") ||
    regionalIndicators >= 2;
  if (regionalIndicators >= 2) width = 2;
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
  if (
    codePoint < 0x20 ||
    (codePoint >= 0x7f && codePoint < 0xa0) ||
    MARK_PATTERN.test(String.fromCodePoint(codePoint)) ||
    isZeroWidthFormat(codePoint)
  ) {
    return 0;
  }
  if (codePoint === 0x17d8) return 3;
  if (isWideCodePoint(codePoint)) return 2;
  if (profile === "sytui-unicode-17-cjk-wide-v1" && isAmbiguousWidth(codePoint)) return 2;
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

function isWideCodePoint(codePoint: number): boolean {
  return (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    codePoint === 0x2329 ||
    codePoint === 0x232a ||
    (codePoint >= 0x2e80 && codePoint <= 0x303e) ||
    (codePoint >= 0x3040 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe10 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff01 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x1f300 && codePoint <= 0x1faff) ||
    (codePoint >= 0x20000 && codePoint <= 0x3fffd)
  );
}

function isAmbiguousWidth(codePoint: number): boolean {
  return AMBIGUOUS_WIDTH_RANGES.some(([start, end]) => codePoint >= start && codePoint <= end);
}

function isRegionalIndicator(codePoint: number): boolean {
  return codePoint >= 0x1f1e6 && codePoint <= 0x1f1ff;
}
