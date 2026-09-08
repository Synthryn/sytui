import {
  parseCssStylesheet,
  type CssDeclaration,
  type CssStyleRule,
  type CssStylesheet,
  type CssTypedDeclaration,
  type LengthValue,
  type CssValue,
} from "@sytui/spec";

import {
  adaptInlineCssDeclarationString,
  adaptInlineCssStyleSnapshot,
  type InlineCssCascadeDeclaration,
} from "./inline-css.ts";
import {
  cascadeStyleDeclarations,
  type ResolvedStyleDeclaration,
  type StyleCascadeDeclaration,
  type StyleCascadeLayer,
  type StyleCascadeOrigin,
  type StyleCascadeResult,
} from "./style-cascade.ts";
import { applyArbitraryUtility } from "./style-utility-arbitrary.ts";
import { cloneLength, invalid, validateAuthorStyle } from "./style-validation.ts";
import type { AuthorStyle, StyleCompileInput } from "./style.ts";
import type { MutableStyle } from "./style-utilities.ts";

export interface StyleConditionEvidence {
  readonly kind: "media" | "container" | "supports";
  readonly prelude: string;
  readonly status: "active" | "inactive" | "unsupported";
}

/** One already-matched stylesheet rule. The adapter never matches selectors. */
export interface MatchedStylesheetRuleInput {
  readonly rule?: CssStyleRule;
  readonly selector?: string;
  /** An expanded selector is required when the source rule used nesting. */
  readonly expandedSelector?: string;
  readonly declarations?: readonly (
    | StyleCascadeDeclaration
    | CssDeclaration
    | CssTypedDeclaration
  )[];
  readonly matchedArm?: number;
  readonly order?: number;
  readonly sourceOrder?: number;
  readonly origin?: StyleCascadeOrigin;
  readonly layer?: StyleCascadeLayer;
  readonly conditions?: readonly StyleConditionEvidence[];
  readonly atRules?: readonly StyleConditionEvidence[];
  readonly nested?: boolean;
}

export type StylesheetSource = CssStylesheet | string;

export interface StyleCascadeIntegrationInput {
  readonly utilityDeclarations?: readonly StyleCascadeDeclaration[];
  readonly stylesheet?: StylesheetSource;
  readonly matchedStylesheetRules?: readonly MatchedStylesheetRuleInput[];
  /** Alias for callers that use the shorter stylesheet terminology. */
  readonly stylesheetRules?: readonly MatchedStylesheetRuleInput[];
  readonly matchedRules?: readonly MatchedStylesheetRuleInput[];
  readonly conditionEvidence?: readonly StyleConditionEvidence[];
  readonly inlineCss?: string;
  readonly inlineDeclarations?: string;
  readonly style?: AuthorStyle;
  readonly parent?: ReadonlyMap<string, unknown> | Readonly<Record<string, unknown>>;
}

export const STYLE_SHEET_ORIGIN: StyleCascadeOrigin = "inline";
export const STYLE_SHEET_LAYER: StyleCascadeLayer = "component";

const MAX_INTEGRATED_RULES = 256;
const MAX_INTEGRATED_DECLARATIONS = 512;
const CSS_PROPERTIES = new Set([
  "background",
  "background-color",
  "border",
  "border-color",
  "border-radius",
  "color",
  "direction",
  "disabled",
  "emphasis",
  "font-style",
  "font-weight",
  "focusable",
  "gap",
  "glyph-profile",
  "height",
  "min-height",
  "min-width",
  "opacity",
  "overflow",
  "overflow-x",
  "overflow-y",
  "padding",
  "pointer-events",
  "scrollbar-width",
  "text-decoration",
  "truncate",
  "width",
]);
const CSS_VALUE_KINDS = new Set(
  "keyword string number percentage length angle dimension color url var calc min max clamp function list group operator raw".split(
    " ",
  ),
);
const STYLE_ATTRIBUTE_SET = new Set<unknown>(["bold", "dim", "inverse", "italic", "underline"]);

