import { parseTerminalColor, type Ansi16ColorName } from "./style-validation-primitives.ts";
import { CSS_NAMED_COLORS } from "./css-named-colors.ts";
import { linearToByte, oklchToTruecolor } from "./tailwind-colors.ts";

type Rgb = Readonly<{ readonly red: number; readonly green: number; readonly blue: number }>;
type Rgba = Rgb & Readonly<{ readonly alpha: number }>;

export const DEFAULT_STYLE_CONTRAST_RATIO = 4.5;

export interface StyleContrastResult {
  readonly foreground: string;
  readonly background: string;
  /** `null` when the ratio could not be computed. */
  readonly ratio: number | null;
  /** `null` when the ratio could not be computed, which is not the same as readable. */
  readonly readable: boolean | null;
}

/**
 * Takes `#rgb`, `#rrggbb` (with alpha), CSS named colors, `rgb()`, `hsl()`, `hwb()`, `lab()`,
 * `lch()`, `oklab()`, `oklch()`, `color-mix()` in `srgb` or `oklab`, and terminal color literals
 * such as `ansi16:red`: a bare name is the CSS color, as the engine draws it. A translucent
 * foreground is mixed over the background. A translucent background, a terminal-default or semantic
 * color and any other value give `null`.
 */
export function assessStyleContrast(
  foreground: string,
  background: string,
  minimumRatio = DEFAULT_STYLE_CONTRAST_RATIO,
): StyleContrastResult {
  if (!Number.isFinite(minimumRatio) || minimumRatio < 1) {
    throw new RangeError("minimum style contrast ratio must be finite and at least one");
  }
  const above = colorForContrast(foreground);
  const under = colorForContrast(background);
  const ratio =
    above === null || under === null || under.alpha < 1
      ? null
      : contrastRatio(mix(above, under), under);
  return Object.freeze({
    foreground,
    background,
    ratio,
    readable: ratio === null ? null : ratio >= minimumRatio,
  });
}

export function styleContrastRatio(foreground: string, background: string): number | null {
  return assessStyleContrast(foreground, background).ratio;
}

/** Black or white, whichever reads better on `background`; `null` when its color is not known. */
export function readableTextOn(background: string): "#000000" | "#ffffff" | null {
  const black = styleContrastRatio("#000000", background);
  const white = styleContrastRatio("#ffffff", background);
  if (black === null || white === null) return null;
  return black > white ? "#000000" : "#ffffff";
}

/** `share` of `above` over `under`, as `#rrggbb`; `null` when either color is not known. */
export function mixStyleColors(above: string, under: string, share: number): string | null {
  const top = colorForContrast(above);
  const base = colorForContrast(under);
  if (top === null || base === null) return null;
  const { red, green, blue } = mix({ ...top, alpha: top.alpha * share }, base);
  return `#${[red, green, blue]
    .map((channel) => Math.round(channel).toString(16).padStart(2, "0"))
    .join("")}`;
}

export interface ThemeContrastResult extends StyleContrastResult {
  /** Token names without `--color-`; `foreground` and `background` hold their values. */
  readonly foregroundToken: string;
  readonly backgroundToken: string;
  readonly minimumRatio: number;
}

/** Text tokens and the surfaces they are written on. */
const TEXT_PAIRS = [
  ["foreground", "background"],
  ["foreground", "card"],
  ["card-foreground", "card"],
  ["popover-foreground", "popover"],
  ["primary-foreground", "primary"],
  ["secondary-foreground", "secondary"],
  ["accent-foreground", "accent"],
  ["destructive-foreground", "destructive"],
  ["muted-foreground", "background"],
  ["muted-foreground", "card"],
  ["muted-foreground", "muted"],
  ["ring-foreground", "ring"],
  ["focus-foreground", "focus"],
  ["foreground", "hover"],
  ["sidebar-foreground", "sidebar"],
  ["sidebar-primary-foreground", "sidebar-primary"],
  ["sidebar-accent-foreground", "sidebar-accent"],
] as const;

/** Edges and focus marks, which need 3 to 1. */
const NON_TEXT_PAIRS = [
  ["border", "background"],
  ["border", "card"],
  ["input", "background"],
  ["input", "card"],
  ["ring", "background"],
  ["ring", "card"],
  ["focus", "background"],
  ["focus", "card"],
  ["sidebar-border", "sidebar"],
  ["sidebar-ring", "sidebar"],
] as const;

