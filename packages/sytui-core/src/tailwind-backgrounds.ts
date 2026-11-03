import type { StyleGradient, StyleGradientStop } from "@sytui/spec";

import {
  parseTailwindColor,
  tailwindColorToTerminalLiteral,
  type TailwindColorIntent,
} from "./tailwind-colors.ts";

/** Maximum source retained while parsing one background utility. */
export const MAX_TAILWIND_BACKGROUND_LENGTH = 1_024;
/** Maximum color stops admitted by one background gradient. */
export const MAX_TAILWIND_BACKGROUND_STOPS = 16;

const UNSUPPORTED_PROPERTY = "SYTUI_STYLE_UNSUPPORTED_PROPERTY" as const;

export type TailwindBackgroundUnsupportedFeature =
  | "attachment"
  | "blend"
  | "clip"
  | "image"
  | "opacity"
  | "origin"
  | "position"
  | "repeat"
  | "size";

export interface TailwindBackgroundDiagnostic {
  readonly code: typeof UNSUPPORTED_PROPERTY;
  readonly utility: string;
  readonly property:
    | "background-attachment"
    | "background-blend-mode"
    | "background-clip"
    | "background-gradient"
    | "background-image"
    | "background-opacity"
    | "background-origin"
    | "background-position"
    | "background-repeat"
    | "background-size";
  readonly reason: "The namespace has no safe terminal or PaintIR representation.";
  readonly remedy: "Replace the property with a supported terminal utility or handle the diagnostic explicitly.";
}

export type TailwindBackgroundGradientKind = "linear" | "radial";

export interface TailwindBackgroundGradientStop {
  readonly role: "from" | "via" | "to" | "arbitrary";
  readonly color: TailwindColorIntent | null;
  /** Basis points in the gradient range. */
  readonly position: number;
}

export interface TailwindBackgroundColor {
  readonly kind: "color";
  readonly color: TailwindColorIntent;
}

export interface TailwindBackgroundGradient {
  readonly kind: "gradient";
  readonly gradientKind: TailwindBackgroundGradientKind;
  /** Tailwind direction (`to-r`) or an arbitrary CSS angle. */
  readonly direction: string;
  readonly interpolation: string | null;
  readonly stops: readonly TailwindBackgroundGradientStop[];
}

export type TailwindBackgroundIntent = TailwindBackgroundColor | TailwindBackgroundGradient;

export type TailwindBackgroundParseResult =
  | Readonly<{ readonly ok: true; readonly value: TailwindBackgroundIntent }>
  | Readonly<{
      readonly ok: false;
      readonly kind: "unsupported";
      readonly diagnostic: TailwindBackgroundDiagnostic;
    }>
  | Readonly<{
      readonly ok: false;
      readonly kind: "unrecognized";
      readonly utility: string;
      readonly reason: "not a background-family utility";
      readonly remedy: "forward the utility to its owning family";
    }>;

export interface TailwindBackgroundCellFallback {
  readonly kind: "none" | "solid";
  readonly color?: string;
  readonly approximate?: boolean;
  readonly reason?: string;
}

export interface TailwindBackgroundRichPaint {
  readonly kind: "solid" | "linear-gradient" | "radial-gradient";
  readonly color?: TailwindColorIntent;
  readonly direction?: string;
  readonly stops?: readonly TailwindBackgroundGradientStop[];
}

export interface TailwindBackgroundPaint {
  readonly rich: TailwindBackgroundRichPaint;
  readonly cellFallback: TailwindBackgroundCellFallback;
  /** Public StyleIR-compatible gradient when all stops have bounded positions. */
  readonly styleGradient: StyleGradient | null;
  readonly styleGradientReason: string | null;
}

const DIRECTIONS: Readonly<Record<string, string>> = Object.freeze({
  "to-t": "to top",
  "to-tr": "to top right",
  "to-r": "to right",
  "to-br": "to bottom right",
  "to-b": "to bottom",
  "to-bl": "to bottom left",
  "to-l": "to left",
  "to-tl": "to top left",
});

