import type { CssValue } from "../spec/index.ts";

import {
  MAX_STYLE_SELECTOR_TOKENS,
  parseStyleSelector,
  specificityForSelector,
  type StyleSelectorAst,
} from "./style-selector.ts";
import { isValidatedCssValue } from "./style-cascade-values.ts";

const freeze = Object.freeze;
const backgroundDeclarationSources = new WeakMap<ResolvedStyleDeclaration, unknown>();

/** Keep a winning background's source before CSS-wide keywords materialize. */
export function styleCascadeBackgroundSource(declaration: ResolvedStyleDeclaration): unknown {
  return backgroundDeclarationSources.get(declaration);
}

/** Hard bound for one admitted cascade input. */
export const MAX_STYLE_CASCADE_DECLARATIONS = 512;
/** Hard bound for matched stylesheet rules, including empty rules. */
export const MAX_STYLE_CASCADE_RULES = 256;
/** Hard bound for one selector used for specificity. */
export const MAX_STYLE_CASCADE_SELECTOR_BYTES = 4_096;

const CSS_GEOMETRY_PROPERTIES = new Set([
  "border-radius",
  "gap",
  "height",
  "min-height",
  "min-width",
  "padding",
  "padding-block",
  "padding-block-end",
  "padding-block-start",
  "padding-bottom",
  "padding-inline",
  "padding-inline-end",
  "padding-inline-start",
  "padding-left",
  "padding-right",
  "padding-top",
  "width",
]);
// Keep these admission bounds aligned with the Rust StyleIR geometry schema.

export const STYLE_CASCADE_ORIGINS = ["ua", "theme", "component", "utility", "inline"] as const;
export type StyleCascadeOrigin = (typeof STYLE_CASCADE_ORIGINS)[number];
/** Layers are named origins in the terminal style model. */
export type StyleCascadeLayer = StyleCascadeOrigin;

/** CSS specificity, ordered from IDs to type selectors. */
export interface StyleSpecificity {
  readonly id: number;
  readonly classLike: number;
  readonly type: number;
}

export const ZERO_STYLE_SPECIFICITY: StyleSpecificity = freeze({ id: 0, classLike: 0, type: 0 });

/** Initial/inheritance metadata needed to resolve CSS-wide keywords. */
export interface StyleCascadePropertyMetadata {
  readonly initial?: unknown;
  readonly initialValue?: unknown;
  readonly inherited?: boolean;
  readonly inheritance?: "inherited" | "not-inherited";
}

/** A declaration admitted by the bounded CSS AST or a typed style source. */
export interface StyleCascadeDeclaration {
  readonly property: string;
  readonly value: unknown;
  readonly important?: boolean;
  readonly origin?: StyleCascadeOrigin;
  readonly layer?: StyleCascadeLayer;
  readonly selector?: string;
  readonly specificity?: StyleSpecificity | readonly [number, number, number];
  readonly order?: number;
  readonly sourceOrder?: number;
  readonly matchedArm?: number;
}

/** Declarations accepted at the parsed-CSS and authoring boundary. */
interface StyleCascadeDeclarationInput extends StyleCascadeDeclaration {
  readonly parsed?: unknown;
}

/** A matched rule. Matching is intentionally owned by the caller. */
export interface StyleCascadeRule {
  readonly selector?: string;
  readonly declarations: readonly StyleCascadeDeclaration[];
  readonly origin?: StyleCascadeOrigin;
  readonly layer?: StyleCascadeLayer;
  readonly order?: number;
  readonly sourceOrder?: number;
  readonly matchedArm?: number;
}

export interface ResolvedStyleDeclaration extends StyleCascadeDeclaration {
  readonly value: unknown;
  readonly important: boolean;
  readonly origin: StyleCascadeOrigin;
  readonly layer: StyleCascadeLayer;
  readonly specificity: StyleSpecificity;
  readonly order: number;
}

export interface StyleCascadeResult {
  readonly declarations: readonly ResolvedStyleDeclaration[];
  readonly values: ReadonlyMap<string, unknown>;
  readonly get: (property: string) => ResolvedStyleDeclaration | undefined;
}