/**
 * Resolve already-matched stylesheet rules together with optional inline CSS.
 * Selectors are only used for specificity; this function deliberately does
 * not inspect a UI tree or guess whether a selector matches.
 */
export function resolveStyleCascadeIntegration(
  input: StyleCascadeIntegrationInput = {},
): StyleCascadeResult {
  const declarations: StyleCascadeDeclaration[] = [
    ...(input.utilityDeclarations ?? []),
    ...matchedStylesheetDeclarations(input),
    ...authorStyleDeclarations(input.style),
    ...inlineCssDeclarations(input),
  ];
  if (declarations.length > MAX_INTEGRATED_DECLARATIONS) {
    throw new RangeError("integrated CSS declaration count exceeds its limit");
  }
  const options = input.parent === undefined ? {} : { parent: input.parent };
  return cascadeStyleDeclarations(declarations, options);
}

export const integrateStyleCascade = resolveStyleCascadeIntegration;
export const compileStyleCascade = resolveStyleCascadeIntegration;

/** Apply the integrated result to the mutable terminal style used by the compiler. */
export function applyStyleCascadeIntegration(
  target: MutableStyle,
  input: StyleCascadeIntegrationInput = {},
): StyleCascadeResult {
  const result = resolveStyleCascadeIntegration({
    ...input,
    utilityDeclarations: [
      ...mutableStyleDeclarations(target),
      ...(input.utilityDeclarations ?? []),
    ],
  });
  const variables = cssVariables(result.declarations);
  for (const declaration of result.declarations) {
    if (declaration.property.startsWith("--")) continue;
    applyResolvedDeclaration(target, declaration, variables);
  }
  return result;
}

export function applyStyleCompileCascade(
  target: MutableStyle,
  input: StyleCompileInput,
): StyleCascadeResult {
  return applyStyleCascadeIntegration(target, {
    stylesheet: input.stylesheet,
    matchedStylesheetRules: input.matchedStylesheetRules,
    stylesheetRules: input.stylesheetRules,
    matchedRules: input.matchedRules,
    conditionEvidence: input.conditionEvidence,
    inlineCss: input.inlineCss,
    inlineDeclarations: input.inlineDeclarations,
    style: input.style,
  });
}

function matchedStylesheetDeclarations(
  input: StyleCascadeIntegrationInput,
): readonly StyleCascadeDeclaration[] {
  const rules = input.matchedStylesheetRules ?? input.stylesheetRules ?? input.matchedRules ?? [];
  if (rules.length > MAX_INTEGRATED_RULES) {
    throw new RangeError("matched stylesheet rule count exceeds its limit");
  }
  const stylesheet = parseStylesheetSource(input.stylesheet);
  if (stylesheet !== undefined && rules.length === 0) {
    throw new TypeError("a stylesheet requires explicitly matched rule inputs");
  }
  const output: StyleCascadeDeclaration[] = [];
  let nextOrder = 0;
  for (const [index, entry] of rules.entries()) {
    const normalized = normalizeMatchedRule(entry, index, stylesheet);
    if (!conditionSetIsActive(normalized.conditions, input.conditionEvidence)) continue;
    for (const declaration of normalized.declarations) {
      if (output.length >= MAX_INTEGRATED_DECLARATIONS) {
        throw new RangeError("integrated CSS declaration count exceeds its limit");
      }
      validateStylesheetProperty(declaration.property);
      output.push({
        ...declaration,
        selector: normalized.selector,
        matchedArm: normalized.matchedArm,
        origin: ("origin" in declaration ? declaration.origin : undefined) ?? normalized.origin,
        layer: ("layer" in declaration ? declaration.layer : undefined) ?? normalized.layer,
        order:
          ("order" in declaration ? declaration.order : undefined) ??
          ("sourceOrder" in declaration ? declaration.sourceOrder : undefined) ??
          normalized.order + nextOrder,
      });
      nextOrder += 1;
    }
  }
  return output;
}

