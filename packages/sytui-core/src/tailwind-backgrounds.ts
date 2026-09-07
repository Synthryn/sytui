import type { StyleGradient, StyleGradientStop } from "@sytui/spec";

import { parseTailwindColor, type TailwindColorIntent } from "./tailwind-colors.ts";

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
    | "background-position"
    | "background-repeat"
    | "background-size";
  readonly reason: "The namespace has no safe terminal or PaintIR representation.";
  readonly remedy: "Replace the property with a supported terminal utility or handle the diagnostic explicitly.";
}

export type TailwindBackgroundGradientKind = "linear";

export interface TailwindBackgroundGradientStop {
  readonly role: "from" | "via" | "to" | "arbitrary";
  readonly color: TailwindColorIntent;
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
  readonly stops: readonly TailwindBackgroundGradientStop[];
}

export type TailwindBackgroundIntent = TailwindBackgroundColor | TailwindBackgroundGradient;

export type TailwindBackgroundParseResult =
  | Readonly<{ readonly ok: true; readonly value: TailwindBackgroundIntent }>
  | Readonly<{ readonly ok: false; readonly diagnostic: TailwindBackgroundDiagnostic }>;

export interface TailwindBackgroundCellFallback {
  readonly kind: "none" | "solid";
  readonly color?: string;
  readonly approximate?: boolean;
  readonly reason?: string;
}

export interface TailwindBackgroundRichPaint {
  readonly kind: "solid" | "linear-gradient";
  readonly color?: TailwindColorIntent;
  readonly direction?: string;
  readonly stops?: readonly TailwindBackgroundGradientStop[];
}

export interface TailwindBackgroundPaint {
  readonly rich: TailwindBackgroundRichPaint;
  readonly cellFallback: TailwindBackgroundCellFallback;
  /** Public StyleIR-compatible gradient when all stops have bounded positions. */
  readonly styleGradient: StyleGradient | null;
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
    "bg-center": "position",
    "bg-left": "position",
    "bg-left-bottom": "position",
    "bg-left-top": "position",
    "bg-right": "position",
    "bg-right-bottom": "position",
    "bg-right-top": "position",
    "bg-top": "position",
    "bg-fixed": "attachment",
    "bg-local": "attachment",
    "bg-scroll": "attachment",
    "bg-no-repeat": "repeat",
    "bg-repeat": "repeat",
    "bg-repeat-round": "repeat",
    "bg-repeat-space": "repeat",
    "bg-repeat-x": "repeat",
    "bg-repeat-y": "repeat",
    "bg-clip-border": "clip",
    "bg-clip-content": "clip",
    "bg-clip-padding": "clip",
    "bg-clip-text": "clip",
    "bg-origin-border": "clip",
    "bg-origin-content": "clip",
    "bg-origin-padding": "clip",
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
    utility === "bg-radial" ||
    utility.startsWith("bg-radial-") ||
    utility === "bg-conic" ||
    utility.startsWith("bg-conic-")
  ) {
    return unsupported(utility, "gradient");
  }

  const gradient = parseGradientUtility(utility);
  if (gradient !== null) return success(gradient);

  const stop = parseGradientStopUtility(utility);
  if (stop !== null) return success(stop);

  const arbitrary = arbitraryValue(utility, "bg-");
  if (arbitrary !== null) return parseArbitraryBackground(utility, arbitrary);

  const colorValue = utility.startsWith("bg-") ? utility.slice(3) : "";
  const color = colorValue === "" ? null : parseTailwindColor(colorValue);
  return color === null
    ? unsupported(utility, utility.startsWith("bg-") ? "image" : "image")
    : success({ kind: "color", color });
}

/** Compatibility spelling for callers that name the input a background token. */
export const parseTailwindBackground = parseTailwindBackgroundUtility;

/** Return a stable diagnostic for a known but unsupported background utility. */
export function diagnoseTailwindBackground(input: string): TailwindBackgroundDiagnostic | null {
  const result = parseTailwindBackgroundUtility(input);
  return result.ok ? null : result.diagnostic;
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
      if (stop.role !== "arbitrary") stops.set(stop.role, stop);
    }
    base ??= parsed.value;
  }
  if (base === null) {
    return solid === null ? unsupported("<empty-gradient>", "image") : success(solid);
  }
  const gradient = Object.freeze({
    ...base,
    stops: Object.freeze(
      [stops.get("from"), stops.get("via"), stops.get("to")].filter(
        (stop): stop is TailwindBackgroundGradientStop => stop !== undefined,
      ),
    ),
  });
  return success(gradient);
}

