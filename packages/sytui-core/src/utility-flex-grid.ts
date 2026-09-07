import type { LengthValue } from "@sytui/spec";

import {
  StyleInputError,
  invalid,
  limit,
  unsafe,
  validateUtilityToken,
} from "./style-validation.ts";

/** Values understood by the retained flex subset. */
export type FlexDirection = "row" | "row-reverse" | "column" | "column-reverse";
export type FlexWrap = "nowrap" | "wrap" | "wrap-reverse";
export type FlexAlignment =
  | "start"
  | "center"
  | "end"
  | "stretch"
  | "baseline"
  | "space-between"
  | "space-around"
  | "space-evenly";
export type FlexSelfAlignment =
  | "auto"
  | Exclude<FlexAlignment, "space-between" | "space-around" | "space-evenly">;
export type GridAutoFlow = "row" | "row-dense" | "column" | "column-dense";

export type GridPlacementLine =
  | "auto"
  | "full"
  | Readonly<{ readonly kind: "line"; readonly value: number }>
  | Readonly<{ readonly kind: "span"; readonly value: number }>;

/** The small, typed state that a coordinator can fold into its style state. */
export interface MutableFlexGridStyle {
  display: "flex" | "grid";
  flexDirection: FlexDirection;
  flexWrap: FlexWrap;
  flexGrow: number;
  flexShrink: number;
  flexBasis: LengthValue;
  order: number;
  justifyContent: FlexAlignment;
  justifyItems: FlexSelfAlignment;
  justifySelf: FlexSelfAlignment;
  alignItems: FlexSelfAlignment;
  alignContent: FlexAlignment;
  alignSelf: FlexSelfAlignment;
  placeContent: FlexAlignment;
  placeItems: FlexSelfAlignment;
  placeSelf: FlexSelfAlignment;
  gap: number;
  rowGap: number;
  columnGap: number;
  gridTemplateColumns: string | null;
  gridTemplateRows: string | null;
  gridAutoColumns: string | null;
  gridAutoRows: string | null;
  gridAutoFlow: GridAutoFlow;
  gridColumnStart: GridPlacementLine;
  gridColumnEnd: GridPlacementLine;
  gridRowStart: GridPlacementLine;
  gridRowEnd: GridPlacementLine;
}

export type FlexGridStyle = MutableFlexGridStyle;

/** A target can be the family state itself or a host state with a family slot. */
export interface FlexGridStyleTarget {
  readonly flexGrid: MutableFlexGridStyle;
}

export type FlexGridUtilityTarget = MutableFlexGridStyle | FlexGridStyleTarget;

export const MAX_FLEX_WEIGHT = 1_000_000;
export const MAX_FLEX_ORDER = 1_000_000;
export const MAX_GRID_TRACK_BYTES = 256;
export const MAX_GRID_TRACKS = 64;

const ALIGNMENT_VALUES = [
  "start",
  "center",
  "end",
  "stretch",
  "baseline",
  "space-between",
  "space-around",
  "space-evenly",
] as const;
const SELF_ALIGNMENT_VALUES = ["auto", "start", "center", "end", "stretch", "baseline"] as const;

/** Create defaults matching the retained engine's flex defaults. */
export function createFlexGridStyle(): MutableFlexGridStyle {
  return {
    display: "flex",
    flexDirection: "column",
    flexWrap: "nowrap",
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: Object.freeze({ kind: "auto" }),
    order: 0,
    justifyContent: "start",
    justifyItems: "stretch",
    justifySelf: "auto",
    alignItems: "stretch",
    alignContent: "stretch",
    alignSelf: "auto",
    placeContent: "stretch",
    placeItems: "stretch",
    placeSelf: "auto",
    gap: 0,
    rowGap: 0,
    columnGap: 0,
    gridTemplateColumns: null,
    gridTemplateRows: null,
    gridAutoColumns: null,
    gridAutoRows: null,
    gridAutoFlow: "row",
    gridColumnStart: "auto",
    gridColumnEnd: "auto",
    gridRowStart: "auto",
    gridRowEnd: "auto",
  };
}