const UNSUPPORTED_STATIC: Readonly<Record<string, TailwindBackgroundUnsupportedFeature>> =
  Object.freeze({
    "bg-auto": "size",
    "bg-contain": "size",
    "bg-cover": "size",
    "bg-bottom": "position",
    "bg-bottom-left": "position",
    "bg-bottom-right": "position",
    "bg-center": "position",
    "bg-left": "position",
    "bg-left-bottom": "position",
    "bg-left-top": "position",
    "bg-right": "position",
    "bg-right-bottom": "position",
    "bg-right-top": "position",
    "bg-top": "position",
    "bg-top-left": "position",
    "bg-top-right": "position",
    "bg-fixed": "attachment",
    "bg-local": "attachment",
    "bg-scroll": "attachment",
    "bg-no-repeat": "repeat",
    "bg-repeat": "repeat",
    "bg-repeat-round": "repeat",
    "bg-repeat-space": "repeat",
    "bg-repeat-x": "repeat",
    "bg-repeat-y": "repeat",
    "bg-opacity-0": "opacity",
    "bg-opacity-10": "opacity",
    "bg-opacity-25": "opacity",
    "bg-opacity-50": "opacity",
    "bg-opacity-75": "opacity",
    "bg-opacity-100": "opacity",
    "bg-clip-border": "clip",
    "bg-clip-content": "clip",
    "bg-clip-padding": "clip",
    "bg-clip-text": "clip",
    "bg-origin-border": "origin",
    "bg-origin-content": "origin",
    "bg-origin-padding": "origin",
    "bg-none": "image",
  });

/** Parse a background utility, preserving unsupported semantics as diagnostics. */
export function parseTailwindBackgroundUtility(input: string): TailwindBackgroundParseResult {
  const utility = normalizeUtility(input);
  if (utility === null) return unsupported(diagnosticUtility(input), "image");

  const staticFeature = UNSUPPORTED_STATIC[utility];
  if (staticFeature !== undefined) return unsupported(utility, staticFeature);
  if (
    utility === "via-none" ||
    utility.startsWith("bg-radial-") ||
    utility === "bg-conic" ||
    utility.startsWith("bg-conic-")
  ) {
    return unsupported(utility, "gradient");
  }

  const gradient = parseGradientUtility(utility);
  if (gradient !== null) return gradient;
  if (
    utility.startsWith("bg-gradient") ||
    utility.startsWith("bg-linear-") ||
    utility.startsWith("-bg-linear-")
  ) {
    return unsupported(utility, "gradient");
  }

  const stop = parseGradientStopUtility(utility);
  if (stop !== null) return success(stop);
  if (utility.startsWith("from-") || utility.startsWith("via-") || utility.startsWith("to-")) {
    return unsupported(utility, "gradient");
  }

  const arbitrary = arbitraryValue(utility, "bg-");
  if (arbitrary !== null) return parseArbitraryBackground(utility, arbitrary);

  if (utility.startsWith("bg-")) {
    const colorValue = utility.slice(3);
    const color = colorValue === "" ? null : parseTailwindColor(colorValue);
    return color === null ? unrecognized(utility) : success({ kind: "color", color });
  }
  return unrecognized(utility);
}

/** Return a stable diagnostic for a known but unsupported background utility. */
export function diagnoseTailwindBackground(input: string): TailwindBackgroundDiagnostic | null {
  const result = parseTailwindBackgroundUtility(input);
  return result.ok || result.kind === "unrecognized" ? null : result.diagnostic;
}

