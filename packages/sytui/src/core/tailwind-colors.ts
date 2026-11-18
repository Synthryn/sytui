import { at } from "../runtime/indexed.ts";
import { unreachable } from "../runtime/unreachable.ts";
/**
 * Tailwind CSS v4's built-in color tokens and the bounded color-value parser
 * used by the style authoring layer. Values mirror the official theme:
 * https://tailwindcss.com/docs/colors#default-color-palette-reference
 */

export const TAILWIND_COLOR_SHADES = Object.freeze([
  50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950,
] as const);

type TailwindColorShade = (typeof TAILWIND_COLOR_SHADES)[number];

export const TAILWIND_COLOR_NAMES = Object.freeze([
  "red",
  "orange",
  "amber",
  "yellow",
  "lime",
  "green",
  "emerald",
  "teal",
  "cyan",
  "sky",
  "blue",
  "indigo",
  "violet",
  "purple",
  "fuchsia",
  "pink",
  "rose",
  "slate",
  "gray",
  "zinc",
  "neutral",
  "stone",
  "mauve",
  "olive",
  "mist",
  "taupe",
] as const);

export type TailwindColorName = (typeof TAILWIND_COLOR_NAMES)[number];
type TailwindColorKeyword = "inherit" | "current" | "transparent" | "black" | "white";

export type TailwindPalette = Readonly<Record<TailwindColorShade, string>>;

type TailwindPaletteValues = readonly [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
];