export const createFlexGridState = createFlexGridStyle;

/** Validate a family body before a variant predicate can make it inactive. */
export function validateFlexGridUtility(utility: string, _theme?: unknown): boolean {
  validateUtilityToken(utility);
  const parsed = parseFlexGridUtility(utility);
  if (parsed === null) return false;
  if (parsed.kind === "unsupported") unsupported(parsed.utility, parsed.reason);
  return true;
}

/** Apply one already-parsed family body without implementing browser layout. */
export function applyFlexGridUtility(target: FlexGridUtilityTarget, utility: string): boolean {
  validateUtilityToken(utility);
  const parsed = parseFlexGridUtility(utility);
  if (parsed === null) return false;
  if (parsed.kind === "unsupported") unsupported(parsed.utility, parsed.reason);

  const style = flexGridState(target);
  switch (parsed.kind) {
    case "display":
      style.display = parsed.value;
      return true;
    case "direction":
      style.flexDirection = parsed.value;
      return true;
    case "wrap":
      style.flexWrap = parsed.value;
      return true;
    case "grow":
      style.flexGrow = parsed.value;
      return true;
    case "shrink":
      style.flexShrink = parsed.value;
      return true;
    case "flex":
      style.flexGrow = parsed.value.grow;
      style.flexShrink = parsed.value.shrink;
      style.flexBasis = parsed.value.basis;
      return true;
    case "basis":
      style.flexBasis = parsed.value;
      return true;
    case "order":
      style.order = parsed.value;
      return true;
    case "alignment":
      Reflect.set(style, parsed.property, parsed.value);
      return true;
    case "gap":
      style[parsed.property] = parsed.value;
      return true;
    case "track":
      style[parsed.property] = parsed.value;
      return true;
    case "flow":
      style.gridAutoFlow = parsed.value;
      return true;
    case "placement":
      style[parsed.property] = parsed.value;
      return true;
  }
}

type AlignmentProperty =
  | "justifyContent"
  | "justifyItems"
  | "justifySelf"
  | "alignItems"
  | "alignContent"
  | "alignSelf"
  | "placeContent"
  | "placeItems"
  | "placeSelf";
type GapProperty = "gap" | "rowGap" | "columnGap";
type TrackProperty =
  | "gridTemplateColumns"
  | "gridTemplateRows"
  | "gridAutoColumns"
  | "gridAutoRows";
type PlacementProperty = "gridColumnStart" | "gridColumnEnd" | "gridRowStart" | "gridRowEnd";

type FlexGridUtility =
  | Readonly<{ readonly kind: "display"; readonly value: "flex" | "grid" }>
  | Readonly<{ readonly kind: "direction"; readonly value: FlexDirection }>
  | Readonly<{ readonly kind: "wrap"; readonly value: FlexWrap }>
  | Readonly<{ readonly kind: "grow" | "shrink"; readonly value: number }>
  | Readonly<{
      readonly kind: "flex";
      readonly value: Readonly<{
        readonly grow: number;
        readonly shrink: number;
        readonly basis: LengthValue;
      }>;
    }>
  | Readonly<{ readonly kind: "basis"; readonly value: LengthValue }>
  | Readonly<{ readonly kind: "order"; readonly value: number }>
  | Readonly<{
      readonly kind: "alignment";
      readonly property: AlignmentProperty;
      readonly value: FlexAlignment | FlexSelfAlignment;
    }>
  | Readonly<{
      readonly kind: "gap";
      readonly property: GapProperty;
      readonly value: number;
    }>
  | Readonly<{
      readonly kind: "track";
      readonly property: TrackProperty;
      readonly value: string;
    }>
  | Readonly<{ readonly kind: "flow"; readonly value: GridAutoFlow }>
  | Readonly<{
      readonly kind: "placement";
      readonly property: PlacementProperty;
      readonly value: GridPlacementLine;
    }>
  | Readonly<{ readonly kind: "unsupported"; readonly utility: string; readonly reason: string }>;