interface NormalizedMatchedRule {
  readonly selector: string;
  readonly matchedArm: number | undefined;
  readonly declarations: readonly (
    | StyleCascadeDeclaration
    | CssDeclaration
    | CssTypedDeclaration
  )[];
  readonly conditions: readonly StyleConditionEvidence[];
  readonly origin: StyleCascadeOrigin;
  readonly layer: StyleCascadeLayer;
  readonly order: number;
}

function normalizeMatchedRule(
  input: MatchedStylesheetRuleInput,
  index: number,
  stylesheet: CssStylesheet | undefined,
): NormalizedMatchedRule {
  if (input === null || typeof input !== "object") {
    throw new TypeError("matched stylesheet rule must be an object");
  }
  const sourceRule = input.rule;
  const selector = input.expandedSelector ?? input.selector ?? sourceRule?.selector.raw;
  const declarations = input.declarations ?? sourceRule?.block.declarations;
  if (selector === undefined || declarations === undefined) {
    throw new TypeError("matched stylesheet rules require a selector and declarations");
  }
  const nested =
    input.nested === true ||
    sourceRule?.selector.selectors.some((arm) => arm.nested) === true ||
    (sourceRule?.block.rules.length ?? 0) > 0 ||
    (sourceRule !== undefined && isNestedStyleRule(stylesheet, sourceRule));
  if (nested && input.expandedSelector === undefined) {
    throw new TypeError("nested stylesheet selectors require an expanded selector");
  }
  if (selector.includes("&")) {
    throw new TypeError("nested stylesheet selectors require an expanded selector");
  }
  const conditions = [...(input.conditions ?? [])];
  const order = input.order ?? input.sourceOrder ?? index;
  if (!Number.isSafeInteger(order) || order < 0 || order >= MAX_INTEGRATED_DECLARATIONS) {
    throw new RangeError("stylesheet source order exceeds its limit");
  }
  return {
    selector,
    matchedArm: input.matchedArm,
    declarations,
    conditions,
    origin: input.origin ?? STYLE_SHEET_ORIGIN,
    layer: input.layer ?? STYLE_SHEET_LAYER,
    order,
  };
}

function isNestedStyleRule(stylesheet: CssStylesheet | undefined, target: CssStyleRule): boolean {
  if (stylesheet === undefined) return false;
  type NestedRule = CssStyleRule | CssStyleRule["block"]["rules"][number];
  const visit = (rules: readonly NestedRule[], nested: boolean): boolean =>
    rules.some((rule) =>
      rule === target
        ? nested || (rule.kind === "style-rule" && rule.block.rules.length > 0)
        : (rule.kind === "style-rule" || rule.kind === "at-rule") &&
          rule.block !== null &&
          visit(rule.block.rules, nested || rule.kind === "style-rule"),
    );
  return visit(stylesheet.rules, false);
}

function parseStylesheetSource(source: StylesheetSource | undefined): CssStylesheet | undefined {
  if (source === undefined) return undefined;
  if (typeof source !== "string") {
    if (source.kind !== "stylesheet") throw new TypeError("stylesheet AST is malformed");
    return source;
  }
  const result = parseCssStylesheet(source);
  if (!result.ok) throw new TypeError(result.error.message);
  return result.value;
}

function conditionSetIsActive(
  conditions: readonly StyleConditionEvidence[],
  global: readonly StyleConditionEvidence[] | undefined,
): boolean {
  for (const condition of conditions) {
    if (!isConditionEvidence(condition)) {
      throw new TypeError("conditional stylesheet rules require typed evaluated evidence");
    }
    const evidence = conditionEvidenceFor(condition, global);
    if (evidence === undefined) {
      throw new TypeError("conditional stylesheet rules require typed evaluated evidence");
    }
    if (evidence.status === "unsupported") {
      throw new TypeError(`stylesheet condition ${condition.prelude} is unsupported`);
    }
    if (evidence.status === "inactive") return false;
  }
  return true;
}

