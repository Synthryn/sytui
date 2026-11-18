import {
  parseTerminalColor,
  type Ansi16ColorName,
  type ParsedTerminalColor,
} from "./style-validation.ts";

const COLOR_LITERAL_PREFIXES = [
  "ansi16:",
  "ansi16-",
  "ansi256:",
  "ansi256-",
  "truecolor:",
  "truecolor-",
  "rgb:",
  "rgb-",
] as const;

/** The minimum WCAG-like ratio used by the public readability check. */
export const DEFAULT_STYLE_CONTRAST_RATIO = 4.5;

/** A terminal paint pair and its deterministic readability result. */
export interface StyleContrastResult {
  readonly foreground: string;
  readonly background: string;
  /** `null` means one of the values is terminal-default or semantic-only. */
  readonly ratio: number | null;
  readonly readable: boolean;
}

/**
 * Measure two explicit terminal color literals.
 *
 * Terminal-default and unresolved semantic values intentionally report no
 * numeric ratio: the host owns the actual palette in those cases. Callers can
 * still use `readable` as a conservative signal for authored truecolor and
 * ANSI values.
 */
export function assessStyleContrast(
  foreground: string,
  background: string,
  minimumRatio = DEFAULT_STYLE_CONTRAST_RATIO,
): StyleContrastResult {
  if (!Number.isFinite(minimumRatio) || minimumRatio < 1) {
    throw new RangeError("minimum style contrast ratio must be finite and at least one");
  }
  const foregroundColor = colorForContrast(foreground);
  const backgroundColor = colorForContrast(background);
  const malformed = isMalformedColorLiteral(foreground) || isMalformedColorLiteral(background);
  const ratio =
    foregroundColor === null || backgroundColor === null
      ? null
      : contrastRatio(foregroundColor, backgroundColor);
  return Object.freeze({
    foreground,
    background,
    ratio,
    readable: !malformed && (ratio === null || ratio >= minimumRatio),
  });
}

/** Return the contrast ratio for two explicit terminal color literals. */
export function styleContrastRatio(foreground: string, background: string): number | null {
  return assessStyleContrast(foreground, background).ratio;
}

function colorForContrast(
  value: string,
): Readonly<{ readonly red: number; readonly green: number; readonly blue: number }> | null {
  const parsed = parseTerminalColor(value);
  if (parsed === null || parsed.kind === "default") return null;
  return parsed.kind === "ansi16" ? ANSI16_PALETTE[parsed.name] : expandColor(parsed);
}

function isMalformedColorLiteral(value: string): boolean {
  const normalized = value.toLowerCase();
  return (
    (normalized.startsWith("#") ||
      COLOR_LITERAL_PREFIXES.some((prefix) => normalized.startsWith(prefix))) &&
    parseTerminalColor(value) === null
  );
}

function expandColor(
  value: Exclude<ParsedTerminalColor, { readonly kind: "default" | "ansi16" }>,
): Readonly<{ readonly red: number; readonly green: number; readonly blue: number }> {
  if (value.kind === "truecolor") return value;
  return xtermColor(value.index);
}

function contrastRatio(
  foreground: Readonly<{ readonly red: number; readonly green: number; readonly blue: number }>,
  background: Readonly<{ readonly red: number; readonly green: number; readonly blue: number }>,
): number {
  const foregroundLuminance = relativeLuminance(foreground);
  const backgroundLuminance = relativeLuminance(background);
  const lighter = Math.max(foregroundLuminance, backgroundLuminance);
  const darker = Math.min(foregroundLuminance, backgroundLuminance);
  return (lighter + 0.05) / (darker + 0.05);
}

function relativeLuminance(
  value: Readonly<{ readonly red: number; readonly green: number; readonly blue: number }>,
): number {
  const red = linearChannel(value.red);
  const green = linearChannel(value.green);
  const blue = linearChannel(value.blue);
  return red * 0.2126 + green * 0.7152 + blue * 0.0722;
}

function linearChannel(value: number): number {
  const channel = value / 255;
  return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

export function xtermColor(
  index: number,
): Readonly<{ readonly red: number; readonly green: number; readonly blue: number }> {
  if (index < 16) {
    const name = ANSI16_NAMES[index];
    if (name !== undefined) return ANSI16_PALETTE[name];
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

const ANSI16_PALETTE: Readonly<
  Record<
    Ansi16ColorName,
    Readonly<{ readonly red: number; readonly green: number; readonly blue: number }>
  >
> = Object.freeze({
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

const ANSI16_NAMES: readonly Ansi16ColorName[] = Object.freeze(
  Object.keys(ANSI16_PALETTE).filter((name): name is Ansi16ColorName => name in ANSI16_PALETTE),
);
const XTERM_CUBE_LEVELS = [0, 95, 135, 175, 215, 255] as const;
const XTERM_GRAYSCALE_START = 8;
const XTERM_GRAYSCALE_STEP = 10;
