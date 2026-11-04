import type { StyleCompilation } from "@sytui/core";

import { colorWitnessValue } from "./tailwind-compatibility-color-fixture.ts";
import type {
  TailwindCompatibilityOracleEvidence,
  TailwindCompatibilityProbe,
  TailwindCompatibilityProfile,
  TailwindCompatibilityRoute,
} from "./tailwind-compatibility.ts";

type CompiledStyle = StyleCompilation;

/** Independently written witness tables for the typed rich paint a cell profile degrades. */
const FONT_WEIGHTS: Readonly<Record<string, number>> = {
  "font-thin": 100,
  "font-extralight": 200,
  "font-light": 300,
  "font-medium": 500,
  "font-semibold": 600,
  "font-extrabold": 800,
  "font-black": 900,
};
const DISPLAY_SIZES: Readonly<Record<string, number>> = {
  "text-2xl": 2,
  "text-3xl": 3,
  "text-4xl": 4,
  "text-5xl": 5,
  "text-6xl": 6,
  "text-7xl": 7,
  "text-8xl": 8,
  "text-9xl": 9,
};
/** Cells have no weight between normal and bold: 600 and heavier draw bold. */
const CELL_BOLD_WEIGHT = 600;
const GRADIENT_DIRECTIONS: Readonly<Record<string, string>> = {
  t: "to top",
  tr: "to top right",
  r: "to right",
  br: "to bottom right",
  b: "to bottom",
  bl: "to bottom left",
  l: "to left",
  tl: "to top left",
};
/** Logical-pixel radii; `full` is the pill radius. */
const RADIUS_PIXELS: Readonly<Record<string, number>> = {
  none: 0,
  sm: 2,
  "": 4,
  md: 6,
  lg: 8,
  xl: 12,
  "2xl": 16,
  "3xl": 24,
  full: 1024,
};
const CORNERS_BY_SIDE: Readonly<Record<string, readonly string[]>> = {
  t: ["topLeft", "topRight"],
  r: ["topRight", "bottomRight"],
  b: ["bottomRight", "bottomLeft"],
  l: ["topLeft", "bottomLeft"],
  tl: ["topLeft"],
  tr: ["topRight"],
  br: ["bottomRight"],
  bl: ["bottomLeft"],
};
const CORNER_ORDER = ["topLeft", "topRight", "bottomRight", "bottomLeft"] as const;
/** Presets as [offset y, blur, inset, whether cells draw a hard shadow]. */
const SHADOW_PRESETS: Readonly<Record<string, readonly [number, number, boolean, boolean]>> = {
  "shadow-2xs": [1, 0, false, true],
  "shadow-xs": [1, 2, false, false],
  "shadow-sm": [1, 3, false, false],
  shadow: [2, 6, false, false],
  "shadow-md": [4, 8, false, false],
  "shadow-lg": [8, 16, false, false],
  "shadow-xl": [12, 24, false, false],
  "shadow-2xl": [20, 40, false, false],
  "shadow-inner": [2, 4, true, false],
};

interface RichExpectation {
  readonly property: string;
  readonly expectedValue: string;
  readonly observedValue: string;
  /** Whether the cell profile keeps its explicit fallback for this utility. */
  readonly cellFallbackHolds: boolean;
  readonly cellFallbackWitness: string;
}

const bodyOf = (token: string): string => token.split(":").at(-1) ?? token;

/**
 * Utilities compiled for a probe. A bare gradient shape or stop paints nothing on its own, so
 * the witness adds the companions that make the gradient observable.
 */
export function richWitnessUtilities(
  probe: Pick<TailwindCompatibilityProbe, "classification" | "property" | "token">,
): string {
  const { property, token } = probe;
  if (probe.classification !== "approximated-cell-fallback") return token;
  if (property !== "background-gradient") return token;
  const body = bodyOf(token);
  if (body.startsWith("bg-gradient-to-")) return `${token} from-black to-white`;
  if (body.startsWith("from-")) return `bg-gradient-to-b ${token} to-white`;
  if (body.startsWith("via-")) return `bg-gradient-to-b from-black ${token} to-white`;
  return `bg-gradient-to-b from-black ${token}`;
}

