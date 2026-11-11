import type { CssValue } from "../spec/index.ts";

import type { ParsedStyleUtility } from "./style-variants.ts";

/** Keep arbitrary utility source small enough for a deterministic style cache key. */
export const MAX_ARBITRARY_UTILITY_BYTES = 128;

/** Stable diagnostic used when an arbitrary property has no typed StyleIR route. */
export const ARBITRARY_UNSUPPORTED_PROPERTY_CODE = "SYTUI_STYLE_UNSUPPORTED_PROPERTY" as const;

/** CSS type hints understood by the arbitrary-value adapter. */
export const ARBITRARY_VALUE_HINTS = Object.freeze([
  "angle",
  "color",
  "length",
  "number",
  "percentage",
  "position",
  "size",
  "url",
] as const);

export type ArbitraryValueHint = (typeof ARBITRARY_VALUE_HINTS)[number];

/** Existing typed StyleIR properties that may be named by arbitrary syntax. */
export const ARBITRARY_STYLE_PROPERTIES = Object.freeze([
  "background-color",
  "border-color",
  "border-radius",
  "color",
  "direction",
  "justify-content",
  "align-items",
  "gap",
  "height",
  "min-height",
  "min-width",
  "opacity",
  "overflow",
  "overflow-x",
  "overflow-y",
  "padding",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "padding-inline",
  "padding-block",
  "pointer-events",
  "width",
] as const);

export type ArbitraryStyleProperty = (typeof ARBITRARY_STYLE_PROPERTIES)[number];

/** A bounded arbitrary utility value, retained as a parsed CSS value tree. */
export interface ParsedArbitraryUtility {
  readonly raw: string;
  readonly utility: ParsedStyleUtility;
  readonly property: string;
  readonly value: CssValue;
  readonly rawValue: string;
  readonly hint: ArbitraryValueHint | null;
  readonly negative: boolean;
  readonly important: boolean;
  readonly customProperty: boolean;
}

export interface ArbitraryUtilityDiagnostic {
  readonly code: typeof ARBITRARY_UNSUPPORTED_PROPERTY_CODE;
  readonly kind: "unsupported";
  readonly property: string;
  readonly utility: string;
  readonly reason: string;
  readonly remedy: string;
}

export type ArbitraryUtilityClassification =
  | Readonly<{ readonly kind: "supported"; readonly parsed: ParsedArbitraryUtility }>
  | Readonly<{
      readonly kind: "unsupported";
      readonly parsed: ParsedArbitraryUtility;
      readonly diagnostic: ArbitraryUtilityDiagnostic;
    }>
  | Readonly<{ readonly kind: "unknown" }>;

export interface PropertyMapping {
  readonly property: string;
  readonly customProperty: boolean;
}

export interface ParsedArbitraryBody {
  readonly mapping: PropertyMapping;
  readonly value: CssValue;
  readonly rawValue: string;
  readonly hint: ArbitraryValueHint | null;
  readonly negative: boolean;
  readonly important: boolean;
}

export const VALUE_PREFIXES: readonly [string, string][] = [
  ["overflow-x", "overflow-x"],
  ["overflow-y", "overflow-y"],
  ["pointer-events", "pointer-events"],
  ["translate-x", "transform"],
  ["translate-y", "transform"],
  ["margin-top", "margin-top"],
  ["mt", "margin-top"],
  ["margin-right", "margin-right"],
  ["margin-bottom", "margin-bottom"],
  ["margin-left", "margin-left"],
  ["margin-inline", "margin-inline"],
  ["margin-block", "margin-block"],
  ["padding-top", "padding-top"],
  ["padding-right", "padding-right"],
  ["padding-bottom", "padding-bottom"],
  ["padding-left", "padding-left"],
  ["padding-inline", "padding-inline"],
  ["padding-block", "padding-block"],
  ["min-w", "min-width"],
  ["min-h", "min-height"],
  ["max-w", "max-width"],
  ["max-h", "max-height"],
  ["inset", "inset"],
  ["top", "top"],
  ["right", "right"],
  ["bottom", "bottom"],
  ["left", "left"],
  ["border", "border-color"],
  ["rounded", "border-radius"],
  ["opacity", "opacity"],
  ["direction", "direction"],
  ["overflow", "overflow"],
  ["padding", "padding"],
  ["gap", "gap"],
  ["width", "width"],
  ["height", "height"],
  ["bg", "background-color"],
  ["fg", "color"],
  ["text", "color"],
  ["w", "width"],
  ["h", "height"],
  ["p", "padding"],
];

export function isSupportedProperty(value: string): value is ArbitraryStyleProperty {
  return (ARBITRARY_STYLE_PROPERTIES as readonly string[]).includes(value);
}

export function isArbitraryValueHint(value: string): value is ArbitraryValueHint {
  return (ARBITRARY_VALUE_HINTS as readonly string[]).includes(value);
}