// oxfmt-ignore
const TAILWIND_PALETTE_VALUES: Readonly<Record<TailwindColorName, TailwindPaletteValues>> = {
  red: ["oklch(97.1% 0.013 17.38)", "oklch(93.6% 0.032 17.717)", "oklch(88.5% 0.062 18.334)", "oklch(80.8% 0.114 19.571)", "oklch(70.4% 0.191 22.216)", "oklch(63.7% 0.237 25.331)", "oklch(57.7% 0.245 27.325)", "oklch(50.5% 0.213 27.518)", "oklch(44.4% 0.177 26.899)", "oklch(39.6% 0.141 25.723)", "oklch(25.8% 0.092 26.042)"],
  orange: ["oklch(98% 0.016 73.684)", "oklch(95.4% 0.038 75.164)", "oklch(90.1% 0.076 70.697)", "oklch(83.7% 0.128 66.29)", "oklch(75% 0.183 55.934)", "oklch(70.5% 0.213 47.604)", "oklch(64.6% 0.222 41.116)", "oklch(55.3% 0.195 38.402)", "oklch(47% 0.157 37.304)", "oklch(40.8% 0.123 38.172)", "oklch(26.6% 0.079 36.259)"],
  amber: ["oklch(98.7% 0.022 95.277)", "oklch(96.2% 0.059 95.617)", "oklch(92.4% 0.12 95.746)", "oklch(87.9% 0.169 91.605)", "oklch(82.8% 0.189 84.429)", "oklch(76.9% 0.188 70.08)", "oklch(66.6% 0.179 58.318)", "oklch(55.5% 0.163 48.998)", "oklch(47.3% 0.137 46.201)", "oklch(41.4% 0.112 45.904)", "oklch(27.9% 0.077 45.635)"],
  yellow: ["oklch(98.7% 0.026 102.212)", "oklch(97.3% 0.071 103.193)", "oklch(94.5% 0.129 101.54)", "oklch(90.5% 0.182 98.111)", "oklch(85.2% 0.199 91.936)", "oklch(79.5% 0.184 86.047)", "oklch(68.1% 0.162 75.834)", "oklch(55.4% 0.135 66.442)", "oklch(47.6% 0.114 61.907)", "oklch(42.1% 0.095 57.708)", "oklch(28.6% 0.066 53.813)"],
  lime: ["oklch(98.6% 0.031 120.757)", "oklch(96.7% 0.067 122.328)", "oklch(93.8% 0.127 124.321)", "oklch(89.7% 0.196 126.665)", "oklch(84.1% 0.238 128.85)", "oklch(76.8% 0.233 130.85)", "oklch(64.8% 0.2 131.684)", "oklch(53.2% 0.157 131.589)", "oklch(45.3% 0.124 130.933)", "oklch(40.5% 0.101 131.063)", "oklch(27.4% 0.072 132.109)"],
  green: ["oklch(98.2% 0.018 155.826)", "oklch(96.2% 0.044 156.743)", "oklch(92.5% 0.084 155.995)", "oklch(87.1% 0.15 154.449)", "oklch(79.2% 0.209 151.711)", "oklch(72.3% 0.219 149.579)", "oklch(62.7% 0.194 149.214)", "oklch(52.7% 0.154 150.069)", "oklch(44.8% 0.119 151.328)", "oklch(39.3% 0.095 152.535)", "oklch(26.6% 0.065 152.934)"],
  emerald: ["oklch(97.9% 0.021 166.113)", "oklch(95% 0.052 163.051)", "oklch(90.5% 0.093 164.15)", "oklch(84.5% 0.143 164.978)", "oklch(76.5% 0.177 163.223)", "oklch(69.6% 0.17 162.48)", "oklch(59.6% 0.145 163.225)", "oklch(50.8% 0.118 165.612)", "oklch(43.2% 0.095 166.913)", "oklch(37.8% 0.077 168.94)", "oklch(26.2% 0.051 172.552)"],
  teal: ["oklch(98.4% 0.014 180.72)", "oklch(95.3% 0.051 180.801)", "oklch(91% 0.096 180.426)", "oklch(85.5% 0.138 181.071)", "oklch(77.7% 0.152 181.912)", "oklch(70.4% 0.14 182.503)", "oklch(60% 0.118 184.704)", "oklch(51.1% 0.096 186.391)", "oklch(43.7% 0.078 188.216)", "oklch(38.6% 0.063 188.416)", "oklch(27.7% 0.046 192.524)"],
  cyan: ["oklch(98.4% 0.019 200.873)", "oklch(95.6% 0.045 203.388)", "oklch(91.7% 0.08 205.041)", "oklch(86.5% 0.127 207.078)", "oklch(78.9% 0.154 211.53)", "oklch(71.5% 0.143 215.221)", "oklch(60.9% 0.126 221.723)", "oklch(52% 0.105 223.128)", "oklch(45% 0.085 224.283)", "oklch(39.8% 0.07 227.392)", "oklch(30.2% 0.056 229.695)"],
  sky: ["oklch(97.7% 0.013 236.62)", "oklch(95.1% 0.026 236.824)", "oklch(90.1% 0.058 230.902)", "oklch(82.8% 0.111 230.318)", "oklch(74.6% 0.16 232.661)", "oklch(68.5% 0.169 237.323)", "oklch(58.8% 0.158 241.966)", "oklch(50% 0.134 242.749)", "oklch(44.3% 0.11 240.79)", "oklch(39.1% 0.09 240.876)", "oklch(29.3% 0.066 243.157)"],
  blue: ["oklch(97% 0.014 254.604)", "oklch(93.2% 0.032 255.585)", "oklch(88.2% 0.059 254.128)", "oklch(80.9% 0.105 251.813)", "oklch(70.7% 0.165 254.624)", "oklch(62.3% 0.214 259.815)", "oklch(54.6% 0.245 262.881)", "oklch(48.8% 0.243 264.376)", "oklch(42.4% 0.199 265.638)", "oklch(37.9% 0.146 265.522)", "oklch(28.2% 0.091 267.935)"],
  indigo: ["oklch(96.2% 0.018 272.314)", "oklch(93% 0.034 272.788)", "oklch(87% 0.065 274.039)", "oklch(78.5% 0.115 274.713)", "oklch(67.3% 0.182 276.935)", "oklch(58.5% 0.233 277.117)", "oklch(51.1% 0.262 276.966)", "oklch(45.7% 0.24 277.023)", "oklch(39.8% 0.195 277.366)", "oklch(35.9% 0.144 278.697)", "oklch(25.7% 0.09 281.288)"],
  violet: ["oklch(96.9% 0.016 293.756)", "oklch(94.3% 0.029 294.588)", "oklch(89.4% 0.057 293.283)", "oklch(81.1% 0.111 293.571)", "oklch(70.2% 0.183 293.541)", "oklch(60.6% 0.25 292.717)", "oklch(54.1% 0.281 293.009)", "oklch(49.1% 0.27 292.581)", "oklch(43.2% 0.232 292.759)", "oklch(38% 0.189 293.745)", "oklch(28.3% 0.141 291.089)"],
  purple: ["oklch(97.7% 0.014 308.299)", "oklch(94.6% 0.033 307.174)", "oklch(90.2% 0.063 306.703)", "oklch(82.7% 0.119 306.383)", "oklch(71.4% 0.203 305.504)", "oklch(62.7% 0.265 303.9)", "oklch(55.8% 0.288 302.321)", "oklch(49.6% 0.265 301.924)", "oklch(43.8% 0.218 303.724)", "oklch(38.1% 0.176 304.987)", "oklch(29.1% 0.149 302.717)"],
  fuchsia: ["oklch(97.7% 0.017 320.058)", "oklch(95.2% 0.037 318.852)", "oklch(90.3% 0.076 319.62)", "oklch(83.3% 0.145 321.434)", "oklch(74% 0.238 322.16)", "oklch(66.7% 0.295 322.15)", "oklch(59.1% 0.293 322.896)", "oklch(51.8% 0.253 323.949)", "oklch(45.2% 0.211 324.591)", "oklch(40.1% 0.17 325.612)", "oklch(29.3% 0.136 325.661)"],
  pink: ["oklch(97.1% 0.014 343.198)", "oklch(94.8% 0.028 342.258)", "oklch(89.9% 0.061 343.231)", "oklch(82.3% 0.12 346.018)", "oklch(71.8% 0.202 349.761)", "oklch(65.6% 0.241 354.308)", "oklch(59.2% 0.249 0.584)", "oklch(52.5% 0.223 3.958)", "oklch(45.9% 0.187 3.815)", "oklch(40.8% 0.153 2.432)", "oklch(28.4% 0.109 3.907)"],
  rose: ["oklch(96.9% 0.015 12.422)", "oklch(94.1% 0.03 12.58)", "oklch(89.2% 0.058 10.001)", "oklch(81% 0.117 11.638)", "oklch(71.2% 0.194 13.428)", "oklch(64.5% 0.246 16.439)", "oklch(58.6% 0.253 17.585)", "oklch(51.4% 0.222 16.935)", "oklch(45.5% 0.188 13.697)", "oklch(41% 0.159 10.272)", "oklch(27.1% 0.105 12.094)"],
  slate: ["oklch(98.4% 0.003 247.858)", "oklch(96.8% 0.007 247.896)", "oklch(92.9% 0.013 255.508)", "oklch(86.9% 0.022 252.894)", "oklch(70.4% 0.04 256.788)", "oklch(55.4% 0.046 257.417)", "oklch(44.6% 0.043 257.281)", "oklch(37.2% 0.044 257.287)", "oklch(27.9% 0.041 260.031)", "oklch(20.8% 0.042 265.755)", "oklch(12.9% 0.042 264.695)"],
  gray: ["oklch(98.5% 0.002 247.839)", "oklch(96.7% 0.003 264.542)", "oklch(92.8% 0.006 264.531)", "oklch(87.2% 0.01 258.338)", "oklch(70.7% 0.022 261.325)", "oklch(55.1% 0.027 264.364)", "oklch(44.6% 0.03 256.802)", "oklch(37.3% 0.034 259.733)", "oklch(27.8% 0.033 256.848)", "oklch(21% 0.034 264.665)", "oklch(13% 0.028 261.692)"],
  zinc: ["oklch(98.5% 0 none)", "oklch(96.7% 0.001 286.375)", "oklch(92% 0.004 286.32)", "oklch(87.1% 0.006 286.286)", "oklch(70.5% 0.015 286.067)", "oklch(55.2% 0.016 285.938)", "oklch(44.2% 0.017 285.786)", "oklch(37% 0.013 285.805)", "oklch(27.4% 0.006 286.033)", "oklch(21% 0.006 285.885)", "oklch(14.1% 0.005 285.823)"],
  neutral: ["oklch(98.5% 0 none)", "oklch(97% 0 none)", "oklch(92.2% 0 none)", "oklch(87% 0 none)", "oklch(70.8% 0 none)", "oklch(55.6% 0 none)", "oklch(43.9% 0 none)", "oklch(37.1% 0 none)", "oklch(26.9% 0 none)", "oklch(20.5% 0 none)", "oklch(14.5% 0 none)"],
  stone: ["oklch(98.5% 0.001 106.423)", "oklch(97% 0.001 106.424)", "oklch(92.3% 0.003 48.717)", "oklch(86.9% 0.005 56.366)", "oklch(70.9% 0.01 56.259)", "oklch(55.3% 0.013 58.071)", "oklch(44.4% 0.011 73.639)", "oklch(37.4% 0.01 67.558)", "oklch(26.8% 0.007 34.298)", "oklch(21.6% 0.006 56.043)", "oklch(14.7% 0.004 49.25)"],
  mauve: ["oklch(98.5% 0 none)", "oklch(96% 0.003 325.6)", "oklch(92.2% 0.005 325.62)", "oklch(86.5% 0.012 325.68)", "oklch(71.1% 0.019 323.02)", "oklch(54.2% 0.034 322.5)", "oklch(43.5% 0.029 321.78)", "oklch(36.4% 0.029 323.89)", "oklch(26.3% 0.024 320.12)", "oklch(21.2% 0.019 322.12)", "oklch(14.5% 0.008 326)"],
  olive: ["oklch(98.8% 0.003 106.5)", "oklch(96.6% 0.005 106.5)", "oklch(93% 0.007 106.5)", "oklch(88% 0.011 106.6)", "oklch(73.7% 0.021 106.9)", "oklch(58% 0.031 107.3)", "oklch(46.6% 0.025 107.3)", "oklch(39.4% 0.023 107.4)", "oklch(28.6% 0.016 107.4)", "oklch(22.8% 0.013 107.4)", "oklch(15.3% 0.006 107.1)"],
  mist: ["oklch(98.7% 0.002 197.1)", "oklch(96.3% 0.002 197.1)", "oklch(92.5% 0.005 214.3)", "oklch(87.2% 0.007 219.6)", "oklch(72.3% 0.014 214.4)", "oklch(56% 0.021 213.5)", "oklch(45% 0.017 213.2)", "oklch(37.8% 0.015 216)", "oklch(27.5% 0.011 216.9)", "oklch(21.8% 0.008 223.9)", "oklch(14.8% 0.004 228.8)"],
  taupe: ["oklch(98.6% 0.002 67.8)", "oklch(96% 0.002 17.2)", "oklch(92.2% 0.005 34.3)", "oklch(86.8% 0.007 39.5)", "oklch(71.4% 0.014 41.2)", "oklch(54.7% 0.021 43.1)", "oklch(43.8% 0.017 39.3)", "oklch(36.7% 0.016 35.7)", "oklch(26.8% 0.011 36.5)", "oklch(21.4% 0.009 43.1)", "oklch(14.7% 0.004 49.3)"],
};