function parseFlexGridUtility(utility: string): FlexGridUtility | null {
  const basic = parseFlexBasic(utility);
  if (basic !== null) return basic;

  const grow = utility === "grow" ? "1" : utilityValue(utility, "grow");
  if (grow !== undefined) return { kind: "grow", value: integer(grow, "grow", MAX_FLEX_WEIGHT) };
  const shrink = utility === "shrink" ? "1" : utilityValue(utility, "shrink");
  if (shrink !== undefined)
    return { kind: "shrink", value: integer(shrink, "shrink", MAX_FLEX_WEIGHT) };
  const basis = utilityValue(utility, "basis");
  if (basis !== undefined) return { kind: "basis", value: length(basis, "basis") };

  const order = utilityValue(utility, "order");
  if (order !== undefined) return { kind: "order", value: orderValue(order) };
  if (utility.startsWith("-order-")) {
    const orderValueText = utility.slice("-order-".length);
    return { kind: "order", value: -integer(orderValueText, "order", MAX_FLEX_ORDER) };
  }

  const gap = parseGap(utility);
  if (gap !== null) return gap;
  const alignmentUtility = parseAlignment(utility);
  if (alignmentUtility !== null) return alignmentUtility;
  const trackUtility = parseTrack(utility);
  if (trackUtility !== null) return trackUtility;
  const flow = parseFlow(utility);
  if (flow !== null) return flow;
  const placement = parsePlacement(utility);
  if (placement !== null) return placement;
  return parseUnsupported(utility);
}

function parseFlexBasic(utility: string): FlexGridUtility | null {
  if (utility === "flex" || utility === "inline-flex") return { kind: "display", value: "flex" };
  if (utility === "grid" || utility === "inline-grid") return { kind: "display", value: "grid" };
  if (utility === "flex-row") return { kind: "direction", value: "row" };
  if (utility === "flex-row-reverse") return { kind: "direction", value: "row-reverse" };
  if (utility === "flex-col") return { kind: "direction", value: "column" };
  if (utility === "flex-col-reverse") return { kind: "direction", value: "column-reverse" };
  if (utility === "flex-nowrap") return { kind: "wrap", value: "nowrap" };
  if (utility === "flex-no-wrap") return { kind: "wrap", value: "nowrap" };
  if (utility === "flex-wrap") return { kind: "wrap", value: "wrap" };
  if (utility === "flex-wrap-reverse") return { kind: "wrap", value: "wrap-reverse" };
  if (utility === "flex-1") return flexShorthand(1, 1, { kind: "cells", value: 0 });
  if (utility === "flex-auto") return flexShorthand(1, 1, { kind: "auto" });
  if (utility === "flex-initial") return flexShorthand(0, 1, { kind: "auto" });
  if (utility === "flex-none") return flexShorthand(0, 0, { kind: "auto" });
  if (utility === "flex-grow") return { kind: "grow", value: 1 };
  if (utility === "flex-grow-0") return { kind: "grow", value: 0 };
  if (utility === "flex-shrink") return { kind: "shrink", value: 1 };
  if (utility === "flex-shrink-0") return { kind: "shrink", value: 0 };

  return null;
}

function parseUnsupported(utility: string): FlexGridUtility | null {
  if (
    utility === "flex-flow" ||
    utility.startsWith("flex-[") ||
    utility.startsWith("flex-") ||
    utility === "align-tracks" ||
    utility === "grid-flow" ||
    utility.startsWith("grid-[") ||
    utility.startsWith("grid-gap-") ||
    utility.startsWith("grid-template-") ||
    utility.startsWith("grid-area-")
  ) {
    return {
      kind: "unsupported",
      utility,
      reason: "the shorthand or browser-only grid grammar is not retained",
    };
  }
  return null;
}

function flexShorthand(grow: number, shrink: number, basis: LengthValue): FlexGridUtility {
  return { kind: "flex", value: Object.freeze({ grow, shrink, basis: Object.freeze(basis) }) };
}

