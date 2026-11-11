import type { LengthValue } from "../spec/index.ts";

import { isStyleGradientDirection } from "./style-gradient-direction.ts";
import { invalid, validateColorReference, validateLength } from "./style-validation.ts";

/** Maximum UTF-8 bytes accepted by the Rust tokenizer for one utility token. */
export const MAX_INLINE_STYLE_TOKEN_BYTES = 128;
/** Maximum UTF-8 bytes accepted by the Rust tokenizer for one class source. */
export const MAX_INLINE_STYLE_SOURCE_BYTES = 16_384;

/**
 * Generated from `spec/sytui/styleir-layout-catalog.json` (catalog 0.20,
 * registry 0.4). Keep this list in lockstep with the Rust catalog: context
 * predicates and explicitly unsupported properties are intentionally absent.
 */
const LENGTH_PROPERTIES = [
  "width",
  "height",
  "min-width",
  "max-width",
  "min-height",
  "max-height",
  "inline-size",
  "block-size",
  "min-inline-size",
  "max-inline-size",
  "min-block-size",
  "max-block-size",
  "flex-basis",
  "inset",
  "inset-inline",
  "inset-block",
  "top",
  "right",
  "bottom",
  "left",
  "margin",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "margin-inline",
  "margin-block",
  "padding",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "padding-inline",
  "padding-block",
  "gap",
  "row-gap",
  "column-gap",
  "border-width",
  "border-top-width",
  "border-right-width",
  "border-bottom-width",
  "border-left-width",
  "outline-width",
] as const;
const POSITION_LENGTH_PROPERTIES = [
  "inset",
  "inset-inline",
  "inset-block",
  "top",
  "right",
  "bottom",
  "left",
] as const;

const INTEGER_PROPERTIES = [
  "flex-grow",
  "flex-shrink",
  "order",
  "z-index",
  "letter-spacing",
  "tab-size",
  "cell-width",
  "cell-height",
  "cell-min-width",
  "cell-max-width",
  "cell-min-height",
  "cell-max-height",
  "border-radius",
  "border-top-left-radius",
  "border-top-right-radius",
  "border-bottom-right-radius",
  "border-bottom-left-radius",
  "scrollbar-width",
  "font-weight",
  "font-size",
] as const;

const BOOLEAN_PROPERTIES = [
  "selectable",
  "caret-visible",
  "caret-blink",
  "cursor-visible",
  "cursor-blink",
  "disabled",
  "focusable",
  "box-shadow-inset",
] as const;

const TEXT_PROPERTIES = [
  "grid-template-columns",
  "grid-template-rows",
  "grid-auto-columns",
  "grid-auto-rows",
  "container-name",
  "font-family",
  "background-gradient-direction",
  "background-gradient-shape",
] as const;

const COLOR_PROPERTIES = ["caret-color", "cursor-color", "outline-color"] as const;
const SEMANTIC_COLOR_PROPERTIES = [
  "color",
  "background-color",
  "border-color",
  "gradient-from-color",
  "gradient-via-color",
  "gradient-to-color",
] as const;
const FIXED_POINT_PROPERTIES = ["line-height", "opacity"] as const;