/**
 * Checks the color pairs of a theme of `--color-*` variables: text at 4.5 to 1, borders and focus
 * rings at 3 to 1. A pair whose two tokens are not both declared is left out.
 */
export function assessThemeContrast(
  theme: Readonly<Record<string, string>>,
): readonly ThemeContrastResult[] {
  const results: ThemeContrastResult[] = [];
  const check = (pairs: readonly (readonly [string, string])[], minimumRatio: number): void => {
    for (const [foregroundToken, backgroundToken] of pairs) {
      const foreground = theme[`--color-${foregroundToken}`];
      const background = theme[`--color-${backgroundToken}`];
      if (foreground === undefined || background === undefined) continue;
      results.push(
        Object.freeze({
          ...assessStyleContrast(foreground, background, minimumRatio),
          foregroundToken,
          backgroundToken,
          minimumRatio,
        }),
      );
    }
  };
  check(TEXT_PAIRS, DEFAULT_STYLE_CONTRAST_RATIO);
  check(NON_TEXT_PAIRS, 3);
  return Object.freeze(results);
}

/**
 * The entry of the sixteen a terminal of 16 colours draws `color` as. The same rule as the engine's
 * `nearest_ansi16` (crates/sytui-engine-frame/src/render/color.rs): a colour with a hue keeps it.
 */
export function ansi16Entry({ red, green, blue }: Rgb): number {
  const least = Math.min(red, green, blue);
  const span = Math.max(red, green, blue) - least;
  const share = (channel: number, part: number): number =>
    (channel - least) * part >= span ? 1 : 0;
  // Orange and brown are shades of yellow there.
  const brown = red > green && green > blue;
  const hue = share(red, 2) | (share(green, brown ? 3 : 2) << 1) | (share(blue, 2) << 2);
  let best = 0;
  let nearest = Number.POSITIVE_INFINITY;
  for (const [index, entry] of ANSI16_COLORS.entries()) {
    if (span >= 72 && index !== hue && index !== (hue | 8)) continue;
    const distance = (red - entry.red) ** 2 + (green - entry.green) ** 2 + (blue - entry.blue) ** 2;
    if (distance < nearest) [best, nearest] = [index, distance];
  }
  return best;
}

/** The colour of the standard palette a terminal of 16 colours draws `value` as, `#rrggbb`. */
export function ansi16Drawn(value: string): string | null {
  const color = colorForContrast(value);
  const entry = color === null ? undefined : ANSI16_COLORS[ansi16Entry(color)];
  if (entry === undefined) return null;
  const { red, green, blue } = entry;
  return `#${[red, green, blue].map((part) => part.toString(16).padStart(2, "0")).join("")}`;
}

/** The channels of a CSS or terminal colour; `alpha` is 0 to 1. `null` when not known. */
export function colorForContrast(value: string): Rgba | null {
  const normalized = value.trim().toLowerCase();
  if (normalized === "transparent") return { red: 0, green: 0, blue: 0, alpha: 0 };
  if (normalized.startsWith("color-mix(")) return colorMix(normalized);
  const parsed =
    parseTerminalColor(CSS_NAMED_COLORS.get(normalized) ?? normalized) ?? cssColor(normalized);
  if (parsed === null || parsed.kind === "default") return null;
  if (parsed.kind === "ansi16") return { ...ANSI16_PALETTE[parsed.name], alpha: 1 };
  if (parsed.kind === "ansi256") return { ...xtermColor(parsed.index), alpha: 1 };
  return { ...parsed, alpha: (parsed.alpha ?? 255) / 255 };
}