function createTailwindPalette(values: TailwindPaletteValues): TailwindPalette {
  return Object.freeze({
    50: values[0],
    100: values[1],
    200: values[2],
    300: values[3],
    400: values[4],
    500: values[5],
    600: values[6],
    700: values[7],
    800: values[8],
    900: values[9],
    950: values[10],
  });
}

export const TAILWIND_PALETTE: Readonly<Record<TailwindColorName, TailwindPalette>> = Object.freeze(
  {
    red: createTailwindPalette(TAILWIND_PALETTE_VALUES.red),
    orange: createTailwindPalette(TAILWIND_PALETTE_VALUES.orange),
    amber: createTailwindPalette(TAILWIND_PALETTE_VALUES.amber),
    yellow: createTailwindPalette(TAILWIND_PALETTE_VALUES.yellow),
    lime: createTailwindPalette(TAILWIND_PALETTE_VALUES.lime),
    green: createTailwindPalette(TAILWIND_PALETTE_VALUES.green),
    emerald: createTailwindPalette(TAILWIND_PALETTE_VALUES.emerald),
    teal: createTailwindPalette(TAILWIND_PALETTE_VALUES.teal),
    cyan: createTailwindPalette(TAILWIND_PALETTE_VALUES.cyan),
    sky: createTailwindPalette(TAILWIND_PALETTE_VALUES.sky),
    blue: createTailwindPalette(TAILWIND_PALETTE_VALUES.blue),
    indigo: createTailwindPalette(TAILWIND_PALETTE_VALUES.indigo),
    violet: createTailwindPalette(TAILWIND_PALETTE_VALUES.violet),
    purple: createTailwindPalette(TAILWIND_PALETTE_VALUES.purple),
    fuchsia: createTailwindPalette(TAILWIND_PALETTE_VALUES.fuchsia),
    pink: createTailwindPalette(TAILWIND_PALETTE_VALUES.pink),
    rose: createTailwindPalette(TAILWIND_PALETTE_VALUES.rose),
    slate: createTailwindPalette(TAILWIND_PALETTE_VALUES.slate),
    gray: createTailwindPalette(TAILWIND_PALETTE_VALUES.gray),
    zinc: createTailwindPalette(TAILWIND_PALETTE_VALUES.zinc),
    neutral: createTailwindPalette(TAILWIND_PALETTE_VALUES.neutral),
    stone: createTailwindPalette(TAILWIND_PALETTE_VALUES.stone),
    mauve: createTailwindPalette(TAILWIND_PALETTE_VALUES.mauve),
    olive: createTailwindPalette(TAILWIND_PALETTE_VALUES.olive),
    mist: createTailwindPalette(TAILWIND_PALETTE_VALUES.mist),
    taupe: createTailwindPalette(TAILWIND_PALETTE_VALUES.taupe),
  },
);