const ENUM_VALUES = {
  "box-sizing": ["border-box", "content-box"],
  direction: ["column", "row"],
  "flex-direction": ["column", "column-reverse", "row", "row-reverse"],
  "flex-wrap": ["nowrap", "wrap", "wrap-reverse"],
  "justify-content": ["center", "end", "space-around", "space-between", "space-evenly", "start"],
  "align-items": ["baseline", "center", "end", "start", "stretch"],
  "align-content": [
    "baseline",
    "center",
    "end",
    "space-around",
    "space-between",
    "space-evenly",
    "start",
    "stretch",
  ],
  "align-self": ["auto", "baseline", "center", "end", "start", "stretch"],
  "place-content": [
    "center",
    "end",
    "space-around",
    "space-between",
    "space-evenly",
    "start",
    "stretch",
  ],
  "place-items": ["center", "end", "start", "stretch"],
  "place-self": ["auto", "center", "end", "start", "stretch"],
  position: ["absolute", "relative", "static"],
  "grid-auto-flow": ["column", "column-dense", "row", "row-dense"],
  overflow: ["clip", "hidden", "scroll", "visible"],
  "overflow-x": ["clip", "hidden", "scroll", "visible"],
  "overflow-y": ["clip", "hidden", "scroll", "visible"],
  "font-style": ["italic", "normal"],
  "text-align": ["center", "end", "start"],
  "text-wrap": ["nowrap", "wrap"],
  "white-space": ["normal", "nowrap", "pre", "pre-wrap"],
  "text-overflow": ["clip", "ellipsis"],
  "text-transform": ["lowercase", "none", "uppercase"],
  "text-decoration": ["none", "underline"],
  "vertical-align": ["baseline", "bottom", "middle", "top"],
  "word-break": ["break-all", "normal"],
  "overflow-wrap": ["anywhere", "normal"],
  "glyph-profile": ["ascii", "unicode"],
  "unicode-width": ["ambiguous-wide", "narrow"],
  "border-style": ["double", "none", "rounded", "solid"],
  "caret-shape": ["bar", "block", "underline"],
  "cursor-shape": ["bar", "block", "underline"],
  "pointer-events": ["auto", "none"],
  "container-type": ["inline-size", "normal", "size"],
  "text-intensity": ["dim", "normal"],
  "text-inverse": ["inverse", "normal"],
} as const;

const PROPERTY_SET = new Set<string>([
  ...LENGTH_PROPERTIES,
  ...INTEGER_PROPERTIES,
  ...BOOLEAN_PROPERTIES,
  ...TEXT_PROPERTIES,
  ...COLOR_PROPERTIES,
  ...SEMANTIC_COLOR_PROPERTIES,
  ...FIXED_POINT_PROPERTIES,
  ...Object.keys(ENUM_VALUES),
]);
const LENGTH_SET = new Set<string>(LENGTH_PROPERTIES);
const POSITION_LENGTH_SET = new Set<string>(POSITION_LENGTH_PROPERTIES);
const INTEGER_SET = new Set<string>(INTEGER_PROPERTIES);
const BOOLEAN_SET = new Set<string>(BOOLEAN_PROPERTIES);
const TEXT_SET = new Set<string>(TEXT_PROPERTIES);
const COLOR_SET = new Set<string>(COLOR_PROPERTIES);
const SEMANTIC_COLOR_SET = new Set<string>(SEMANTIC_COLOR_PROPERTIES);
const FIXED_POINT_SET = new Set<string>(FIXED_POINT_PROPERTIES);

export type InlineStyleValueKind =
  | "boolean"
  | "color"
  | "fixed-point"
  | "length"
  | "integer"
  | "semantic-color"
  | "text"
  | "enum";

export interface InlineStylePropertyMetadata {
  readonly name: string;
  readonly valueKind: InlineStyleValueKind;
  /** Length: maxFixed, maxPercent, maxFlexWeight; others: schema bounds. */
  readonly bounds?: readonly number[];
  readonly maxBytes?: number;
  readonly enumValues?: readonly string[];
}

type PropertyOf<Values extends readonly string[]> = Values[number];

export type InlineStyleProperty =
  | PropertyOf<typeof LENGTH_PROPERTIES>
  | PropertyOf<typeof INTEGER_PROPERTIES>
  | PropertyOf<typeof BOOLEAN_PROPERTIES>
  | PropertyOf<typeof TEXT_PROPERTIES>
  | PropertyOf<typeof COLOR_PROPERTIES>
  | PropertyOf<typeof SEMANTIC_COLOR_PROPERTIES>
  | PropertyOf<typeof FIXED_POINT_PROPERTIES>
  | keyof typeof ENUM_VALUES;