/** CSS `color-mix()` in `srgb` or `oklab`; another colour space is not computed. */
function colorMix(value: string): Rgba | null {
  const call = /^color-mix\(\s*in (srgb|oklab)\s*,(.*)\)$/su.exec(value);
  // Commas inside a nested colour function do not separate the two colours.
  const parts = call?.[2]?.split(/,(?![^()]*(?:\([^()]*\)[^()]*)*\))/u);
  if (parts?.length !== 2) return null;
  const [first, second] = parts.map((part) => {
    const share = /\s(\d+(?:\.\d+)?)%\s*$/u.exec(part);
    return {
      color: colorForContrast(share === null ? part : part.slice(0, share.index)),
      share: share === null ? null : Number(share[1]) / 100,
    };
  });
  if (!first?.color || !second?.color) return null;
  const share = first.share ?? 1 - (second.share ?? 0.5);
  const rest = second.share ?? 1 - share;
  const total = share + rest;
  if (total <= 0) return null;
  // Colours are interpolated premultiplied, and shares under 100% leave the mix translucent.
  const alpha = (first.color.alpha * share + second.color.alpha * rest) / total;
  const weight = alpha === 0 ? 0 : (first.color.alpha * share) / total / alpha;
  const inOklab = call?.[1] === "oklab";
  const from = inOklab ? oklab(first.color) : channels(first.color);
  const to = inOklab ? oklab(second.color) : channels(second.color);
  const [x, y, z] = [0, 1, 2].map((at) => (from[at] ?? 0) * weight + (to[at] ?? 0) * (1 - weight));
  const mixed = inOklab
    ? colorForContrast(oklabAsOklch(`${(Math.min(1, x ?? 0) * 100).toFixed(4)}%`, y ?? 0, z ?? 0))
    : { red: Math.round(x ?? 0), green: Math.round(y ?? 0), blue: Math.round(z ?? 0) };
  return mixed === null ? null : { ...mixed, alpha: alpha * Math.min(1, total) };
}

function channels(color: Rgb): readonly [number, number, number] {
  return [color.red, color.green, color.blue];
}