export const TAILWIND_COLOR_VARIABLES: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries([
    ...TAILWIND_COLOR_NAMES.flatMap((name) =>
      TAILWIND_COLOR_SHADES.map((shade): readonly [string, string] => [
        `--color-${name}-${shade}`,
        TAILWIND_PALETTE[name][shade],
      ]),
    ),
    ["--color-black", "#000"] as const,
    ["--color-white", "#fff"] as const,
  ]),
);

interface TailwindColorTerminalMetadata {
  readonly colorDepth: "truecolor" | "deferred";
  readonly richAlpha: boolean;
  readonly alpha: number | null;
}

type CssColorChannel =
  | Readonly<{ readonly kind: "number"; readonly value: number }>
  | Readonly<{ readonly kind: "percentage"; readonly value: number }>
  | Readonly<{ readonly kind: "angle"; readonly value: number; readonly unit: CssAngleUnit }>
  | Readonly<{ readonly kind: "none" }>;

type CssAngleUnit = "deg" | "grad" | "rad" | "turn";

export type TailwindColorIntent =
  | Readonly<{
      readonly kind: "palette";
      readonly name: TailwindColorName;
      readonly shade: TailwindColorShade;
      readonly value: string;
      readonly alpha: number | null;
      readonly terminal: TailwindColorTerminalMetadata;
    }>
  | Readonly<{
      readonly kind: "keyword";
      readonly value: TailwindColorKeyword;
      readonly alpha: number | null;
      readonly terminal: TailwindColorTerminalMetadata;
    }>
  | Readonly<{
      readonly kind: "named";
      readonly name: string;
      readonly hex: string;
      readonly alpha: number;
      readonly terminal: TailwindColorTerminalMetadata;
    }>
  | Readonly<{
      readonly kind: "variable";
      readonly name: string;
      readonly fallback?: TailwindColorIntent;
      readonly alpha: number | null;
      readonly terminal: TailwindColorTerminalMetadata;
    }>
  | Readonly<{
      readonly kind: "hex";
      readonly value: string;
      readonly red: number;
      readonly green: number;
      readonly blue: number;
      readonly alpha: number;
      readonly terminal: TailwindColorTerminalMetadata;
    }>
  | Readonly<{
      readonly kind: "rgb" | "hsl" | "hwb" | "lab" | "lch" | "oklab" | "oklch";
      readonly channels: readonly CssColorChannel[];
      readonly alpha: number | null;
      readonly terminal: TailwindColorTerminalMetadata;
    }>
  | Readonly<{
      readonly kind: "color-mix";
      readonly interpolation: string;
      readonly colors: readonly Readonly<{
        readonly color: TailwindColorIntent;
        readonly percentage: number | null;
      }>[];
      readonly alpha: number | null;
      readonly terminal: TailwindColorTerminalMetadata;
    }>;