/** Scalar registry projection for utility-source authoring. */
export const INLINE_STYLE_CATALOG: readonly InlineStylePropertyMetadata[] = Object.freeze([
  ...LENGTH_PROPERTIES.map(
    (name): InlineStylePropertyMetadata => ({
      name,
      valueKind: "length",
      bounds: lengthBounds(name),
    }),
  ),
  ...INTEGER_PROPERTIES.map(
    (name): InlineStylePropertyMetadata => ({
      name,
      valueKind: "integer",
      bounds: integerBounds(name),
    }),
  ),
  ...BOOLEAN_PROPERTIES.map(
    (name): InlineStylePropertyMetadata => ({ name, valueKind: "boolean" }),
  ),
  ...TEXT_PROPERTIES.map(
    (name): InlineStylePropertyMetadata => ({
      name,
      valueKind: "text",
      maxBytes: textMaxBytes(name),
    }),
  ),
  ...COLOR_PROPERTIES.map((name): InlineStylePropertyMetadata => ({ name, valueKind: "color" })),
  ...SEMANTIC_COLOR_PROPERTIES.map(
    (name): InlineStylePropertyMetadata => ({ name, valueKind: "semantic-color" }),
  ),
  ...FIXED_POINT_PROPERTIES.map(
    (name): InlineStylePropertyMetadata => ({
      name,
      valueKind: "fixed-point",
      bounds: name === "opacity" ? [3, 0, 1_000] : [2, 1, 100_000],
    }),
  ),
  ...Object.keys(ENUM_VALUES).map((name): InlineStylePropertyMetadata => {
    if (!isEnumProperty(name)) invalid("a supported canonical inline style property", name);
    return { name, valueKind: "enum", enumValues: ENUM_VALUES[name] };
  }),
]);

type EnumProperty = keyof typeof ENUM_VALUES;
type InlineStyleLengthProperty = PropertyOf<typeof LENGTH_PROPERTIES>;
type InlineStyleIntegerProperty = PropertyOf<typeof INTEGER_PROPERTIES>;
type InlineStyleBooleanProperty = PropertyOf<typeof BOOLEAN_PROPERTIES>;
type InlineStyleTextProperty = PropertyOf<typeof TEXT_PROPERTIES>;
type InlineStyleColorProperty = PropertyOf<typeof COLOR_PROPERTIES>;
type InlineStyleSemanticColorProperty = PropertyOf<typeof SEMANTIC_COLOR_PROPERTIES>;
type InlineStyleFixedPointProperty = PropertyOf<typeof FIXED_POINT_PROPERTIES>;

/** The typed value accepted for one scalar utility-source property. */
export type InlineStyleValue<Property extends InlineStyleProperty> = Property extends EnumProperty
  ? (typeof ENUM_VALUES)[Property][number]
  : Property extends InlineStyleLengthProperty
    ? LengthValue
    : Property extends InlineStyleIntegerProperty
      ? number
      : Property extends InlineStyleBooleanProperty
        ? boolean
        : Property extends InlineStyleTextProperty
          ? string
          : Property extends InlineStyleColorProperty | InlineStyleSemanticColorProperty
            ? string
            : Property extends InlineStyleFixedPointProperty
              ? number
              : never;

/** A flat scalar inline declaration; rich paint uses its typed value API. */
export type InlineStyle = {
  readonly [Property in InlineStyleProperty]?: InlineStyleValue<Property>;
};

/** A value that can be passed as a Rust class source without accepting raw text. */
declare const INLINE_STYLE_SOURCE: unique symbol;
export type InlineStyleSource = string & { readonly [INLINE_STYLE_SOURCE]: true };

export interface InlineStyleBuilder {
  set<Property extends InlineStyleProperty>(
    property: Property,
    value: InlineStyleValue<Property>,
  ): InlineStyleBuilder;
  build(): InlineStyleSource;
}