export type StyleCascadeParent = ReadonlyMap<string, unknown> | Readonly<Record<string, unknown>>;

export interface StyleCascadeOptions {
  readonly origin?: StyleCascadeOrigin;
  readonly layer?: StyleCascadeLayer;
  readonly parent?: StyleCascadeParent;
  readonly properties?:
    | ReadonlyMap<string, StyleCascadePropertyMetadata>
    | Readonly<Record<string, StyleCascadePropertyMetadata>>;
}

type CascadeRank = Readonly<Record<StyleCascadeOrigin, number>>;

const NORMAL_ORIGIN_RANK: CascadeRank = freeze({
  ua: 0,
  theme: 1,
  component: 2,
  utility: 3,
  inline: 5,
});
const IMPORTANT_ORIGIN_RANK: CascadeRank = freeze({
  ua: 4,
  theme: 3,
  component: 2,
  utility: 1,
  inline: 5,
});
const NORMAL_LAYER_RANK: CascadeRank = freeze({
  ua: 0,
  theme: 1,
  component: 2,
  utility: 3,
  inline: 4,
});
const IMPORTANT_LAYER_RANK: CascadeRank = freeze({
  ua: 3,
  theme: 2,
  component: 1,
  utility: 0,
  inline: 4,
});

/** Explicit normal/important origin and layer precedence matrices. */
export const STYLE_CASCADE_PRECEDENCE = freeze({
  normal: freeze({ origin: NORMAL_ORIGIN_RANK, layer: NORMAL_LAYER_RANK }),
  important: freeze({ origin: IMPORTANT_ORIGIN_RANK, layer: IMPORTANT_LAYER_RANK }),
});

/** Existing style properties with explicit terminal inheritance semantics. */
export const DEFAULT_STYLE_CASCADE_PROPERTIES: Readonly<
  Record<string, StyleCascadePropertyMetadata>
> = freeze({
  color: freeze({ initial: "default", inherited: true }),
  foreground: freeze({ initial: "default", inherited: true }),
  background: freeze({ initial: "default", inherited: false }),
  "background-color": freeze({ initial: "default", inherited: false }),
  border: freeze({ initial: null, inherited: false }),
  "border-color": freeze({ initial: "default", inherited: false }),
  "border-width": freeze({ initial: 0, inherited: false }),
  "border-top-width": freeze({ initial: 0, inherited: false }),
  "border-right-width": freeze({ initial: 0, inherited: false }),
  "border-bottom-width": freeze({ initial: 0, inherited: false }),
  "border-left-width": freeze({ initial: 0, inherited: false }),
  emphasis: freeze({ initial: freeze([]), inherited: true }),
  direction: freeze({ initial: "column", inherited: false }),
  width: freeze({ initial: freeze({ kind: "auto" }), inherited: false }),
  height: freeze({ initial: freeze({ kind: "auto" }), inherited: false }),
  gap: freeze({ initial: 0, inherited: false }),
  padding: freeze({ initial: 0, inherited: false }),
  "justify-content": freeze({ initial: "start", inherited: false }),
  "align-items": freeze({ initial: "stretch", inherited: false }),
  "text-align": freeze({ initial: "start", inherited: true }),
  "padding-top": freeze({ initial: 0, inherited: false }),
  "padding-right": freeze({ initial: 0, inherited: false }),
  "padding-bottom": freeze({ initial: 0, inherited: false }),
  "padding-left": freeze({ initial: 0, inherited: false }),
  "padding-inline": freeze({ initial: 0, inherited: false }),
  "padding-block": freeze({ initial: 0, inherited: false }),
  "padding-inline-start": freeze({ initial: 0, inherited: false }),
  "padding-inline-end": freeze({ initial: 0, inherited: false }),
  "padding-block-start": freeze({ initial: 0, inherited: false }),
  "padding-block-end": freeze({ initial: 0, inherited: false }),
  overflow: freeze({ initial: "visible", inherited: false }),
  "overflow-x": freeze({ initial: "visible", inherited: false }),
  "overflow-y": freeze({ initial: "visible", inherited: false }),
  "scrollbar-width": freeze({ initial: 0, inherited: false }),
  "min-width": freeze({ initial: null, inherited: false }),
  "min-height": freeze({ initial: null, inherited: false }),
  "flex-grow": freeze({ initial: null, inherited: false }),
  "flex-shrink": freeze({ initial: null, inherited: false }),
  "flex-basis": freeze({ initial: null, inherited: false }),
  "font-weight": freeze({ initial: 400, inherited: true }),
  "font-family": freeze({ initial: "sans", inherited: true }),
  "font-size": freeze({ initial: 1, inherited: true }),
  "font-style": freeze({ initial: "normal", inherited: true }),
  "line-height": freeze({ initial: "normal", inherited: true }),
  "border-radius": freeze({ initial: 0, inherited: false }),
  opacity: freeze({ initial: 1, inherited: false }),
  radius: freeze({ initial: 0, inherited: false }),
  truncate: freeze({ initial: false, inherited: false }),
  disabled: freeze({ initial: false, inherited: false }),
  focusable: freeze({ initial: false, inherited: false }),
  "pointer-events": freeze({ initial: "auto", inherited: false }),
  "glyph-profile": freeze({ initial: "unicode", inherited: true }),
});