/** Lower one supported intent to rich paint plus an explicit cell fallback. */
export function richPaintForTailwindBackground(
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
    });
  }
  const colors = intent.stops.map((stop) => cellColor(stop.color));
  const fallbackColor = colors.find((color): color is string => color !== null) ?? null;
  const styleGradient = styleGradientFor(intent.stops);
  return Object.freeze({
    rich: Object.freeze({
      kind: "linear-gradient",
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
  });
}

function parseGradientUtility(utility: string): TailwindBackgroundGradient | null {
  let direction: string | undefined;
  if (utility === "bg-linear") {
    direction = "to bottom";
  } else if (utility.startsWith("bg-gradient-")) {
    direction = DIRECTIONS[utility.slice("bg-gradient-".length)];
  } else if (utility.startsWith("bg-linear-")) {
    const value = decodeArbitrary(utility.slice("bg-linear-".length));
    direction =
      DIRECTIONS[value] ??
      (isAngle(value) ? (value.endsWith("deg") ? value : `${value}deg`) : undefined);
  }
  if (direction === undefined) return null;
  return Object.freeze({
    kind: "gradient",
    gradientKind: "linear",
    direction,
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
  if (color === null) return null;
  const position = role === "from" ? 0 : role === "via" ? 5_000 : 10_000;
  return Object.freeze({
    kind: "gradient",
    gradientKind: "linear",
    direction: "to right",
    stops: Object.freeze([{ role, color, position }]),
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
  if (typed.type === "clip") return unsupported(utility, "clip");
  if (/^(?:radial|conic)-gradient\(/iu.test(typed.value)) {
    return unsupported(utility, "gradient");
  }
  const gradient = parseLinearGradient(typed.value);
  if (gradient !== null) return success(gradient);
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
  const hasDirection = /^to\s/iu.test(first) || /^in\s/iu.test(first) || isAngle(first);
  const direction = hasDirection ? first : "to right";
  const sourceStops = hasDirection ? parts.slice(1) : parts;
  const stops: TailwindBackgroundGradientStop[] = [];
  for (const [index, part] of sourceStops.entries()) {
    const tokens = splitTopLevel(part, " ");
    if (tokens === null || tokens.length < 1 || tokens.length > 2) return null;
    const color = parseTailwindColor(tokens[0] ?? "");
    if (color === null) return null;
    const position =
      tokens[1] === undefined
        ? defaultPosition(index, sourceStops.length - 1)
        : parsePosition(tokens[1]);
    if (position === null) return null;
    stops.push({ role: "arbitrary", color, position });
  }
  return Object.freeze({
    kind: "gradient",
    gradientKind: "linear",
    direction,
    stops: Object.freeze(stops.map((stop) => Object.freeze(stop))),
  });
}

function styleGradientFor(stops: readonly TailwindBackgroundGradientStop[]): StyleGradient | null {
  const styleStops: StyleGradientStop[] = [];
  for (const stop of stops) {
    const color = richColorText(stop.color);
    if (color === null) return null;
    styleStops.push(Object.freeze({ color, position: stop.position }));
  }
  return styleStops.length === 0 ? null : Object.freeze({ stops: Object.freeze(styleStops) });
}

function richColorText(color: TailwindColorIntent): string | null {
  switch (color.kind) {
    case "palette":
      return color.value;
    case "hex":
      return color.value;
    case "named":
      return color.name;
    case "keyword":
      return color.value === "current" || color.value === "inherit" ? null : color.value;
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
}

function cellColor(color: TailwindColorIntent): string | null {
  if (color.alpha !== 1) return null;
  if (color.kind === "keyword" && (color.value === "black" || color.value === "white")) {
    return color.value;
  }
  if (color.kind === "named" && (color.name === "black" || color.name === "white")) {
    return color.name;
  }
  if (color.kind === "hex") {
    return `truecolor:${toHex(color.red)}${toHex(color.green)}${toHex(color.blue)}`;
  }
  return null;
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
  return /^\d+(?:\.\d+)?(?:deg)?$/u.test(value);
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

function toHex(value: number): string {
  return value.toString(16).padStart(2, "0");
}

function noneFallback(reason: string): TailwindBackgroundCellFallback {
  return Object.freeze({ kind: "none", reason });
}