const MAX_COLOR_INPUT_LENGTH = 1_024;
const MAX_FUNCTION_DEPTH = 8;
const ALPHA_PATTERN =
  /^(?:[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?%?|var\(--[A-Za-z0-9_-]+(?:\s*,\s*[^)]*)?\))$/iu;
export const CSS_NAMED_COLORS: Readonly<Record<string, string>> = Object.freeze({
  black: "#000000",
  blue: "#0000ff",
  cyan: "#00ffff",
  fuchsia: "#ff00ff",
  gray: "#808080",
  green: "#008000",
  magenta: "#ff00ff",
  red: "#ff0000",
  transparent: "#00000000",
  white: "#ffffff",
  yellow: "#ffff00",
});

const CSS_FUNCTION_KINDS = ["rgb", "hsl", "hwb", "lab", "lch", "oklab", "oklch"] as const;
type CssFunctionKind = (typeof CSS_FUNCTION_KINDS)[number];

function cssFunctionKind(value: string): CssFunctionKind | null {
  for (const kind of CSS_FUNCTION_KINDS) {
    if (kind === value) return kind;
  }
  return null;
}

function isTailwindColorName(value: string): value is TailwindColorName {
  return TAILWIND_COLOR_NAMES.some((name) => name === value);
}

function parseTailwindShade(value: string): TailwindColorShade | null {
  const numeric = Number(value);
  for (const shade of TAILWIND_COLOR_SHADES) {
    if (shade === numeric) return shade;
  }
  return null;
}

function terminalMetadata(alpha: number | null, deferred = false): TailwindColorTerminalMetadata {
  return Object.freeze({
    colorDepth: deferred ? "deferred" : "truecolor",
    richAlpha: alpha === null || alpha < 1,
    alpha,
  });
}

function numberChannel(value: number): CssColorChannel {
  return Object.freeze({ kind: "number", value });
}

function percentageChannel(value: number): CssColorChannel {
  return Object.freeze({ kind: "percentage", value });
}

function angleChannel(value: number, unit: CssAngleUnit): CssColorChannel {
  return Object.freeze({ kind: "angle", value, unit });
}

function noneChannel(): CssColorChannel {
  return Object.freeze({ kind: "none" });
}

function parseAngleUnit(value: string): CssAngleUnit | null {
  for (const unit of ["deg", "grad", "rad", "turn"] as const) {
    if (unit === value.toLowerCase()) return unit;
  }
  return null;
}

function parseNumericToken(token: string, allowAngle = false): CssColorChannel | null {
  const normalized = token.trim().toLowerCase();
  if (normalized === "none") return noneChannel();
  const percentage = normalized.match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)%$/iu);
  if (percentage) {
    const value = Number(percentage[1]);
    return Number.isFinite(value) ? percentageChannel(value) : null;
  }
  const angle = allowAngle
    ? normalized.match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(deg|grad|rad|turn)$/iu)
    : null;
  if (angle) {
    const unit = parseAngleUnit(at(angle, 2));
    const value = Number(angle[1]);
    return unit === null || !Number.isFinite(value) ? null : angleChannel(value, unit);
  }
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu.test(normalized)) {
    const value = Number(normalized);
    return Number.isFinite(value) ? numberChannel(value) : null;
  }
  return null;
}

function parseAlphaToken(token: string): number | null | undefined {
  const normalized = token.trim();
  if (!ALPHA_PATTERN.test(normalized)) return undefined;
  if (/^var\(/iu.test(normalized)) return null;
  if (normalized.endsWith("%")) {
    const value = Number(normalized.slice(0, -1));
    return Number.isFinite(value) && value >= 0 && value <= 100 ? value / 100 : undefined;
  }
  const value = Number(normalized);
  return Number.isFinite(value) && value >= 0 && value <= 1 ? value : undefined;
}

function parseSlashAlphaToken(token: string): number | null | undefined {
  const normalized = token.trim();
  if (/^var\(/iu.test(normalized))
    return /^var\(--[A-Za-z0-9_-]+(?:\s*,\s*[^)]*)?\)$/iu.test(normalized) ? null : undefined;
  if (normalized.endsWith("%")) return parseAlphaToken(normalized);
  const value = Number(normalized);
  if (!Number.isFinite(value) || value < 0 || value > 100) return undefined;
  return value / 100;
}

function splitTopLevel(input: string, separator: "," | " "): string[] | null {
  const values: string[] = [];
  let depth = 0;
  let start = 0;
  let quote: string | null = null;
  for (let index = 0; index < input.length; index += 1) {
    const character = at(input, index);
    if (quote !== null) {
      if (character === quote && input[index - 1] !== "\\") quote = null;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === "(") depth += 1;
    else if (character === ")") depth -= 1;
    else if (depth < 0) return null;
    if (depth === 0 && (separator === "," ? character === "," : /\s/u.test(character))) {
      const part = input.slice(start, index).trim();
      if (part) values.push(part);
      start = index + 1;
    }
  }
  if (depth !== 0 || quote !== null) return null;
  const final = input.slice(start).trim();
  if (final) values.push(final);
  return values;
}

function splitSlash(input: string): readonly [string, string | null] | null {
  let depth = 0;
  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];
    if (character === "(") depth += 1;
    else if (character === ")") depth -= 1;
    else if (character === "/" && depth === 0) {
      const left = input.slice(0, index).trim();
      const right = input.slice(index + 1).trim();
      return left && right ? [left, right] : null;
    }
  }
  return [input.trim(), null];
}