/** Return a CSS selector's bounded specificity without matching it. */
export function selectorSpecificity(
  selector: string | StyleSelectorAst,
  options: Readonly<{ readonly matchedArm?: number; readonly matchedSelector?: string }> = {},
): StyleSpecificity {
  return specificityForSelector(selector, options.matchedArm, options.matchedSelector);
}

export { MAX_STYLE_SELECTOR_TOKENS, parseStyleSelector };
export type { StyleSelectorArm, StyleSelectorAst } from "./style-selector.ts";

/** Alias retained for callers that use the CSS terminology. */
export const calculateSpecificity = selectorSpecificity;

export function compareSpecificity(left: StyleSpecificity, right: StyleSpecificity): number {
  return left.id - right.id || left.classLike - right.classLike || left.type - right.type;
}

/** Resolve already-matched declarations by origin, layer, specificity, and order. */
export function cascadeStyleDeclarations(
  declarations: readonly StyleCascadeDeclaration[],
  options: StyleCascadeOptions = {},
): StyleCascadeResult {
  if (declarations.length > MAX_STYLE_CASCADE_DECLARATIONS) {
    throw new RangeError("CSS declaration count exceeds its limit");
  }
  const expanded = expandBorderWidthDeclarations(declarations);
  if (expanded.length > MAX_STYLE_CASCADE_DECLARATIONS) {
    throw new RangeError("CSS declaration count exceeds its limit");
  }
  const candidates = expanded.map((declaration, index) =>
    normalizeDeclaration(declaration, index, options),
  );
  return resolveCandidates(candidates, options);
}

function expandBorderWidthDeclarations(
  declarations: readonly StyleCascadeDeclaration[],
): readonly StyleCascadeDeclaration[] {
  const expanded: StyleCascadeDeclaration[] = [];
  for (const [index, declaration] of declarations.entries()) {
    const base =
      declaration.order === undefined && declaration.sourceOrder === undefined
        ? { ...declaration, order: index }
        : declaration;
    if (canonicalPropertyKey(declaration.property) !== "border-width") {
      expanded.push(base);
      continue;
    }
    for (const property of [
      "border-top-width",
      "border-right-width",
      "border-bottom-width",
      "border-left-width",
    ]) {
      expanded.push({ ...base, property });
    }
  }
  return expanded;
}