/** Build a deterministic Rust utility source from computed typed declarations. */
export function createInlineStyleBuilder(initial: InlineStyle = {}): InlineStyleBuilder {
  const values: [string, unknown][] = [];
  if (initial === null || typeof initial !== "object" || Array.isArray(initial)) {
    invalid("an inline style object", typeof initial);
  }
  for (const [property, value] of Object.entries(initial)) setValue(values, property, value);

  const builder: InlineStyleBuilder = {
    set<Property extends InlineStyleProperty>(
      property: Property,
      value: InlineStyleValue<Property>,
    ): InlineStyleBuilder {
      setValue(values, property, value);
      return builder;
    },
    build(): InlineStyleSource {
      const declarations = values
        .toSorted(([left], [right]) => comparePropertyNames(left, right))
        .map(([property, value]) => {
          const declaration = `[${property}:${serializeValue(property, value)}]`;
          if (utf8Bytes(declaration) > MAX_INLINE_STYLE_TOKEN_BYTES) {
            invalid(
              `an inline style declaration of at most ${MAX_INLINE_STYLE_TOKEN_BYTES} UTF-8 bytes`,
              `${property}=${utf8Bytes(declaration)}`,
            );
          }
          return declaration;
        });
      const source = declarations.join(" ");
      if (utf8Bytes(source) > MAX_INLINE_STYLE_SOURCE_BYTES) {
        invalid(
          `an inline style source of at most ${MAX_INLINE_STYLE_SOURCE_BYTES} UTF-8 bytes`,
          String(utf8Bytes(source)),
        );
      }
      return inlineStyleSource(source);
    },
  };
  return Object.freeze(builder);
}

/** Build one inline source without exposing a raw CSS/string escape hatch. */
export function defineInlineStyle(style: InlineStyle = {}): InlineStyleSource {
  return createInlineStyleBuilder(style).build();
}

function setValue(values: [string, unknown][], property: string, value: unknown): void {
  if (!PROPERTY_SET.has(property)) invalid("a supported canonical inline style property", property);
  validateValue(property, value);
  values.push([property, value]);
}

function validateValue(property: string, value: unknown): void {
  if (LENGTH_SET.has(property)) {
    validateLengthValue(property, value);
    return;
  }
  if (INTEGER_SET.has(property)) {
    validateIntegerValue(property, value);
    return;
  }
  if (BOOLEAN_SET.has(property)) {
    validateBooleanValue(property, value);
    return;
  }
  if (TEXT_SET.has(property)) {
    validateTextValue(property, value);
    return;
  }
  if (COLOR_SET.has(property) || SEMANTIC_COLOR_SET.has(property)) {
    validateColorValue(property, value);
    return;
  }
  if (FIXED_POINT_SET.has(property)) {
    validateFixedPointValue(property, value);
    return;
  }
  if (isEnumProperty(property)) {
    validateEnumValue(property, value);
    return;
  }
  invalid("a supported canonical inline style property", property);
}

function validateLengthValue(property: string, value: unknown): LengthValue {
  const length = lengthValueSnapshot(value);
  if (length === null) invalid("a canonical style length value", property);
  if (POSITION_LENGTH_SET.has(property) && length.kind === "fraction") {
    invalid("a fixed or percentage style length value", property);
  }
  validateLength(length, `inline ${property}`);
  return length;
}

function validateIntegerValue(property: string, value: unknown): void {
  const bounds = integerBounds(property);
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < bounds[0] ||
    value > bounds[1]
  ) {
    invalid(`an integer from ${bounds[0]} through ${bounds[1]}`, `${property}=${String(value)}`);
  }
}

function validateBooleanValue(property: string, value: unknown): void {
  if (typeof value !== "boolean") invalid("a boolean inline style value", property);
}

function textMaxBytes(property: string): number {
  if (property === "container-name") return 64;
  if (property === "background-gradient-direction") return 32;
  if (property === "background-gradient-shape") return 16;
  return property === "font-family" ? 128 : 4_096;
}

function validateTextValue(property: string, value: unknown): void {
  const maxBytes = textMaxBytes(property);
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    new TextEncoder().encode(value).length > maxBytes
  ) {
    invalid(`text of at most ${maxBytes} UTF-8 bytes`, property);
  }
  if (property === "background-gradient-direction" && !isStyleGradientDirection(value)) {
    invalid("a gradient direction keyword or angle", property);
  }
  if (property === "background-gradient-shape" && value !== "linear" && value !== "radial") {
    invalid("a gradient shape of linear or radial", property);
  }
  for (const character of value) {
    if (character.charCodeAt(0) <= 0x1f || character.charCodeAt(0) === 0x7f) {
      invalid("text without terminal control characters", property);
    }
  }
}

function validateColorValue(property: string, value: unknown): void {
  if (typeof value !== "string") invalid("a string terminal color or theme token", property);
  validateColorReference(value, `inline ${property}`);
}