/** Compose background and gradient-stop utilities in source order. */
export function composeTailwindBackgroundUtilities(
  utilities: readonly string[],
): TailwindBackgroundParseResult {
  if (!isStringArray(utilities) || utilities.length === 0) {
    return unsupported("<empty>", "image");
  }
  let base: TailwindBackgroundGradient | null = null;
  let solid: TailwindBackgroundColor | null = null;
  const stops = new Map<"from" | "via" | "to", TailwindBackgroundGradientStop>();
  const arbitraryStops: TailwindBackgroundGradientStop[] = [];
  for (const source of utilities) {
    const parsed = parseTailwindBackgroundUtility(source);
    if (!parsed.ok) return parsed;
    if (parsed.value.kind === "color") {
      solid = parsed.value;
      continue;
    }
    if (parsed.value.stops.length === 0) {
      base = parsed.value;
      continue;
    }
    for (const stop of parsed.value.stops) {
      if (stop.role === "arbitrary") {
        arbitraryStops.push(stop);
        continue;
      }
      const previous = stops.get(stop.role);
      stops.set(
        stop.role,
        Object.freeze({
          role: stop.role,
          color: stop.color ?? previous?.color ?? null,
          position:
            previous !== undefined && previous.color === null && stop.color !== null
              ? previous.position
              : stop.position,
        }),
      );
    }
    base ??= parsed.value;
  }
  if (base === null) {
    return solid === null ? unsupported("<empty-gradient>", "image") : success(solid);
  }
  const gradient = Object.freeze({
    ...base,
    stops: Object.freeze(
      [stops.get("from"), stops.get("via"), stops.get("to"), ...arbitraryStops].filter(
        (stop): stop is TailwindBackgroundGradientStop => stop !== undefined,
      ),
    ),
  });
  return success(gradient);
}

/** Lower one supported intent to rich paint plus an explicit cell fallback. */
export function paintForTailwindBackground(
  intent: TailwindBackgroundIntent,
): TailwindBackgroundPaint {
  if (intent.kind === "color") {
    const color = cellColor(intent.color);
    return Object.freeze({
      rich: Object.freeze({ kind: "solid", color: intent.color }),
      cellFallback:
        color === null
          ? noneFallback("color is not representable by the terminal cell path")
          : Object.freeze({ kind: "solid", color }),
      styleGradient: null,
      styleGradientReason: null,
    });
  }
  const colors = intent.stops.map((stop) => cellColor(stop.color));
  const fallbackColor = colors.find((color): color is string => color !== null) ?? null;
  const styleGradient = styleGradientFor(intent.stops);
  return Object.freeze({
    rich: Object.freeze({
      kind: intent.gradientKind === "radial" ? "radial-gradient" : "linear-gradient",
      direction: intent.direction,
      stops: Object.freeze([...intent.stops]),
    }),
    cellFallback:
      fallbackColor === null
        ? noneFallback("gradient stops are not representable by the terminal cell path")
        : Object.freeze({
            kind: "solid",
            color: fallbackColor,
            approximate: true,
            reason: "uses the first representable gradient stop",
          }),
    styleGradient,
    styleGradientReason:
      styleGradient === null
        ? intent.stops.length === 0
          ? "gradient has no color stops"
          : "a gradient stop has no supported rich color literal"
        : null,
  });
}

function parseGradientUtility(utility: string): TailwindBackgroundParseResult | null {
  const { source, modifier } = splitUtilityModifier(utility);
  if (source === "bg-radial") {
    // A centered farthest-corner ellipse, CSS's default radial gradient.
    const interpolation = parseInterpolationModifier(modifier);
    if (interpolation === false) return unsupported(utility, "gradient");
    return success({
      kind: "gradient",
      gradientKind: "radial",
      direction: "",
      interpolation,
      stops: Object.freeze([]),
    });
  }
  const gradientSource =
    source === "bg-linear" ||
    source.startsWith("-bg-linear-") ||
    source.startsWith("bg-linear-") ||
    source.startsWith("bg-gradient-");
  if (!gradientSource) return null;
  const interpolation = parseInterpolationModifier(modifier);
  if (interpolation === false) return unsupported(utility, "gradient");
  let direction: string | undefined;
  let negative = false;
  const base = source.startsWith("-bg-linear-") ? source.slice(1) : source;
  if (source.startsWith("-bg-linear-")) negative = true;
  if (base === "bg-linear") {
    direction = "to bottom";
  } else if (base.startsWith("bg-gradient-")) {
    direction = DIRECTIONS[base.slice("bg-gradient-".length)];
  } else if (base.startsWith("bg-linear-")) {
    let value = decodeArbitrary(base.slice("bg-linear-".length));
    if (negative && /^\d+(?:\.\d+)?$/u.test(value)) value = `-${value}`;
    direction = DIRECTIONS[value] ?? (isAngle(value) ? angleText(value) : undefined);
  }
  if (direction === undefined) return null;
  return success({
    kind: "gradient",
    gradientKind: "linear",
    direction,
    interpolation,
    stops: Object.freeze([]),
  });
}