function parseFunctionalChannels(
  body: string,
  channelCount: number,
  allowAngles: boolean,
): Readonly<{
  readonly channels: readonly CssColorChannel[];
  readonly alpha: number | null;
}> | null {
  const slash = splitSlash(body);
  if (slash === null) return null;
  let [channelBody, alphaBody] = slash;
  const commaParts = splitTopLevel(channelBody, ",");
  let parts =
    commaParts !== null && commaParts.length > 1 ? commaParts : splitTopLevel(channelBody, " ");
  if (commaParts !== null && commaParts.length === channelCount + 1) {
    alphaBody ??= commaParts[channelCount] ?? null;
    parts = commaParts.slice(0, channelCount);
  }
  if (parts === null || parts.length !== channelCount) return null;
  const channels: CssColorChannel[] = [];
  for (const part of parts) {
    const channel = parseNumericToken(part, allowAngles);
    if (channel === null) return null;
    channels.push(channel);
  }
  const alpha = alphaBody === null ? 1 : parseAlphaToken(alphaBody);
  if (alpha === undefined) return null;
  return Object.freeze({ channels: Object.freeze(channels), alpha });
}

function functionBody(
  input: string,
): Readonly<{ readonly name: string; readonly body: string }> | null {
  const match = input.match(/^([A-Za-z][A-Za-z0-9-]*)\((.*)\)$/s);
  if (!match) return null;
  const name = at(match, 1).toLowerCase();
  const body = at(match, 2).trim();
  let depth = 0;
  let quote: string | null = null;
  for (let index = 0; index < body.length; index += 1) {
    const character = body[index];
    if (quote !== null) {
      if (character === quote && body[index - 1] !== "\\") quote = null;
      continue;
    }
    if (character === '"' || character === "'") quote = character;
    else if (character === "(") depth += 1;
    else if (character === ")") depth -= 1;
    if (depth < 0) return null;
  }
  return depth === 0 && quote === null ? Object.freeze({ name, body }) : null;
}

function parseHex(input: string): TailwindColorIntent | null {
  const match = input.match(/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/iu);
  if (!match) return null;
  const digits = at(match, 1);
  const expanded =
    digits.length <= 4
      ? digits
          .split("")
          .map((digit) => `${digit}${digit}`)
          .join("")
      : digits;
  const red = Number.parseInt(expanded.slice(0, 2), 16);
  const green = Number.parseInt(expanded.slice(2, 4), 16);
  const blue = Number.parseInt(expanded.slice(4, 6), 16);
  const alpha = expanded.length === 8 ? Number.parseInt(expanded.slice(6, 8), 16) / 255 : 1;
  return Object.freeze({
    kind: "hex",
    value: input.toLowerCase(),
    red,
    green,
    blue,
    alpha,
    terminal: terminalMetadata(alpha),
  });
}

function colorMixAlpha(
  colors: readonly Readonly<{
    readonly color: TailwindColorIntent;
    readonly percentage: number | null;
  }>[],
): number | null {
  const alphas: number[] = [];
  for (const entry of colors) {
    if (entry.color.alpha === null) return null;
    alphas.push(entry.color.alpha);
  }
  const specifiedTotal = colors.reduce((total, entry) => total + (entry.percentage ?? 0), 0);
  if (!Number.isFinite(specifiedTotal)) return null;
  const unspecifiedCount = colors.filter((entry) => entry.percentage === null).length;
  const weights =
    specifiedTotal > 1
      ? colors.map((entry) => (entry.percentage ?? 0) / specifiedTotal)
      : colors.map((entry) =>
          entry.percentage === null && unspecifiedCount > 0
            ? (1 - specifiedTotal) / unspecifiedCount
            : (entry.percentage ?? 0),
        );
  const alpha = weights.reduce((total, weight, index) => total + weight * at(alphas, index), 0);
  return Number.isFinite(alpha) ? alpha : null;
}

function parseColorMix(body: string, depth: number): TailwindColorIntent | null {
  const parts = splitTopLevel(body, ",");
  if (parts === null || parts.length < 3) return null;
  const interpolation = at(parts, 0)
    .match(/^in\s+(.+)$/iu)?.[1]
    ?.trim();
  if (!interpolation) return null;
  const colors: Array<
    Readonly<{ readonly color: TailwindColorIntent; readonly percentage: number | null }>
  > = [];
  for (const part of parts.slice(1)) {
    const tokens = splitTopLevel(part, " ");
    if (tokens === null || tokens.length < 1 || tokens.length > 2) return null;
    const parsedPercentage = tokens.length === 2 ? parseAlphaToken(at(tokens, 1)) : null;
    if (parsedPercentage === undefined) return null;
    const percentage = parsedPercentage;
    const color = parseColorInput(at(tokens, 0), depth + 1);
    if (color === null) return null;
    colors.push(Object.freeze({ color, percentage }));
  }
  const deferred = colors.some((entry) => entry.color.terminal.colorDepth === "deferred");
  const alpha = colorMixAlpha(colors);
  return Object.freeze({
    kind: "color-mix",
    interpolation,
    colors: Object.freeze(colors),
    alpha,
    terminal: terminalMetadata(alpha, deferred),
  });
}