function validateFixedPointValue(property: string, value: unknown): void {
  const bounds = fixedPointBounds(property);
  const raw = typeof value === "number" ? value * 10 ** bounds.scale : Number.NaN;
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    !Number.isSafeInteger(raw) ||
    raw < bounds.minRaw ||
    raw > bounds.maxRaw
  ) {
    invalid(
      `a fixed-point value from ${bounds.minRaw / 10 ** bounds.scale} through ${bounds.maxRaw / 10 ** bounds.scale}`,
      `${property}=${String(value)}`,
    );
  }
}

function validateEnumValue(property: EnumProperty, value: unknown): void {
  const values = ENUM_VALUES[property];
  if (typeof value !== "string" || !(values as readonly string[]).includes(value)) {
    invalid(`one of ${values.join(", ")}`, `${property}=${String(value)}`);
  }
}

function integerBounds(property: string): readonly [number, number] {
  if (property === "flex-grow" || property === "flex-shrink") return [0, 1_000_000];
  if (property === "order" || property === "z-index") return [-1_000_000, 1_000_000];
  if (property === "letter-spacing") return [-32_768, 32_768];
  if (property === "tab-size") return [4, 4];
  if (property === "font-weight") return [100, 900];
  if (property === "font-size") return [1, 9];
  return [0, 32_768];
}

function lengthBounds(property: string): readonly [number, number, number] {
  return POSITION_LENGTH_SET.has(property) ? [32_768, 100_000, 0] : [32_768, 100_000, 1_000_000];
}

function fixedPointBounds(property: string): {
  readonly scale: number;
  readonly minRaw: number;
  readonly maxRaw: number;
} {
  return property === "opacity"
    ? { scale: 3, minRaw: 0, maxRaw: 1_000 }
    : { scale: 2, minRaw: 1, maxRaw: 100_000 };
}

function serializeValue(property: string, value: unknown): string {
  if (LENGTH_SET.has(property)) {
    return serializeLength(validateLengthValue(property, value));
  }
  if (FIXED_POINT_SET.has(property)) {
    if (typeof value !== "number") invalid("a fixed-point number", property);
    return Number.isInteger(value) ? `${value}.0` : String(value);
  }
  if (typeof value === "string") return escapeArbitraryValue(value);
  return String(value);
}

function serializeLength(value: LengthValue): string {
  switch (value.kind) {
    case "auto":
      return "auto";
    case "cells":
      return `${value.value}c`;
    case "percent":
      return `${formatBasisPoints(value.basisPoints)}%`;
    case "fraction":
      return `${value.weight}fr`;
  }
}

function formatBasisPoints(value: number): string {
  const whole = Math.floor(value / 100);
  const remainder = value % 100;
  return remainder === 0
    ? String(whole)
    : `${whole}.${String(remainder).padStart(2, "0").replace(/0+$/u, "")}`;
}

function escapeArbitraryValue(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("[", "\\[")
    .replaceAll("]", "\\]")
    .replaceAll("(", "\\(")
    .replaceAll(")", "\\)")
    .replaceAll(" ", "\\ ");
}

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function lengthValueSnapshot(value: unknown): LengthValue | null {
  if (value === null || typeof value !== "object") return null;
  const kind = ownValue(value, "kind");
  if (kind === "auto") return { kind: "auto" };
  if (kind === "cells") {
    const number = ownValue(value, "value");
    return typeof number === "number" ? { kind, value: number } : null;
  }
  if (kind === "fraction") {
    const weight = ownValue(value, "weight");
    return typeof weight === "number" ? { kind, weight } : null;
  }
  if (kind === "percent") {
    const basisPoints = ownValue(value, "basisPoints");
    return typeof basisPoints === "number" ? { kind, basisPoints } : null;
  }
  return null;
}

function ownValue(value: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

function comparePropertyNames(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function inlineStyleSource(value: string): InlineStyleSource;
function inlineStyleSource(value: string): unknown {
  return value;
}

function isEnumProperty(value: string): value is EnumProperty {
  return Object.hasOwn(ENUM_VALUES, value);
}