function parseAlignment(utility: string): FlexGridUtility | null {
  const families: readonly [string, AlignmentProperty][] = [
    ["justify-content", "justifyContent"],
    ["justify-items", "justifyItems"],
    ["justify-self", "justifySelf"],
    ["items", "alignItems"],
    ["content", "alignContent"],
    ["self", "alignSelf"],
    ["place-content", "placeContent"],
    ["place-items", "placeItems"],
    ["place-self", "placeSelf"],
  ];
  for (const [prefix, property] of families) {
    const marker = `${prefix}-`;
    if (!utility.startsWith(marker)) continue;
    const raw = utility.slice(marker.length);
    const value = raw.endsWith("-safe") ? raw.slice(0, -"-safe".length) : raw;
    if (raw.endsWith("-safe") || value === "normal" || value === "baseline-last") {
      return {
        kind: "unsupported",
        utility,
        reason: "safe, normal, and baseline-last alignment need browser overflow semantics",
      };
    }
    if (isSelfProperty(property)) {
      return { kind: "alignment", property, value: selfAlignment(value, utility) };
    }
    return {
      kind: "alignment",
      property,
      value: alignment(normalizeDistribution(property, value), utility),
    };
  }
  const justify = utilityValue(utility, "justify");
  if (justify !== undefined) {
    if (justify === "normal" || justify === "stretch" || justify.endsWith("-safe")) {
      return {
        kind: "unsupported",
        utility,
        reason: "this justify value has no retained terminal equivalent",
      };
    }
    const normalized =
      justify === "between"
        ? "space-between"
        : justify === "around"
          ? "space-around"
          : justify === "evenly"
            ? "space-evenly"
            : justify;
    return { kind: "alignment", property: "justifyContent", value: alignment(normalized, utility) };
  }
  return null;
}

function alignment(value: string, utility: string): FlexAlignment {
  const match = ALIGNMENT_VALUES.find((candidate) => candidate === value);
  if (match === undefined) invalid("a supported terminal alignment", utility);
  return match;
}

function selfAlignment(value: string, utility: string): FlexSelfAlignment {
  const match = SELF_ALIGNMENT_VALUES.find((candidate) => candidate === value);
  if (match === undefined) invalid("a supported terminal self alignment", utility);
  return match;
}

function normalizeDistribution(property: AlignmentProperty, value: string): string {
  if (property !== "alignContent" && property !== "placeContent") return value;
  if (value === "between") return "space-between";
  if (value === "around") return "space-around";
  if (value === "evenly") return "space-evenly";
  return value;
}

function parseGap(utility: string): FlexGridUtility | null {
  for (const [prefix, property] of [
    ["gap-x", "columnGap"],
    ["gap-y", "rowGap"],
    ["column-gap", "columnGap"],
    ["row-gap", "rowGap"],
    ["gap", "gap"],
  ] as const) {
    const value = utilityValue(utility, prefix);
    if (value !== undefined) {
      return { kind: "gap", property, value: gapLength(value, prefix) };
    }
  }
  return null;
}

function parseTrack(utility: string): FlexGridUtility | null {
  const entries: readonly [string, TrackProperty][] = [
    ["grid-cols", "gridTemplateColumns"],
    ["grid-rows", "gridTemplateRows"],
    ["auto-cols", "gridAutoColumns"],
    ["auto-rows", "gridAutoRows"],
  ];
  for (const [prefix, property] of entries) {
    const value = utilityValue(utility, prefix);
    if (value === undefined) continue;
    return { kind: "track", property, value: track(value, prefix) };
  }
  return null;
}

function parseFlow(utility: string): FlexGridUtility | null {
  const value = utilityValue(utility, "grid-flow");
  if (value === undefined) return null;
  if (value !== "row" && value !== "row-dense" && value !== "col" && value !== "col-dense") {
    invalid("row, row-dense, col, or col-dense grid flow", utility);
  }
  return {
    kind: "flow",
    value: value === "col" ? "column" : value === "col-dense" ? "column-dense" : value,
  };
}