function parseGradientStopUtility(utility: string): TailwindBackgroundGradient | null {
  const match = utility.match(/^(from|via|to)-(.+)$/u);
  if (match === null || (match[1] === "via" && match[2] === "none")) return null;
  const roleValue = match[1];
  let role: "from" | "via" | "to";
  if (roleValue === "from") role = "from";
  else if (roleValue === "via") role = "via";
  else if (roleValue === "to") role = "to";
  else return null;
  const raw = decodeArbitrary(match[2]);
  const color = parseTailwindColor(raw);
  const position = parsePosition(raw);
  if (color === null && position === null) return null;
  return Object.freeze({
    kind: "gradient",
    gradientKind: "linear",
    direction: "to right",
    interpolation: null,
    stops: Object.freeze([
      {
        role,
        color,
        position: position ?? (role === "from" ? 0 : role === "via" ? 5_000 : 10_000),
      },
    ]),
  });
}

function parseArbitraryBackground(utility: string, value: string): TailwindBackgroundParseResult {
  const typed = splitArbitraryType(value);
  if (
    (typed.type === "image" || typed.type === "url" || /^url\(/iu.test(typed.value)) &&
    !/^linear-gradient\(/iu.test(typed.value)
  ) {
    return unsupported(utility, "image");
  }
  if (typed.type === "position" || isPositionValue(typed.value)) {
    return unsupported(utility, "position");
  }
  if (typed.type === "size" || typed.type === "length" || isSizeValue(typed.value)) {
    return unsupported(utility, "size");
  }
  if (typed.type === "origin") return unsupported(utility, "origin");
  if (typed.type === "clip") return unsupported(utility, "clip");
  if (/^(?:radial|conic)-gradient\(/iu.test(typed.value)) {
    return unsupported(utility, "gradient");
  }
  const gradient = parseLinearGradient(typed.value);
  if (gradient !== null) return success(gradient);
  if (/^linear-gradient\(/iu.test(typed.value)) {
    return unsupported(utility, "gradient");
  }
  const color = parseTailwindColor(typed.value);
  return color === null ? unsupported(utility, "image") : success({ kind: "color", color });
}

function parseLinearGradient(value: string): TailwindBackgroundGradient | null {
  const match = value.match(/^linear-gradient\((.*)\)$/iu);
  if (match === null) return null;
  const parts = splitTopLevel(match[1], ",");
  if (parts === null || parts.length < 2 || parts.length - 1 > MAX_TAILWIND_BACKGROUND_STOPS) {
    return null;
  }
  const first = parts[0]?.trim() ?? "";
  const interpolationStart = first.indexOf(" in ");
  const directionSource = interpolationStart === -1 ? first : first.slice(0, interpolationStart);
  const interpolationValue =
    interpolationStart === -1
      ? /^in\s/iu.test(first)
        ? first.slice(3)
        : null
      : first.slice(interpolationStart + 4);
  const hasDirection =
    /^to\s/iu.test(directionSource) || /^in\s/iu.test(first) || isAngle(directionSource);
  const interpolation = parseInterpolationModifier(interpolationValue);
  if (interpolation === false) return null;
  const direction = hasDirection && !/^in\s/iu.test(first) ? directionSource : "to right";
  const sourceStops = hasDirection ? parts.slice(1) : parts;
  const stops: TailwindBackgroundGradientStop[] = [];
  for (const [index, part] of sourceStops.entries()) {
    const tokens = splitTopLevel(part, " ");
    if (tokens === null || tokens.length < 1 || tokens.length > 2) return null;
    const color = parseTailwindColor(tokens[0] ?? "");
    if (color === null) return null;
    const position =
      tokens[1] === undefined
        ? defaultPosition(index, sourceStops.length)
        : parsePosition(tokens[1]);
    if (position === null) return null;
    stops.push({ role: "arbitrary", color, position });
  }
  return Object.freeze({
    kind: "gradient",
    gradientKind: "linear",
    direction,
    interpolation,
    stops: Object.freeze(stops.map((stop) => Object.freeze(stop))),
  });
}

/**
 * Whether rich paint can draw this stop color: an opaque palette, hex, named
 * or keyword color. `current`, `inherit`, `transparent`, alpha modifiers and
 * functional colors have no rich literal.
 */
export function isDrawableGradientStop(stop: TailwindBackgroundGradientStop): boolean {
  if (stop.color === null) return false;
  const color = richColorText(stop.color);
  return color !== null && !color.includes("transparent");
}

function styleGradientFor(stops: readonly TailwindBackgroundGradientStop[]): StyleGradient | null {
  const styleStops: StyleGradientStop[] = [];
  for (const stop of stops) {
    if (stop.color === null) return null;
    const color = richColorText(stop.color);
    if (color === null) return null;
    styleStops.push(Object.freeze({ color, position: stop.position }));
  }
  return styleStops.length === 0 ? null : Object.freeze({ stops: Object.freeze(styleStops) });
}

function richColorText(color: TailwindColorIntent): string | null {
  let raw: string | null;
  switch (color.kind) {
    case "palette":
      // Palette colors are oklch; themes resolve truecolor literals.
      raw = tailwindColorToTerminalLiteral({ ...color, alpha: 1 });
      break;
    case "hex":
      return color.value;
    case "named":
      raw = tailwindColorToTerminalLiteral({ ...color, alpha: 1 });
      break;
    case "keyword":
      raw = color.value === "current" || color.value === "inherit" ? null : color.value;
      break;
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
  }
  if (raw === null || color.alpha === null) return null;
  if (color.alpha === 0) return "transparent";
  if (color.alpha === 1) return raw;
  return `color-mix(in srgb, ${raw} ${color.alpha * 100}%, transparent)`;
}

function cellColor(color: TailwindColorIntent | null): string | null {
  return color === null ? null : tailwindColorToTerminalLiteral(color);
}

function unsupported(
  utility: string,
  feature: TailwindBackgroundUnsupportedFeature | "gradient",
): TailwindBackgroundParseResult {
  const property =
    feature === "gradient"
      ? "background-gradient"
      : feature === "blend"
        ? "background-blend-mode"
        : (`background-${feature}` as TailwindBackgroundDiagnostic["property"]);
  return Object.freeze({
    ok: false,
    kind: "unsupported",
    diagnostic: Object.freeze({
      code: UNSUPPORTED_PROPERTY,
      utility,
      property,
      reason: "The namespace has no safe terminal or PaintIR representation.",
      remedy:
        "Replace the property with a supported terminal utility or handle the diagnostic explicitly.",
    }),
  });
}

function success(value: TailwindBackgroundIntent): TailwindBackgroundParseResult {
  return Object.freeze({ ok: true, value: Object.freeze(value) });
}

function unrecognized(utility: string): TailwindBackgroundParseResult {
  return Object.freeze({
    ok: false,
    kind: "unrecognized",
    utility,
    reason: "not a background-family utility",
    remedy: "forward the utility to its owning family",
  });
}

function normalizeUtility(input: string): string | null {
  if (
    typeof input !== "string" ||
    input.length === 0 ||
    input.length > MAX_TAILWIND_BACKGROUND_LENGTH
  ) {
    return null;
  }
  const value = input.startsWith(".") ? input.slice(1) : input;
  return value.length === 0 || hasTopLevelColon(value) ? null : value;
}

function diagnosticUtility(input: unknown): string {
  return typeof input === "string" && input.length <= MAX_TAILWIND_BACKGROUND_LENGTH
    ? input
    : `<background:length=${typeof input === "string" ? input.length : 0}>`;
}

function arbitraryValue(value: string, prefix: string): string | null {
  if (!value.startsWith(prefix)) return null;
  const body = value.slice(prefix.length);
  return body.startsWith("[") && body.endsWith("]") ? decodeArbitrary(body) : null;
}

function hasTopLevelColon(value: string): boolean {
  let depth = 0;
  for (const character of value) {
    if (character === "[") depth += 1;
    else if (character === "]") depth -= 1;
    else if (character === ":" && depth === 0) return true;
    if (depth < 0) return true;
  }
  return depth !== 0;
}

function decodeArbitrary(value: string): string {
  const body = value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
  let output = "";
  for (let index = 0; index < body.length; index += 1) {
    const character = body[index];
    const next = body[index + 1];
    if (character === "\\" && next !== undefined && "\\[]_".includes(next)) {
      output += next;
      index += 1;
    } else {
      output += character;
    }
  }
  return output.replaceAll("_", " ").trim();
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry: unknown) => typeof entry === "string");
}

function splitArbitraryType(
  value: string,
): Readonly<{ readonly type: string | null; readonly value: string }> {
  const match = value.match(/^([a-z-]+):(.*)$/iu);
  return match === null
    ? Object.freeze({ type: null, value })
    : Object.freeze({ type: match[1]?.toLowerCase() ?? null, value: match[2] ?? "" });
}

function isPositionValue(value: string): boolean {
  return /^(?:left|center|right|top|bottom|(?:-?\d+(?:\.\d+)?)(?:%|px|c))(?:\s|$)/iu.test(value);
}

function isSizeValue(value: string): boolean {
  return /^(?:auto|cover|contain|(?:-?\d+(?:\.\d+)?)(?:%|px|c))(?:\s|$)/iu.test(value);
}

function isAngle(value: string): boolean {
  return /^-?\d+(?:\.\d+)?(?:deg)?$/u.test(value);
}

function angleText(value: string): string {
  return value.endsWith("deg") ? value : `${value}deg`;
}

function parseInterpolationModifier(value: string | null): string | null | false {
  if (value === null || value === "") return null;
  const normalized = value.toLowerCase();
  return /^(?:oklab|oklch|srgb|hsl|longer|shorter|increasing|decreasing)$/u.test(normalized)
    ? normalized
    : false;
}

function splitUtilityModifier(
  value: string,
): Readonly<{ readonly source: string; readonly modifier: string | null }> {
  let depth = 0;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (character === "[") depth += 1;
    else if (character === "]") depth -= 1;
    else if (character === "/" && depth === 0) {
      return Object.freeze({ source: value.slice(0, index), modifier: value.slice(index + 1) });
    }
  }
  return Object.freeze({ source: value, modifier: null });
}

function parsePosition(value: string): number | null {
  const match = value.match(/^(\d+(?:\.\d+)?)%$/u);
  if (match === null) return null;
  const position = Number(match[1]) * 100;
  return Number.isSafeInteger(position) && position >= 0 && position <= 10_000 ? position : null;
}

function defaultPosition(index: number, count: number): number {
  return count <= 1 ? index * 10_000 : Math.round((index * 10_000) / (count - 1));
}

function splitTopLevel(input: string, separator: "," | " "): string[] | null {
  const values: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];
    if (character === "(") depth += 1;
    else if (character === ")") depth -= 1;
    if (depth < 0) return null;
    if (depth === 0 && (separator === "," ? character === "," : /\s/u.test(character))) {
      const part = input.slice(start, index).trim();
      if (part) values.push(part);
      start = index + 1;
    }
  }
  if (depth !== 0) return null;
  const final = input.slice(start).trim();
  if (final) values.push(final);
  return values;
}

function noneFallback(reason: string): TailwindBackgroundCellFallback {
  return Object.freeze({ kind: "none", reason });
}