function parseFunction(input: string, depth: number): TailwindColorIntent | null {
  if (depth > MAX_FUNCTION_DEPTH) return null;
  const parsed = functionBody(input);
  if (parsed === null) return null;
  if (parsed.name === "var") return parseVariable(input, depth);
  if (parsed.name === "color-mix") return parseColorMix(parsed.body, depth);
  const functionName =
    parsed.name === "rgba" ? "rgb" : parsed.name === "hsla" ? "hsl" : parsed.name;
  const kind = cssFunctionKind(functionName);
  if (kind === null) return null;
  const result = parseFunctionalChannels(
    parsed.body,
    kind === "rgb" ? 3 : 3,
    kind === "hsl" || kind === "hwb" || kind === "lch" || kind === "oklch",
  );
  if (result === null) return null;
  return Object.freeze({
    kind,
    channels: result.channels,
    alpha: result.alpha,
    terminal: terminalMetadata(result.alpha, result.alpha === null),
  });
}

function parseVariable(input: string, depth: number): TailwindColorIntent | null {
  const parsed = functionBody(input);
  if (parsed === null || parsed.name !== "var") return null;
  const parts = splitTopLevel(parsed.body, ",");
  if (
    parts === null ||
    parts.length < 1 ||
    parts.length > 2 ||
    !/^--[A-Za-z0-9_-]+$/u.test(at(parts, 0))
  )
    return null;
  let fallback: TailwindColorIntent | undefined;
  if (parts.length === 2) {
    const parsedFallback = parseColorInput(at(parts, 1), depth + 1);
    if (parsedFallback === null) return null;
    fallback = parsedFallback;
  }
  return Object.freeze({
    kind: "variable",
    name: at(parts, 0),
    ...(fallback === undefined ? {} : { fallback }),
    alpha: null,
    terminal: terminalMetadata(null, true),
  });
}

function parseKeyword(input: string): TailwindColorIntent | null {
  const normalized = input.toLowerCase();
  if (normalized === "currentcolor") {
    return Object.freeze({
      kind: "keyword",
      value: "current",
      alpha: null,
      terminal: terminalMetadata(null, true),
    });
  }
  if (
    normalized !== "inherit" &&
    normalized !== "current" &&
    normalized !== "transparent" &&
    normalized !== "black" &&
    normalized !== "white"
  ) {
    return null;
  }
  const alpha =
    normalized === "transparent"
      ? 0
      : normalized === "inherit" || normalized === "current"
        ? null
        : 1;
  return Object.freeze({
    kind: "keyword",
    value: normalized,
    alpha,
    terminal: terminalMetadata(alpha, alpha === null),
  });
}

function parseNamedColor(input: string): TailwindColorIntent | null {
  const hex = CSS_NAMED_COLORS[input.toLowerCase()];
  if (hex === undefined || input.toLowerCase() === "transparent") return null;
  const parsed = parseHex(hex);
  return parsed?.kind === "hex"
    ? Object.freeze({
        kind: "named",
        name: input.toLowerCase(),
        hex,
        alpha: parsed.alpha,
        terminal: parsed.terminal,
      })
    : null;
}

function parseColorInput(input: string, depth = 0): TailwindColorIntent | null {
  const normalized = input.trim();
  if (!normalized || normalized.length > MAX_COLOR_INPUT_LENGTH) return null;
  const keyword = parseKeyword(normalized);
  if (keyword !== null) return keyword;
  const keywordAlpha = normalized.match(/^([a-z]+)\/(.+)$/iu);
  if (keywordAlpha !== null) {
    const parsedKeyword = parseKeyword(at(keywordAlpha, 1));
    const alpha = parseSlashAlphaToken(at(keywordAlpha, 2));
    if (parsedKeyword?.kind === "keyword" && alpha !== undefined) {
      return Object.freeze({
        kind: "keyword",
        value: parsedKeyword.value,
        alpha,
        terminal: terminalMetadata(alpha, alpha === null),
      });
    }
  }
  const named = parseNamedColor(normalized);
  if (named !== null) return named;
  const variable = normalized.toLowerCase().startsWith("var(")
    ? parseVariable(normalized, depth)
    : null;
  if (variable !== null) return variable;
  const hex = parseHex(normalized);
  if (hex !== null) return hex;
  const functionValue = parseFunction(normalized, depth);
  if (functionValue !== null) return functionValue;

  const paletteMatch = normalized.match(
    /^([a-z]+)-(50|100|200|300|400|500|600|700|800|900|950)(?:\/(.+))?$/iu,
  );
  if (!paletteMatch) return null;
  const nameValue = at(paletteMatch, 1).toLowerCase();
  const name = isTailwindColorName(nameValue) ? nameValue : null;
  const shade = parseTailwindShade(at(paletteMatch, 2));
  if (name === null || shade === null) return null;
  const alpha = paletteMatch[3] === undefined ? 1 : parseSlashAlphaToken(paletteMatch[3]);
  if (alpha === undefined) return null;
  return Object.freeze({
    kind: "palette",
    name,
    shade,
    value: TAILWIND_PALETTE[name][shade],
    alpha,
    terminal: terminalMetadata(alpha, alpha === null),
  });
}