function conditionEvidenceFor(
  condition: StyleConditionEvidence,
  global: readonly StyleConditionEvidence[] | undefined,
): StyleConditionEvidence | undefined {
  if (!isConditionEvidence(condition)) {
    throw new TypeError("stylesheet condition evidence is malformed");
  }
  if (global === undefined) return condition;
  const match = global.find(
    (candidate) =>
      isConditionEvidence(candidate) &&
      candidate.kind === condition.kind &&
      candidate.prelude === condition.prelude,
  );
  return match ?? condition;
}

function isConditionEvidence(value: unknown): value is StyleConditionEvidence {
  if (value === null || typeof value !== "object") return false;
  const kind = ownValue(value, "kind");
  const prelude = ownValue(value, "prelude");
  const status = ownValue(value, "status");
  return (
    (kind === "media" || kind === "container" || kind === "supports") &&
    typeof prelude === "string" &&
    (status === "active" || status === "inactive" || status === "unsupported")
  );
}

function inlineCssDeclarations(
  input: StyleCascadeIntegrationInput,
): readonly InlineCssCascadeDeclaration[] {
  const source = input.inlineCss ?? input.inlineDeclarations;
  if (source === undefined) return [];
  const result = source.trimStart().startsWith("{")
    ? adaptInlineCssStyleSnapshot(source)
    : adaptInlineCssDeclarationString(source);
  if (!result.ok) throw new TypeError(result.error.message);
  for (const declaration of result.value) validateStylesheetProperty(declaration.property);
  return result.value;
}

function authorStyleDeclarations(
  style: AuthorStyle | undefined,
): readonly StyleCascadeDeclaration[] {
  if (style === undefined) return [];
  validateAuthorStyle(style, "typed style");
  const output: StyleCascadeDeclaration[] = [];
  const push = (property: string, value: unknown): void => {
    output.push({ property, value, origin: "inline", layer: "inline", order: output.length });
  };
  const layout = style.layout;
  if (layout !== undefined) {
    if (layout.direction !== undefined) push("direction", layout.direction);
    if (layout.width !== undefined) push("width", cloneLength(layout.width));
    if (layout.height !== undefined) push("height", cloneLength(layout.height));
    if (layout.gap !== undefined) push("gap", layout.gap);
    if (layout.padding !== undefined) push("padding", layout.padding);
    if (layout.overflow !== undefined) push("overflow", layout.overflow);
    if (layout.overflowX !== undefined) push("overflow-x", layout.overflowX);
    if (layout.overflowY !== undefined) push("overflow-y", layout.overflowY);
    if (layout.scrollbarWidth !== undefined) push("scrollbar-width", layout.scrollbarWidth);
    if (layout.minWidth !== undefined) push("min-width", layout.minWidth);
    if (layout.minHeight !== undefined) push("min-height", layout.minHeight);
  }
  const paint = style.paint;
  if (paint !== undefined) {
    if (paint.foreground !== undefined) push("color", paint.foreground);
    if (paint.background !== undefined) push("background-color", paint.background);
    if (paint.emphasis !== undefined) push("emphasis", [...paint.emphasis]);
    if (paint.border !== undefined) push("border-color", paint.border);
    if (paint.truncate !== undefined) {
      push("truncate", paint.truncate);
      if (paint.truncate) push("overflow", "clip");
    }
    if (paint.radius !== undefined) push("border-radius", paint.radius);
    if (paint.opacity !== undefined) push("opacity", paint.opacity);
  }
  const interaction = style.interaction;
  if (interaction !== undefined) {
    if (interaction.disabled !== undefined) push("disabled", interaction.disabled);
    if (interaction.focusable !== undefined) push("focusable", interaction.focusable);
    if (interaction.pointerEvents !== undefined) push("pointer-events", interaction.pointerEvents);
  }
  if (style.glyphProfile !== undefined) push("glyph-profile", style.glyphProfile);
  return output;
}