function oklab(color: Rgb): readonly [number, number, number] {
  const [red = 0, green = 0, blue = 0] = channels(color).map(linearChannel);
  const l = Math.cbrt(0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue);
  const m = Math.cbrt(0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue);
  const s = Math.cbrt(0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** The hue, saturation and lightness of CSS `hsl()` as byte channels. */
function hslChannels(
  hue: number,
  saturation: number,
  lightness: number,
): readonly [number, number, number] {
  const channel = (offset: number): number => {
    const k = (offset + hue / 30) % 12;
    const amount = saturation * Math.min(lightness, 1 - lightness);
    return Math.round((lightness - amount * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255);
  };
  return [channel(0), channel(8), channel(4)];
}

/** `oklab()` as the `oklch()` literal of the same colour. */
function oklabAsOklch(lightness: string, a: number, b: number): string {
  const hue = ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
  return `oklch(${lightness} ${Math.hypot(a, b).toFixed(6)} ${hue.toFixed(4)})`;
}

/** The CSS forms a terminal color literal does not cover. */
function cssColor(value: string): ReturnType<typeof parseTerminalColor> {
  if (/^#[0-9a-f]{3,4}$/u.test(value)) {
    return parseTerminalColor(value.replace(/[0-9a-f]/gu, "$&$&"));
  }
  const call = /^(rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(([^()]*)\)$/u.exec(value);
  if (call === null) return null;
  const parts = (call[2] ?? "").split(/[\s,/]+/u).filter(Boolean);
  if (parts.length !== 3 && parts.length !== 4) return null;
  const alpha = parts[3] === undefined ? 1 : cssNumber(parts[3], 1);
  if (alpha === null) return null;
  const color = opaqueColor(call[1] ?? "", parts);
  return color?.kind === "truecolor"
    ? { ...color, alpha: Math.min(1, Math.max(0, alpha)) * 255 }
    : null;
}

/** `a` or `b` of `oklab()`, where a percentage is of 0.4. */
function oklabAxis(part: string): number {
  return part.endsWith("%") ? (Number(part.slice(0, -1)) / 100) * 0.4 : Number(part);
}

/** The colour a CSS colour function names, without its alpha. */
function opaqueColor(
  name: string,
  parts: readonly string[],
): ReturnType<typeof parseTerminalColor> {
  const [first = "", second = "", third = ""] = parts;
  if (name === "oklch" || name === "oklab") {
    const lightness = first.endsWith("%") ? first : `${Number(first) * 100}%`;
    const literal = oklchToTruecolor(
      name === "oklch"
        ? `oklch(${lightness} ${second} ${third.replace(/deg$/u, "")})`
        : oklabAsOklch(lightness, oklabAxis(second), oklabAxis(third)),
    );
    return literal === null ? null : parseTerminalColor(literal);
  }
  if (name === "lab" || name === "lch") return cieColor(name, first, second, third);
  if (name === "hwb") {
    const hue = hueDegrees(first);
    const white = cssNumber(second, 1);
    const black = cssNumber(third, 1);
    if (hue === null || white === null || black === null) return null;
    const mixed = hslChannels(hue, 1, 0.5).map((channel) =>
      white + black >= 1
        ? Math.round((white / (white + black)) * 255)
        : Math.round(channel * (1 - white - black) + white * 255),
    );
    const [red = 0, green = 0, blue = 0] = mixed;
    return { kind: "truecolor", red, green, blue };
  }
  if (name.startsWith("hsl")) {
    const hue = hueDegrees(first);
    const saturation = cssNumber(second.replace(/%$/u, ""), 100);
    const lightness = cssNumber(third.replace(/%$/u, ""), 100);
    if (hue === null || saturation === null || lightness === null) return null;
    const [red, green, blue] = hslChannels(hue, saturation / 100, lightness / 100);
    return { kind: "truecolor", red, green, blue };
  }
  const [red = null, green = null, blue = null] = parts
    .slice(0, 3)
    .map((part) => cssNumber(part, 255));
  if (red === null || green === null || blue === null) return null;
  return { kind: "truecolor", red, green, blue };
}

const HUE_UNITS: Readonly<Record<string, number>> = {
  "": 1,
  deg: 1,
  grad: 0.9,
  rad: 180 / Math.PI,
  turn: 360,
};

/** A CSS hue as degrees in `[0, 360)`. */
function hueDegrees(part: string): number | null {
  const unit = /(?:deg|grad|rad|turn)$/u.exec(part)?.[0] ?? "";
  const number = part.slice(0, part.length - unit.length);
  const degrees = Number(number) * (HUE_UNITS[unit] ?? 1);
  return number === "" || !Number.isFinite(degrees) ? null : ((degrees % 360) + 360) % 360;
}

/** An axis of `lab()` or `lch()`, where a percentage is of `whole`. */
function cieAxis(part: string, whole: number): number {
  return part.endsWith("%") ? (Number(part.slice(0, -1)) / 100) * whole : Number(part);
}

/** The inverse of CIE Lab's compression of one axis. */
function unfoldCie(value: number): number {
  return value ** 3 > 216 / 24389 ? value ** 3 : (116 * value - 16) / (24389 / 27);
}

/** CIE `lab()` or `lch()`, relative to D50, as sRGB (CSS Color 4). */
function cieColor(
  name: "lab" | "lch",
  first: string,
  second: string,
  third: string,
): ReturnType<typeof parseTerminalColor> {
  const lightness = cssNumber(first, 100);
  let a: number;
  let b: number;
  if (name === "lab") {
    a = cieAxis(second, 125);
    b = cieAxis(third, 125);
  } else {
    const hue = hueDegrees(third);
    if (hue === null) return null;
    const chroma = Math.max(0, cieAxis(second, 150));
    a = chroma * Math.cos((hue * Math.PI) / 180);
    b = chroma * Math.sin((hue * Math.PI) / 180);
  }
  if (lightness === null || !Number.isFinite(a) || !Number.isFinite(b)) return null;
  const middle = (lightness + 16) / 116;
  const x50 = unfoldCie(middle + a / 500) * (0.3457 / 0.3585);
  const y50 = unfoldCie(middle);
  const z50 = unfoldCie(middle - b / 200) * ((1 - 0.3457 - 0.3585) / 0.3585);
  // Bradford adaptation from D50 to the D65 white of sRGB.
  const x = 0.9554734 * x50 - 0.0230985 * y50 + 0.0632593 * z50;
  const y = -0.0283697 * x50 + 1.009995 * y50 + 0.0210414 * z50;
  const z = 0.012314 * x50 - 0.0205077 * y50 + 1.3303659 * z50;
  const [red = 0, green = 0, blue = 0] = [
    3.2409699 * x - 1.5373832 * y - 0.4986108 * z,
    -0.9692436 * x + 1.8759675 * y + 0.0415551 * z,
    0.0556301 * x - 0.203977 * y + 1.0569715 * z,
  ].map(linearToByte);
  return { kind: "truecolor", red, green, blue };
}

/** A number, or a percentage of `whole`. */
function cssNumber(part: string, whole: number): number | null {
  const percent = part.endsWith("%");
  const number = Number(percent ? part.slice(0, -1) : part);
  if (part === "" || !Number.isFinite(number)) return null;
  return Math.min(whole, Math.max(0, percent ? (number / 100) * whole : number));
}

function mix(above: Rgba, under: Rgb): Rgb {
  const channel = (top: number, bottom: number): number =>
    Math.round(top * above.alpha + bottom * (1 - above.alpha));
  return {
    red: channel(above.red, under.red),
    green: channel(above.green, under.green),
    blue: channel(above.blue, under.blue),
  };
}

function contrastRatio(foreground: Rgb, background: Rgb): number {
  const foregroundLuminance = relativeLuminance(foreground);
  const backgroundLuminance = relativeLuminance(background);
  const lighter = Math.max(foregroundLuminance, backgroundLuminance);
  const darker = Math.min(foregroundLuminance, backgroundLuminance);
  return (lighter + 0.05) / (darker + 0.05);
}

function relativeLuminance(value: Rgb): number {
  const red = linearChannel(value.red);
  const green = linearChannel(value.green);
  const blue = linearChannel(value.blue);
  return red * 0.2126 + green * 0.7152 + blue * 0.0722;
}

function linearChannel(value: number): number {
  const channel = value / 255;
  return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function xtermColor(index: number): Rgb {
  if (index < 16) {
    const color = ANSI16_COLORS[index];
    if (color !== undefined) return color;
  }
  if (index < 232) {
    const cubeIndex = index - 16;
    const red = XTERM_CUBE_LEVELS[Math.floor(cubeIndex / 36)];
    const green = XTERM_CUBE_LEVELS[Math.floor((cubeIndex % 36) / 6)];
    const blue = XTERM_CUBE_LEVELS[cubeIndex % 6];
    if (red !== undefined && green !== undefined && blue !== undefined) {
      return Object.freeze({ red, green, blue });
    }
  }
  const gray =
    XTERM_GRAYSCALE_START + (Math.max(232, Math.min(index, 255)) - 232) * XTERM_GRAYSCALE_STEP;
  return Object.freeze({ red: gray, green: gray, blue: gray });
}

const ANSI16_PALETTE: Readonly<Record<Ansi16ColorName, Rgb>> = Object.freeze({
  black: Object.freeze({ red: 0, green: 0, blue: 0 }),
  red: Object.freeze({ red: 128, green: 0, blue: 0 }),
  green: Object.freeze({ red: 0, green: 128, blue: 0 }),
  yellow: Object.freeze({ red: 128, green: 128, blue: 0 }),
  blue: Object.freeze({ red: 0, green: 0, blue: 128 }),
  magenta: Object.freeze({ red: 128, green: 0, blue: 128 }),
  cyan: Object.freeze({ red: 0, green: 128, blue: 128 }),
  white: Object.freeze({ red: 192, green: 192, blue: 192 }),
  "bright-black": Object.freeze({ red: 128, green: 128, blue: 128 }),
  "bright-red": Object.freeze({ red: 255, green: 0, blue: 0 }),
  "bright-green": Object.freeze({ red: 0, green: 255, blue: 0 }),
  "bright-yellow": Object.freeze({ red: 255, green: 255, blue: 0 }),
  "bright-blue": Object.freeze({ red: 92, green: 92, blue: 255 }),
  "bright-magenta": Object.freeze({ red: 255, green: 0, blue: 255 }),
  "bright-cyan": Object.freeze({ red: 0, green: 255, blue: 255 }),
  "bright-white": Object.freeze({ red: 255, green: 255, blue: 255 }),
});

/** The palette in xterm index order. */
const ANSI16_COLORS: readonly Rgb[] = Object.values(ANSI16_PALETTE);
const XTERM_CUBE_LEVELS = [0, 95, 135, 175, 215, 255] as const;
const XTERM_GRAYSCALE_START = 8;
const XTERM_GRAYSCALE_STEP = 10;