/** Flatten matched rules before resolving their declarations. */
export function cascadeStyleRules(
  rules: readonly StyleCascadeRule[],
  options: StyleCascadeOptions = {},
): StyleCascadeResult {
  if (rules.length > MAX_STYLE_CASCADE_RULES) {
    throw new RangeError("CSS rule count exceeds its limit");
  }
  const declarations: StyleCascadeDeclaration[] = [];
  let order = 0;
  for (const rule of rules) {
    if (rule === null || typeof rule !== "object") {
      throw new TypeError("CSS rule declarations must be an array");
    }
    const ruleDeclarations = rule.declarations;
    const ruleOrder = rule.order ?? rule.sourceOrder ?? order;
    for (const [declarationIndex, declaration] of ruleDeclarations.entries()) {
      if (declarations.length >= MAX_STYLE_CASCADE_DECLARATIONS) {
        throw new RangeError("CSS declaration count exceeds its limit");
      }
      declarations.push({
        ...declaration,
        selector: declarationSelector(declaration) ?? rule.selector,
        origin: declarationOrigin(declaration) ?? rule.origin,
        layer: declarationLayer(declaration) ?? rule.layer,
        matchedArm: declarationMatchedArm(declaration) ?? rule.matchedArm,
        order:
          declarationOrder(declaration) ??
          declarationSourceOrder(declaration) ??
          ruleOrder + declarationIndex,
      });
      order += 1;
    }
  }
  return cascadeStyleDeclarations(declarations, options);
}

/** Resolve declarations and expose a stable property-to-value map. */
export const resolveStyleCascade = cascadeStyleDeclarations;

function resolveCandidates(
  candidates: readonly ResolvedStyleDeclaration[],
  options: StyleCascadeOptions,
): StyleCascadeResult {
  const byProperty = new Map<string, ResolvedStyleDeclaration[]>();
  for (const candidate of candidates) {
    const values = byProperty.get(candidate.property);
    if (values === undefined) byProperty.set(candidate.property, [candidate]);
    else values.push(candidate);
  }
  const declarations: ResolvedStyleDeclaration[] = [];
  const values = new Map<string, unknown>();
  for (const property of [...byProperty.keys()].toSorted(compareText)) {
    const propertyCandidates = byProperty.get(property);
    if (propertyCandidates === undefined) continue;
    const winner = resolveProperty(propertyCandidates, property, options);
    declarations.push(winner);
    values.set(property, winner.value);
  }
  const frozenDeclarations = freeze(
    declarations.toSorted((left, right) => compareText(left.property, right.property)),
  );
  const frozenValues = immutableMap([...values.entries()]);
  return freeze({
    declarations: frozenDeclarations,
    values: frozenValues,
    get: (property: string) =>
      declarations.find((declaration) => declaration.property === canonicalPropertyKey(property)),
  });
}

function resolveProperty(
  candidates: readonly ResolvedStyleDeclaration[],
  property: string,
  options: StyleCascadeOptions,
): ResolvedStyleDeclaration {
  const sorted = candidates.toSorted(compareDeclarations).toReversed();
  const winner = sorted[0];
  if (winner === undefined) throw new Error("CSS cascade property had no candidates");
  if (cssWideKeyword(winner.value) === "revert") {
    const reverted = candidates.filter((candidate) => candidate.origin !== winner.origin);
    if (reverted.length > 0) return resolveProperty(reverted, property, options);
  }
  const value = resolveCssWideValue(winner, property, options);
  const declaration = freeze({ ...winner, value: immutableValue(value) });
  if (property === "background-color") backgroundDeclarationSources.set(declaration, winner.value);
  return declaration;
}