/**
 * Oracle for typed rich paint (typography, gradients, radii, shadow presets) on the PaintIR and
 * cell-fallback routes, or null when the probe is not one of those utilities.
 */
export function richPaintOracle(
  probe: TailwindCompatibilityProbe,
  profile: TailwindCompatibilityProfile,
  expected: TailwindCompatibilityRoute,
  value: CompiledStyle,
  noOp: boolean,
): TailwindCompatibilityOracleEvidence | null {
  if (expected !== "paintir" && expected !== "cell-fallback") return null;
  const expectation = richExpectation(probe, profile, value);
  if (expectation === null) return null;
  const exact = expectation.expectedValue === expectation.observedValue;
  const fallback = expected === "cell-fallback";
  const observed = exact && !noOp && (!fallback || expectation.cellFallbackHolds);
  return {
    kind: fallback ? "cell-fallback" : "paintir",
    observed,
    property: probe.property,
    edge: null,
    expectedValue: expectation.expectedValue,
    observedValue: expectation.observedValue,
    noOp,
    witness: witnessFor(expectation, exact, noOp, fallback),
  };
}

function witnessFor(
  expectation: RichExpectation,
  exact: boolean,
  noOp: boolean,
  fallback: boolean,
): string {
  if (noOp) return fallback ? "cell-fallback-no-op" : "paintir-no-op";
  if (!exact) return fallback ? `wrong-value:${expectation.property}` : "paintir-wrong-field-value";
  if (fallback && !expectation.cellFallbackHolds) return expectation.cellFallbackWitness;
  return fallback ? `cell-fallback:${expectation.property}` : `paintir:${expectation.property}`;
}

function richExpectation(
  probe: TailwindCompatibilityProbe,
  profile: TailwindCompatibilityProfile,
  value: CompiledStyle,
): RichExpectation | null {
  const body = bodyOf(probe.token);
  switch (probe.property) {
    case "font-weight":
    case "font-family":
    case "font-size":
      return Object.hasOwn(FONT_WEIGHTS, body) ||
        Object.hasOwn(DISPLAY_SIZES, body) ||
        body === "font-mono"
        ? typographyExpectation(probe.property, body, value)
        : null;
    case "background-gradient":
      return gradientExpectation(body, profile, value);
    case "border-radius":
      return radiusExpectation(body, value);
    case "box-shadow":
      return Object.hasOwn(SHADOW_PRESETS, body) ? shadowExpectation(body, value) : null;
    case null:
    default:
      return null;
  }
}

function typographyExpectation(
  property: string,
  body: string,
  value: CompiledStyle,
): RichExpectation {
  const weight = FONT_WEIGHTS[body] ?? 400;
  const expectedEmphasis = weight >= CELL_BOLD_WEIGHT ? ["bold"] : [];
  const typography = value.ir.paint.typography;
  const emphasis = JSON.stringify(value.ir.paint.emphasis);
  return {
    property,
    expectedValue: JSON.stringify({
      family: body === "font-mono" ? "mono" : "sans",
      weight,
      size: DISPLAY_SIZES[body] ?? 1,
    }),
    observedValue: JSON.stringify({
      family: typography.family,
      weight: typography.weight,
      size: typography.size,
    }),
    cellFallbackHolds: emphasis === JSON.stringify(expectedEmphasis),
    cellFallbackWitness: `cell-degradation-missing:${emphasis}`,
  };
}