function mutableStyleDeclarations(target: MutableStyle): readonly StyleCascadeDeclaration[] {
  const output: StyleCascadeDeclaration[] = [];
  const push = (property: string, value: unknown): void => {
    output.push({ property, value, origin: "utility", layer: "utility", order: output.length });
  };
  push("direction", target.layout.direction);
  push("width", cloneLength(target.layout.width));
  push("height", cloneLength(target.layout.height));
  push("gap", target.layout.gap);
  push("padding", target.layout.padding);
  push("overflow", target.layout.overflow);
  if (target.layout.overflowX !== undefined) push("overflow-x", target.layout.overflowX);
  if (target.layout.overflowY !== undefined) push("overflow-y", target.layout.overflowY);
  push("scrollbar-width", target.layout.scrollbarWidth);
  if (target.layout.minWidth !== null) push("min-width", target.layout.minWidth);
  if (target.layout.minHeight !== null) push("min-height", target.layout.minHeight);
  push("color", target.paint.foreground);
  push("background-color", target.paint.background);
  push("border-color", target.paint.border);
  push("emphasis", [...target.paint.emphasis]);
  push("truncate", target.paint.truncate);
  push("border-radius", target.paint.radius);
  push("opacity", target.paint.opacity);
  push("disabled", target.interaction.disabled);
  push("focusable", target.interaction.focusable);
  push("pointer-events", target.interaction.pointerEvents);
  push("glyph-profile", target.glyphProfile);
  return output;
}

function cssVariables(
  declarations: readonly ResolvedStyleDeclaration[],
): ReadonlyMap<string, CssValue | string> {
  const variables = new Map<string, CssValue | string>();
  for (const declaration of declarations) {
    if (declaration.property.startsWith("--")) {
      if (isCssValue(declaration.value) || typeof declaration.value === "string") {
        variables.set(declaration.property, declaration.value);
      }
    }
  }
  return variables;
}

function applyResolvedDeclaration(
  target: MutableStyle,
  declaration: ResolvedStyleDeclaration,
  variables: ReadonlyMap<string, CssValue | string>,
): void {
  if (isCssValue(declaration.value)) {
    const source = substituteCssVariables(declaration.value, variables);
    applyCssValue(target, declaration.property, source);
  } else {
    applyTypedValue(target, declaration.property, declaration.value);
  }
}

function applyCssValue(target: MutableStyle, property: string, value: string): void {
  const mapped = mapCssProperty(property);
  if (!CSS_PROPERTIES.has(property) && !CSS_PROPERTIES.has(mapped)) {
    throw new TypeError(`CSS property ${property} is not retained by StyleIR`);
  }
  if (mapped === "font-weight" || mapped === "font-style" || mapped === "text-decoration") {
    applyEmphasisValue(target, mapped, value);
    return;
  }
  if (mapped === "disabled" || mapped === "focusable" || mapped === "truncate") {
    applyBooleanCssValue(target, mapped, value);
    return;
  }
  if (mapped === "scrollbar-width") {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 0) invalid("a bounded scrollbar width", value);
    target.layout.scrollbarWidth = parsed;
    return;
  }
  if (
    (mapped === "color" || mapped === "background-color" || mapped === "border-color") &&
    /^[A-Za-z][A-Za-z0-9_-]*$/u.test(value)
  ) {
    applyTypedValue(target, mapped, value);
    return;
  }
  applyArbitraryUtility(target, `[${mapped}:${value}]`);
}

function applyTypedValue(target: MutableStyle, property: string, value: unknown): void {
  const mapped = mapCssProperty(property);
  const handler = TYPED_VALUE_HANDLERS[mapped];
  if (handler === undefined)
    throw new TypeError(`CSS property ${property} is not retained by StyleIR`);
  handler(target, value);
}