function compareDeclarations(
  left: ResolvedStyleDeclaration,
  right: ResolvedStyleDeclaration,
): number {
  const important = Number(left.important) - Number(right.important);
  if (important !== 0) return important;
  const leftPrecedence = left.important
    ? STYLE_CASCADE_PRECEDENCE.important
    : STYLE_CASCADE_PRECEDENCE.normal;
  const rightPrecedence = right.important
    ? STYLE_CASCADE_PRECEDENCE.important
    : STYLE_CASCADE_PRECEDENCE.normal;
  const origin = leftPrecedence.origin[left.origin] - rightPrecedence.origin[right.origin];
  if (origin !== 0) return origin;
  const layer = leftPrecedence.layer[left.layer] - rightPrecedence.layer[right.layer];
  if (layer !== 0) return layer;
  const specificity = compareSpecificity(left.specificity, right.specificity);
  return specificity || left.order - right.order;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function resolveCssWideValue(
  winner: ResolvedStyleDeclaration,
  property: string,
  options: StyleCascadeOptions,
): unknown {
  return resolveStyleCascadeValue(property, winner.value, options);
}

export function resolveStyleCascadeValue(
  property: string,
  value: unknown,
  options: StyleCascadeOptions = {},
): unknown {
  const keyword = cssWideKeyword(value);
  if (keyword === "initial") {
    return initialValue(property, options);
  } else if (keyword === "inherit") {
    return inheritedValue(property, options);
  } else if (keyword === "unset") {
    return metadataFor(property, options).inherited
      ? inheritedValue(property, options)
      : initialValue(property, options);
  } else if (keyword === undefined) {
    return value;
  }
  return metadataFor(property, options).inherited
    ? inheritedValue(property, options)
    : initialValue(property, options);
}

function inheritedValue(property: string, options: StyleCascadeOptions): unknown {
  const parent = options.parent;
  const value = readValue(parent, canonicalPropertyKey(property));
  return value === undefined ? initialValue(property, options) : value;
}

function initialValue(property: string, options: StyleCascadeOptions): unknown {
  return metadataFor(property, options).initial;
}

function immutableValue(value: unknown, seen = new Set<object>()): unknown {
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) throw new TypeError("CSS cascade values must be acyclic");
  seen.add(value);
  if (Array.isArray(value)) {
    const copy = value.map((entry) => immutableValue(entry, seen));
    seen.delete(value);
    return Object.freeze(copy);
  }
  if (value instanceof Map || value instanceof Set) {
    seen.delete(value);
    throw new TypeError("CSS cascade values cannot contain mutable collections");
  }
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    copy[key] = immutableValue(Object.getOwnPropertyDescriptor(value, key)?.value, seen);
  }
  seen.delete(value);
  return Object.freeze(copy);
}

function immutableMap(
  entries: readonly (readonly [string, unknown])[],
): ReadonlyMap<string, unknown> {
  const backing = new Map(entries);
  const result: ReadonlyMap<string, unknown> = {
    get: (key) => backing.get(key),
    has: (key) => backing.has(key),
    forEach: (callback, thisArg) => backing.forEach(callback, thisArg),
    keys: () => backing.keys(),
    values: () => backing.values(),
    entries: () => backing.entries(),
    [Symbol.iterator]: () => backing[Symbol.iterator](),
    get size() {
      return backing.size;
    },
  };
  return Object.freeze(result);
}

function metadataFor(property: string, options: StyleCascadeOptions): StyleCascadePropertyMetadata {
  const key = canonicalPropertyKey(property);
  if (key.startsWith("--")) return { initial: undefined, inherited: true };
  const metadata = readPropertyMetadata(options.properties, key);
  const source = metadata ?? DEFAULT_STYLE_CASCADE_PROPERTIES[key];
  if (source === undefined) return { initial: undefined, inherited: false };
  return {
    initial: source.initial !== undefined ? source.initial : source.initialValue,
    inherited: source.inherited ?? source.inheritance === "inherited",
  };
}

function normalizeDeclaration(
  declaration: StyleCascadeDeclarationInput,
  index: number,
  options: StyleCascadeOptions,
): ResolvedStyleDeclaration {
  if (declaration === null || typeof declaration !== "object") {
    throw new TypeError("CSS declaration must be an object");
  }
  const property = canonicalPropertyKey(declaration.property);
  if (property.length === 0) throw new TypeError("CSS declaration property must not be empty");
  if ("parsed" in declaration) {
    const parsed = declaration.parsed;
    if (!isValidatedCssValue(parsed)) {
      if (CSS_GEOMETRY_PROPERTIES.has(property) && isCssGeometryCandidate(parsed)) {
        validateCssGeometryValue(property, parsed);
      }
      throw new TypeError("CSS parsed value is invalid");
    }
    validateCssGeometryValue(property, parsed);
  }
  const raw = declarationValue(declaration);
  const important = declaration.important === true || hasImportantSuffix(raw);
  const value = immutableValue(important && typeof raw === "string" ? stripImportant(raw) : raw);
  const origin = declarationOrigin(declaration) ?? options.origin ?? "utility";
  const layer = declarationLayer(declaration) ?? options.layer ?? origin;
  const selector = declarationSelector(declaration);
  const matchedArm = declarationMatchedArm(declaration);
  const specificity =
    selector === undefined
      ? normalizeSpecificity(declarationSpecificity(declaration))
      : selectorSpecificity(selector, { matchedArm });
  const order = declarationOrder(declaration) ?? declarationSourceOrder(declaration) ?? index;
  if (!Number.isSafeInteger(order) || order < 0 || order >= MAX_STYLE_CASCADE_DECLARATIONS) {
    throw new RangeError("CSS declaration order exceeds its limit");
  }
  if (!isCascadeOrigin(origin) || !isCascadeOrigin(layer)) {
    throw new TypeError("CSS declaration origin is unsupported");
  }
  return freeze({
    ...declaration,
    property,
    value,
    important,
    origin,
    layer,
    specificity,
    order,
    ...(matchedArm === undefined ? {} : { matchedArm }),
  });
}