function gradientExpectation(
  body: string,
  profile: TailwindCompatibilityProfile,
  value: CompiledStyle,
): RichExpectation | null {
  const stops = gradientStops(body, profile);
  if (stops === null) return null;
  const shape = body.startsWith("bg-gradient-to-") ? body.slice("bg-gradient-to-".length) : "b";
  const gradient = value.ir.paint.gradient;
  return {
    property: "background-gradient",
    expectedValue: JSON.stringify({ stops, direction: GRADIENT_DIRECTIONS[shape] }),
    observedValue:
      gradient === null
        ? "null"
        : JSON.stringify({
            stops: gradient.stops.map(({ position, color }) => ({ position, color })),
            direction: gradient.direction,
          }),
    cellFallbackHolds: value.ir.paint.cellFallback.gradient.kind !== "none",
    cellFallbackWitness: "paint-cell-fallback-missing",
  };
}

function gradientStops(
  body: string,
  profile: TailwindCompatibilityProfile,
): readonly { readonly position: number; readonly color: string }[] | null {
  const stop = (position: number, name: string) => {
    const color =
      name === "black" || name === "white"
        ? name
        : colorWitnessValue(`bg-${name}`, "background-color", profile);
    return color === null ? null : { position, color };
  };
  const named = (prefix: string) => body.slice(prefix.length);
  const stops = body.startsWith("bg-gradient-to-")
    ? [stop(0, "black"), stop(10_000, "white")]
    : body.startsWith("from-")
      ? [stop(0, named("from-")), stop(10_000, "white")]
      : body.startsWith("via-")
        ? [stop(0, "black"), stop(5_000, named("via-")), stop(10_000, "white")]
        : body.startsWith("to-")
          ? [stop(0, "black"), stop(10_000, named("to-"))]
          : [];
  return stops.length === 0 || stops.some((entry) => entry === null)
    ? null
    : stops.filter((entry) => entry !== null);
}

function radiusExpectation(body: string, value: CompiledStyle): RichExpectation | null {
  const match =
    /^rounded(?:-(t|r|b|l|tl|tr|br|bl))?(?:-(none|sm|md|lg|xl|2xl|3xl|full|\d+))?$/u.exec(body);
  if (match === null) return null;
  const side = match[1];
  const size = match[2] ?? "";
  const pixels = /^\d+$/u.test(size) ? Number(size) : RADIUS_PIXELS[size];
  if (pixels === undefined) return null;
  const corners = side === undefined ? null : (CORNERS_BY_SIDE[side] ?? null);
  const paint = value.ir.paint;
  const cornerRadii =
    corners === null ? null : CORNER_ORDER.filter((corner) => corners.includes(corner));
  return {
    property: "border-radius",
    expectedValue: JSON.stringify({
      radius: corners === null ? pixels : 0,
      cornerRadii:
        cornerRadii === null
          ? null
          : Object.fromEntries(cornerRadii.map((corner) => [corner, pixels])),
    }),
    observedValue: JSON.stringify({ radius: paint.radius, cornerRadii: paint.cornerRadii }),
    // Uniform radii keep a rounded cell fallback; per-corner radii degrade to square cells.
    cellFallbackHolds: paint.cellFallback.radius === (corners === null ? pixels : 0),
    cellFallbackWitness: `cell-fallback-radius:${paint.cellFallback.radius}`,
  };
}

function shadowExpectation(body: string, value: CompiledStyle): RichExpectation | null {
  const preset = SHADOW_PRESETS[body];
  if (preset === undefined) return null;
  const [offsetY, blurRadius, inset, hardCell] = preset;
  const shadow = value.ir.paint.shadow;
  return {
    property: "box-shadow",
    expectedValue: JSON.stringify({ x: 0, y: offsetY, blurRadius, spread: 0, inset }),
    observedValue:
      shadow === null
        ? "null"
        : JSON.stringify({
            x: shadow.offset.x,
            y: shadow.offset.y,
            blurRadius: shadow.blurRadius,
            spread: shadow.spread,
            inset: shadow.inset === true,
          }),
    cellFallbackHolds: value.ir.paint.cellFallback.shadow.kind === (hardCell ? "hard" : "none"),
    cellFallbackWitness: `cell-fallback-shadow:${value.ir.paint.cellFallback.shadow.kind}`,
  };
}