function parsePlacement(utility: string): FlexGridUtility | null {
  const entries: readonly [string, PlacementProperty][] = [
    ["col-start", "gridColumnStart"],
    ["col-end", "gridColumnEnd"],
    ["row-start", "gridRowStart"],
    ["row-end", "gridRowEnd"],
  ];
  for (const [prefix, property] of entries) {
    const value = utilityValue(utility, prefix);
    if (value !== undefined) {
      return { kind: "placement", property, value: placementLine(value, prefix) };
    }
  }
  for (const [prefix, end] of [
    ["col-span", "gridColumnEnd"],
    ["row-span", "gridRowEnd"],
  ] as const) {
    const value = utilityValue(utility, prefix);
    if (value === undefined) continue;
    if (value === "full") return { kind: "placement", property: end, value: "full" };
    const span = integer(value, `${prefix} span`, MAX_GRID_TRACKS);
    if (span < 1) invalid("a positive grid span", value);
    return { kind: "placement", property: end, value: { kind: "span", value: span } };
  }
  if (utility === "col-auto") {
    return { kind: "placement", property: "gridColumnStart", value: "auto" };
  }
  if (utility === "row-auto") {
    return { kind: "placement", property: "gridRowStart", value: "auto" };
  }
  return null;
}

function utilityValue(utility: string, prefix: string): string | undefined {
  const marker = `${prefix}-`;
  return utility.startsWith(marker) ? utility.slice(marker.length) : undefined;
}

function flexGridState(target: FlexGridUtilityTarget): MutableFlexGridStyle {
  if ("flexGrid" in target) return target.flexGrid;
  return target;
}

function isSelfProperty(property: string): boolean {
  return (
    property === "justifyItems" ||
    property === "justifySelf" ||
    property === "alignItems" ||
    property === "alignSelf" ||
    property === "placeItems" ||
    property === "placeSelf"
  );
}

function integer(value: string, label: string, maximum: number): number {
  if (!/^\d+$/u.test(value)) invalid(`a non-negative integer ${label}`, value);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) unsafe(label, parsed);
  if (parsed > maximum) limit(label, parsed);
  return parsed;
}

function orderValue(value: string): number {
  if (value === "first") return -9999;
  if (value === "last") return 9999;
  if (value === "none") return 0;
  if (value.startsWith("[")) return signedInteger(arbitraryValue(value), "order");
  return integer(value, "order", MAX_FLEX_ORDER);
}

function signedInteger(value: string, label: string): number {
  if (!/^-?\d+$/u.test(value)) invalid(`a bounded integer ${label}`, value);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) unsafe(label, parsed);
  if (Math.abs(parsed) > MAX_FLEX_ORDER) limit(label, parsed);
  return parsed;
}

function length(value: string, label: string): LengthValue {
  const raw = value.startsWith("[") ? arbitraryValue(value) : value;
  if (raw === "auto") return Object.freeze({ kind: "auto" });
  if (raw === "full") return Object.freeze({ kind: "percent", basisPoints: 10_000 });
  if (raw === "px") return Object.freeze({ kind: "cells", value: 1 });
  const fraction = /^(\d+)\/(\d+)$/u.exec(raw);
  if (fraction !== null) {
    const numerator = Number(fraction[1]);
    const denominator = Number(fraction[2]);
    if (denominator === 0 || numerator > denominator) invalid("a bounded basis fraction", value);
    return Object.freeze({
      kind: "percent",
      basisPoints: Math.round((numerator * 10_000) / denominator),
    });
  }
  if (/^\d+$/u.test(raw))
    return Object.freeze({ kind: "cells", value: integer(raw, label, 32_768) });
  const cells = /^(\d+)(?:c|px)$/u.exec(raw);
  if (cells !== null)
    return Object.freeze({ kind: "cells", value: integer(cells[1] ?? "", label, 32_768) });
  const percent = /^(\d+(?:\.\d+)?)%$/u.exec(raw);
  if (percent !== null) {
    const percentage = Number(percent[1]);
    if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100)
      invalid("a percentage basis from 0 through 100", raw);
    return Object.freeze({ kind: "percent", basisPoints: Math.round(percentage * 100) });
  }
  const fractionWeight = /^(\d+)fr$/u.exec(raw);
  if (fractionWeight !== null) {
    return Object.freeze({
      kind: "fraction",
      weight: integer(fractionWeight[1] ?? "", label, 1_000_000),
    });
  }
  unsupported(value, `the ${label} value is not a bounded terminal length`);
}