type TypedValueHandler = (target: MutableStyle, value: unknown) => void;

const TYPED_VALUE_HANDLERS: Readonly<Record<string, TypedValueHandler>> = Object.freeze({
  color: (target, value) => applyTypedColorValue(target, "color", value),
  "background-color": (target, value) => applyTypedColorValue(target, "background-color", value),
  "border-color": (target, value) => applyTypedColorValue(target, "border-color", value),
  direction: (target, value) => {
    if (value !== "row" && value !== "column")
      invalid("a row or column direction", valueText(value));
    target.layout.direction = value;
  },
  width: (target, value) => applyTypedLengthValue(target, "width", value),
  height: (target, value) => applyTypedLengthValue(target, "height", value),
  gap: (target, value) => applyTypedIntegerValue(target, "gap", value),
  padding: (target, value) => applyTypedIntegerValue(target, "padding", value),
  "min-width": (target, value) => applyTypedIntegerValue(target, "min-width", value),
  "min-height": (target, value) => applyTypedIntegerValue(target, "min-height", value),
  overflow: (target, value) => applyTypedOverflowValue(target, "overflow", value),
  "overflow-x": (target, value) => applyTypedOverflowValue(target, "overflow-x", value),
  "overflow-y": (target, value) => applyTypedOverflowValue(target, "overflow-y", value),
  "scrollbar-width": (target, value) => applyTypedNumericValue(target, "scrollbar-width", value),
  "border-radius": (target, value) => applyTypedNumericValue(target, "border-radius", value),
  opacity: (target, value) => applyTypedNumericValue(target, "opacity", value),
  emphasis: (target, value) => applyTypedPaintValue(target, "emphasis", value),
  truncate: (target, value) => applyTypedPaintValue(target, "truncate", value),
  disabled: (target, value) => applyTypedInteractionValue(target, "disabled", value),
  focusable: (target, value) => applyTypedInteractionValue(target, "focusable", value),
  "pointer-events": (target, value) => applyTypedInteractionValue(target, "pointer-events", value),
  "glyph-profile": (target, value) => {
    if (value !== "unicode" && value !== "ascii")
      invalid("unicode or ascii glyph profile", valueText(value));
    target.glyphProfile = value;
  },
  "font-weight": (target, value) => applyTypedEmphasisValue(target, "font-weight", value),
  "font-style": (target, value) => applyTypedEmphasisValue(target, "font-style", value),
  "text-decoration": (target, value) => applyTypedEmphasisValue(target, "text-decoration", value),
});

function applyTypedLengthValue(
  target: MutableStyle,
  property: "width" | "height",
  value: unknown,
): void {
  if (!isLengthValue(value)) invalid("a style length", valueText(value));
  if (property === "width") target.layout.width = cloneLength(value);
  else target.layout.height = cloneLength(value);
}

function applyTypedEmphasisValue(
  target: MutableStyle,
  property: "font-weight" | "font-style" | "text-decoration",
  value: unknown,
): void {
  if (typeof value !== "string") invalid("a style emphasis value", valueText(value));
  applyEmphasisValue(target, property, value);
}

function applyTypedColorValue(
  target: MutableStyle,
  property: "color" | "background-color" | "border-color",
  value: unknown,
): void {
  if (property === "border-color") {
    if (value !== null && typeof value !== "string") invalid("a border color", valueText(value));
    target.paint.border = value === null ? null : value;
  } else {
    if (typeof value !== "string") invalid("a string color", valueText(value));
    if (property === "color") target.paint.foreground = value;
    else target.paint.background = value;
  }
}

function applyTypedIntegerValue(
  target: MutableStyle,
  property: "gap" | "padding" | "min-width" | "min-height",
  value: unknown,
): void {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    invalid("a bounded style integer", valueText(value));
  }
  if (property === "gap") target.layout.gap = value;
  else if (property === "padding") target.layout.padding = value;
  else if (property === "min-width") target.layout.minWidth = value;
  else target.layout.minHeight = value;
}