function validateCssGeometryValue(property: string, value: CssValue): void {
  if (!CSS_GEOMETRY_PROPERTIES.has(property)) return;
  if (
    (value.kind === "number" ||
      value.kind === "percentage" ||
      value.kind === "length" ||
      value.kind === "dimension" ||
      value.kind === "angle") &&
    !Number.isFinite(value.value)
  ) {
    throw new TypeError(`CSS ${property} geometry value must be finite: ${value.raw}`);
  }
  if (value.kind === "percentage") {
    const basisPoints = value.value * 100;
    if (!Number.isSafeInteger(basisPoints) || basisPoints < 0 || basisPoints > 100_000) {
      throw new RangeError(`CSS ${property} percentage exceeds its geometry bound: ${value.raw}`);
    }
  } else if (value.kind === "length" || value.kind === "dimension") {
    if (value.unit === "c") {
      if (!Number.isSafeInteger(value.value) || value.value < 0 || value.value > 32_768) {
        throw new RangeError(
          `CSS ${property} cell length exceeds its geometry bound: ${value.raw}`,
        );
      }
    } else if (
      value.unit === "fr" &&
      (!Number.isSafeInteger(value.value) || value.value < 1 || value.value > 1_000_000)
    ) {
      throw new RangeError(`CSS ${property} fraction exceeds its geometry bound: ${value.raw}`);
    }
  }
}

function normalizeSpecificity(
  specificity: StyleSpecificity | readonly [number, number, number] | undefined,
): StyleSpecificity {
  if (specificity === undefined) return ZERO_STYLE_SPECIFICITY;
  if (isSpecificityTuple(specificity)) {
    if (
      specificity.length !== 3 ||
      specificity.some((value) => !Number.isSafeInteger(value) || value < 0)
    ) {
      throw new TypeError("CSS specificity tuple is invalid");
    }
    return freeze({ id: specificity[0], classLike: specificity[1], type: specificity[2] });
  }
  if (
    !Number.isSafeInteger(specificity.id) ||
    !Number.isSafeInteger(specificity.classLike) ||
    !Number.isSafeInteger(specificity.type) ||
    specificity.id < 0 ||
    specificity.classLike < 0 ||
    specificity.type < 0
  ) {
    throw new TypeError("CSS specificity is invalid");
  }
  return freeze({
    id: specificity.id,
    classLike: specificity.classLike,
    type: specificity.type,
  });
}

function isSpecificityTuple(
  value: StyleSpecificity | readonly [number, number, number] | undefined,
): value is readonly [number, number, number] {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((entry) => Number.isSafeInteger(entry) && entry >= 0)
  );
}

function declarationValue(declaration: StyleCascadeDeclarationInput): unknown {
  if ("parsed" in declaration) {
    const parsed = declaration.parsed;
    if (!isValidatedCssValue(parsed)) throw new TypeError("CSS parsed value is invalid");
    const keyword = parsed.kind === "keyword" ? parsed.value.trim().toLowerCase() : "";
    if (
      keyword === "initial" ||
      keyword === "inherit" ||
      keyword === "unset" ||
      keyword === "revert"
    ) {
      return keyword;
    }
    return parsed;
  }
  return declaration.value;
}

function declarationOrigin(
  declaration: StyleCascadeDeclarationInput,
): StyleCascadeOrigin | undefined {
  return "origin" in declaration ? declaration.origin : undefined;
}