function gapLength(value: string, label: string): number {
  const raw = value.startsWith("[") ? arbitraryValue(value) : value;
  if (raw === "px") return 1;
  if (/^\d+$/.test(raw)) return integer(raw, label, 32_768);
  const cells = /^(\d+)(?:c|px)$/u.exec(raw);
  if (cells !== null) return integer(cells[1] ?? "", label, 32_768);
  unsupported(value, `${label} accepts only bounded terminal-cell lengths`);
}

function track(value: string, prefix: string): string {
  if (value === "none") return "none";
  if (value === "subgrid") unsupported(value, "subgrid requires browser track inheritance");
  if (/^\d+$/.test(value)) {
    const count = integer(value, `${prefix} track count`, MAX_GRID_TRACKS);
    return `repeat(${count},minmax(0,1fr))`;
  }
  if (prefix.startsWith("auto-")) {
    if (value === "auto") return "auto";
    if (value === "fr") return "1fr";
    if (value === "min") return "min-content";
    if (value === "max") return "max-content";
  }
  const raw = value.startsWith("[") ? arbitraryValue(value) : value;
  validateTrackText(raw);
  return raw;
}

function placementLine(value: string, prefix: string): GridPlacementLine {
  if (value === "auto") return "auto";
  if (value.startsWith("["))
    unsupported(value, `${prefix} named lines need a bounded grid-line grammar`);
  const parsed = integer(value, `${prefix} line`, MAX_GRID_TRACKS);
  if (parsed < 1) invalid("a positive grid line", value);
  return { kind: "line", value: parsed };
}

function arbitraryValue(value: string): string {
  if (!value.startsWith("[") || !value.endsWith("]"))
    invalid("a bracketed arbitrary utility value", value);
  const body = value.slice(1, -1);
  if (body.length === 0) invalid("a non-empty arbitrary utility value", value);
  let decoded = "";
  let escaped = false;
  for (const character of body) {
    if (escaped) {
      decoded += character;
      escaped = false;
    } else if (character === "\\") escaped = true;
    else decoded += character === "_" ? " " : character;
  }
  if (escaped) invalid("an arbitrary value without a dangling escape", value);
  return decoded;
}

function validateTrackText(value: string): void {
  if (new TextEncoder().encode(value).byteLength > MAX_GRID_TRACK_BYTES)
    limit("grid track value", value.length);
  if (!/^[A-Za-z0-9%.,()+*/ -]+$/u.test(value)) invalid("a bounded grid track list", value);
  let depth = 0;
  let terms = 0;
  for (const character of value) {
    if (character === "(") depth += 1;
    if (character === ")") depth -= 1;
    if (depth < 0 || depth > 8) invalid("a balanced grid track list", value);
    if (character === " ") terms += 1;
  }
  if (depth !== 0 || terms + 1 > MAX_GRID_TRACKS) invalid("a bounded grid track list", value);
  if (/\b(?:var|url|env)\s*\(/u.test(value))
    unsupported(value, "custom browser values are not deterministic terminal tracks");
}

function unsupported(utility: string, reason: string): never {
  throw new StyleInputError(
    "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
    `a terminal-supported flex/grid utility (${reason})`,
    utility,
    "replace the utility with a supported terminal mapping or handle the diagnostic explicitly",
  );
}