function applyTypedOverflowValue(
  target: MutableStyle,
  property: "overflow" | "overflow-x" | "overflow-y",
  value: unknown,
): void {
  if (value !== "clip" && value !== "hidden" && value !== "scroll" && value !== "visible") {
    invalid("a terminal overflow value", valueText(value));
  }
  if (property === "overflow") target.layout.overflow = value;
  else if (property === "overflow-x") target.layout.overflowX = value;
  else target.layout.overflowY = value;
}

function applyTypedNumericValue(
  target: MutableStyle,
  property: "scrollbar-width" | "border-radius" | "opacity",
  value: unknown,
): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    invalid("a bounded style number", valueText(value));
  }
  if (property === "scrollbar-width") {
    if (!Number.isSafeInteger(value)) invalid("a bounded scrollbar width", valueText(value));
    target.layout.scrollbarWidth = value;
  } else if (property === "border-radius") {
    if (!Number.isSafeInteger(value)) invalid("a bounded border radius", valueText(value));
    target.paint.radius = value;
  } else {
    if (value > 1) invalid("an opacity number from 0 through 1", valueText(value));
    target.paint.opacity = value;
  }
}

function applyTypedPaintValue(
  target: MutableStyle,
  property: "emphasis" | "truncate",
  value: unknown,
): void {
  if (property === "truncate") {
    if (typeof value !== "boolean") invalid("a boolean truncate value", valueText(value));
    target.paint.truncate = value;
    if (value) target.layout.overflow = "clip";
    return;
  }
  if (!Array.isArray(value) || !value.every(isStyleAttribute)) {
    invalid("a style emphasis array", valueText(value));
  }
  target.paint.emphasis = [...value];
}

function applyTypedInteractionValue(
  target: MutableStyle,
  property: "disabled" | "focusable" | "pointer-events",
  value: unknown,
): void {
  if (property === "pointer-events") {
    if (value !== "auto" && value !== "none")
      invalid("auto or none pointer events", valueText(value));
    target.interaction.pointerEvents = value;
    return;
  }
  if (typeof value !== "boolean") invalid("a boolean interaction value", valueText(value));
  if (property === "disabled") target.interaction.disabled = value;
  else target.interaction.focusable = value;
}

function valueText(value: unknown): string {
  if (value === null) return "null";
  return typeof value === "string" ? value : typeof value;
}

function applyBooleanCssValue(target: MutableStyle, property: string, value: string): void {
  const normalized = value.trim().toLowerCase();
  if (normalized !== "true" && normalized !== "false") {
    invalid("a boolean CSS value", value);
  }
  applyTypedValue(target, property, normalized === "true");
}

function applyEmphasisValue(target: MutableStyle, property: string, value: string): void {
  const normalized = value.trim().toLowerCase();
  const attribute =
    property === "font-weight" ? "bold" : property === "font-style" ? "italic" : "underline";
  const active =
    property === "font-weight"
      ? normalized === "bold"
      : property === "font-style"
        ? normalized === "italic"
        : normalized === "underline" || normalized === "overline" || normalized === "line-through";
  if (
    !active &&
    normalized !== "normal" &&
    !(property === "text-decoration" && normalized === "none")
  ) {
    invalid("a terminal emphasis value", value);
  }
  target.paint.emphasis = target.paint.emphasis.filter((entry) => entry !== attribute);
  if (active && !target.paint.emphasis.includes(attribute)) target.paint.emphasis.push(attribute);
}

function mapCssProperty(property: string): string {
  if (property === "background") return "background-color";
  if (property === "border") return "border-color";
  if (property === "foreground") return "color";
  return property;
}