function declarationLayer(
  declaration: StyleCascadeDeclarationInput,
): StyleCascadeLayer | undefined {
  return "layer" in declaration ? declaration.layer : undefined;
}

function declarationSelector(declaration: StyleCascadeDeclarationInput): string | undefined {
  return "selector" in declaration ? declaration.selector : undefined;
}

function declarationSpecificity(
  declaration: StyleCascadeDeclarationInput,
): StyleSpecificity | readonly [number, number, number] | undefined {
  return "specificity" in declaration ? declaration.specificity : undefined;
}

function declarationOrder(declaration: StyleCascadeDeclarationInput): number | undefined {
  return "order" in declaration ? declaration.order : undefined;
}

function declarationSourceOrder(declaration: StyleCascadeDeclarationInput): number | undefined {
  return "sourceOrder" in declaration ? declaration.sourceOrder : undefined;
}

function declarationMatchedArm(declaration: StyleCascadeDeclarationInput): number | undefined {
  return "matchedArm" in declaration ? declaration.matchedArm : undefined;
}

function readValue(source: StyleCascadeParent | undefined, key: string): unknown {
  if (source === undefined) return undefined;
  if (isReadonlyMap(source)) {
    const direct = source.get(key);
    if (direct !== undefined || source.has(key)) return direct;
    for (const [candidate, value] of source) {
      if (canonicalPropertyKey(candidate) === key) return value;
    }
    return undefined;
  }
  const direct = source[key];
  if (direct !== undefined || Object.hasOwn(source, key)) return direct;
  for (const [candidate, value] of Object.entries(source)) {
    if (canonicalPropertyKey(candidate) === key) return value;
  }
  return undefined;
}

function readPropertyMetadata(
  source:
    | ReadonlyMap<string, StyleCascadePropertyMetadata>
    | Readonly<Record<string, StyleCascadePropertyMetadata>>
    | undefined,
  key: string,
): StyleCascadePropertyMetadata | undefined {
  if (source === undefined) return undefined;
  if (isReadonlyMap(source)) {
    const direct = source.get(key);
    if (direct !== undefined || source.has(key)) return direct;
    for (const [candidate, value] of source) {
      if (canonicalPropertyKey(candidate) === key) return value;
    }
    return undefined;
  }
  const direct = source[key];
  if (direct !== undefined || Object.hasOwn(source, key)) return direct;
  for (const [candidate, value] of Object.entries(source)) {
    if (canonicalPropertyKey(candidate) === key) return value;
  }
  return undefined;
}

function canonicalPropertyKey(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith("--")) return trimmed;
  const normalized = trimmed.replace(/([a-z0-9])([A-Z])/gu, "$1-$2").toLowerCase();
  return normalized;
}

function isCascadeOrigin(value: string): value is StyleCascadeOrigin {
  return (
    value === "ua" ||
    value === "theme" ||
    value === "component" ||
    value === "utility" ||
    value === "inline"
  );
}

function isReadonlyMap<Value>(
  value: ReadonlyMap<string, Value> | Readonly<Record<string, Value>>,
): value is ReadonlyMap<string, Value> {
  return typeof value.get === "function";
}

export function cssWideKeyword(
  value: unknown,
): "initial" | "inherit" | "unset" | "revert" | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  return normalized === "initial" ||
    normalized === "inherit" ||
    normalized === "unset" ||
    normalized === "revert"
    ? normalized
    : undefined;
}

function hasImportantSuffix(value: unknown): boolean {
  return typeof value === "string" && /!important\s*$/iu.test(value);
}

function stripImportant(value: string): string {
  return value.replace(/\s*!important\s*$/iu, "").trim();
}

function isCssGeometryCandidate(value: unknown): value is CssValue {
  if (value === null || typeof value !== "object") return false;
  const kind = ownValue(value, "kind");
  return (
    (kind === "number" ||
      kind === "percentage" ||
      kind === "length" ||
      kind === "dimension" ||
      kind === "angle") &&
    typeof ownValue(value, "value") === "number" &&
    typeof ownValue(value, "raw") === "string"
  );
}

function ownValue(value: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}