/** Parse one Tailwind token or CSS color value without throwing on untrusted input. */
export function parseTailwindColor(input: string): TailwindColorIntent | null {
  return typeof input === "string" ? parseColorInput(input) : null;
}

/** Parse a Tailwind arbitrary color payload after decoding its bracket syntax. */
export function parseTailwindColorUtilityValue(input: string): TailwindColorIntent | null {
  if (typeof input !== "string") return null;
  const match = /^\[([\s\S]*)\]$/u.exec(input.trim());
  if (match === null) return parseTailwindColor(input);
  let value = "";
  const body = match[1] ?? "";
  for (let index = 0; index < body.length; index += 1) {
    const character = body[index];
    const next = body[index + 1];
    if (character === "\\" && next !== undefined && "\\[]_".includes(next)) {
      value += next;
      index += 1;
    } else {
      value += character === "_" ? " " : character;
    }
  }
  const typed = value.match(/^([a-z-]+):(.*)$/isu);
  if (typed !== null) {
    if (typed[1]?.toLowerCase() !== "color") return null;
    value = typed[2] ?? "";
  }
  return parseTailwindColor(value.trim());
}

/**
 * Unshaded names Tailwind does not define. SyTUI binds the ones that name a
 * terminal color to its ANSI16 slot in every utility namespace (`bg-`, `text-`,
 * `border-`, `from-`), exactly like `black` and `white`; the Rust compilers
 * agree. Other CSS names (`fuchsia`) stay CSS truecolor.
 */
const TERMINAL_SLOT_NAMES: ReadonlyMap<string, string> = new Map([
  ["red", "red"],
  ["green", "green"],
  ["yellow", "yellow"],
  ["blue", "blue"],
  ["magenta", "magenta"],
  ["cyan", "cyan"],
  ["gray", "bright-black"],
]);

/** Lower the exact, opaque Tailwind colors already admitted by the parser. */
export function tailwindColorToTerminalLiteral(color: TailwindColorIntent): string | null {
  if (color.alpha !== 1) return null;
  switch (color.kind) {
    case "keyword":
      return color.value === "black" || color.value === "white" ? color.value : null;
    case "hex":
      return truecolor(color.red, color.green, color.blue);
    case "named":
      return TERMINAL_SLOT_NAMES.get(color.name) ?? cssHexToTruecolor(color.hex);
    case "palette":
      return oklchToTruecolor(color.value);
    case "color-mix":
    case "hsl":
    case "hwb":
    case "lab":
    case "lch":
    case "oklab":
    case "oklch":
    case "rgb":
    case "variable":
      return null;
    default:
      return unreachable(color);
  }
}

function cssHexToTruecolor(value: string): string | null {
  const match = /^#(?<red>[0-9a-f]{2})(?<green>[0-9a-f]{2})(?<blue>[0-9a-f]{2})$/iu.exec(value);
  const { red, green, blue } = match?.groups ?? {};
  if (red === undefined || green === undefined || blue === undefined) return null;
  return truecolor(Number.parseInt(red, 16), Number.parseInt(green, 16), Number.parseInt(blue, 16));
}

function oklchToTruecolor(value: string): string | null {
  const match =
    /^oklch\(\s*(?<lightness>\d+(?:\.\d+)?)%\s+(?<chroma>\d+(?:\.\d+)?|none)\s+(?<hue>\d+(?:\.\d+)?|none)\s*\)$/u.exec(
      value,
    );
  if (match?.groups === undefined) return null;
  const lightness = Number(match.groups.lightness) / 100;
  const chroma = match.groups.chroma === "none" ? 0 : Number(match.groups.chroma);
  const hue = match.groups.hue === "none" ? 0 : Number(match.groups.hue);
  if (
    !Number.isFinite(lightness) ||
    !Number.isFinite(chroma) ||
    !Number.isFinite(hue) ||
    lightness < 0 ||
    lightness > 1 ||
    chroma < 0
  ) {
    return null;
  }

  const radians = (hue * Math.PI) / 180;
  const a = chroma * Math.cos(radians);
  const b = chroma * Math.sin(radians);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const red = 4.0767416613 * l - 3.3077115913 * m + 0.2309699299 * s;
  const green = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const blue = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
  return truecolor(linearToByte(red), linearToByte(green), linearToByte(blue));
}

function linearToByte(value: number): number {
  const encoded =
    Math.abs(value) <= 0.0031308
      ? 12.92 * value
      : 1.055 * Math.sign(value) * Math.abs(value) ** (1 / 2.4) - 0.055;
  return Math.round(Math.max(0, Math.min(1, encoded)) * 255);
}

function truecolor(red: number, green: number, blue: number): string {
  return `truecolor:${toHex(red)}${toHex(green)}${toHex(blue)}`;
}

export function toHex(value: number): string {
  return value.toString(16).padStart(2, "0");
}

/** CSS named colors; the generated native authoring data lists them. */
export const CSS_COLOR_NAMES: ReadonlySet<string> = new Set(
  "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato transparent turquoise violet wheat white whitesmoke yellow yellowgreen currentcolor".split(
    " ",
  ),
);