function validateStylesheetProperty(property: string): void {
  if (property.startsWith("--")) return;
  const mapped = mapCssProperty(property);
  if (!CSS_PROPERTIES.has(property) && !CSS_PROPERTIES.has(mapped)) {
    throw new TypeError(`CSS property ${property} is not retained by StyleIR`);
  }
}

function substituteCssVariables(
  value: CssValue,
  variables: ReadonlyMap<string, CssValue | string>,
  stack: Set<string> = new Set<string>(),
): string {
  if (value.kind === "var") return resolveVariable(value, variables, stack);
  const replacements: Array<{
    readonly start: number;
    readonly end: number;
    readonly value: string;
  }> = [];
  collectVariableReplacements(value, variables, stack, replacements);
  if (replacements.length === 0) return value.raw;
  let source = value.raw;
  for (const replacement of replacements.toSorted((left, right) => right.start - left.start)) {
    const start = byteToUnit(source, replacement.start - value.start);
    const end = byteToUnit(source, replacement.end - value.start);
    source = `${source.slice(0, start)}${replacement.value}${source.slice(end)}`;
  }
  return source;
}

function collectVariableReplacements(
  value: CssValue,
  variables: ReadonlyMap<string, CssValue | string>,
  stack: Set<string>,
  replacements: Array<{ readonly start: number; readonly end: number; readonly value: string }>,
): void {
  if (value.kind === "var") {
    replacements.push({
      start: value.start,
      end: value.end,
      value: resolveVariable(value, variables, stack),
    });
    return;
  }
  for (const child of cssValueChildren(value))
    collectVariableReplacements(child, variables, stack, replacements);
}

function resolveVariable(
  value: Extract<CssValue, { readonly kind: "var" }>,
  variables: ReadonlyMap<string, CssValue | string>,
  stack: Set<string>,
): string {
  const replacement = variables.get(value.name);
  if (replacement === undefined) {
    if (value.fallback === null)
      throw new TypeError(`CSS variable ${value.name} has no evaluated value`);
    return substituteCssVariables(value.fallback, variables, stack);
  }
  if (stack.has(value.name)) throw new TypeError(`CSS variable cycle includes ${value.name}`);
  if (typeof replacement === "string") return replacement;
  stack.add(value.name);
  try {
    return substituteCssVariables(replacement, variables, stack);
  } finally {
    stack.delete(value.name);
  }
}

function cssValueChildren(value: CssValue): readonly CssValue[] {
  if ("values" in value) return value.values;
  if ("arguments" in value) return value.arguments;
  if (value.kind === "group") return [value.value];
  return value.kind === "color" && value.color.kind === "function" ? value.color.arguments : [];
}

function byteToUnit(source: string, bytes: number): number {
  if (bytes <= 0) return 0;
  let offset = 0;
  for (let index = 0; index < source.length; index += 1) {
    if (offset >= bytes) return index;
    const point = source.codePointAt(index) ?? 0;
    offset += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
    if (point > 0xffff) index += 1;
  }
  return source.length;
}

function isCssValue(value: unknown): value is CssValue {
  if (value === null || typeof value !== "object") return false;
  const kind = ownValue(value, "kind");
  const raw = ownValue(value, "raw");
  return typeof raw === "string" && typeof kind === "string" && CSS_VALUE_KINDS.has(kind);
}

function isLengthValue(value: unknown): value is LengthValue {
  if (value === null || typeof value !== "object") return false;
  const kind = ownValue(value, "kind");
  if (kind === "auto") return true;
  if (kind === "cells" || kind === "fraction")
    return typeof ownValue(value, kind === "cells" ? "value" : "weight") === "number";
  return kind === "percent" && typeof ownValue(value, "basisPoints") === "number";
}

function ownValue(value: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

function isStyleAttribute(
  value: unknown,
): value is "bold" | "dim" | "inverse" | "italic" | "underline" {
  return STYLE_ATTRIBUTE_SET.has(value);
}
