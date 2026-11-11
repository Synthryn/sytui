import { setStyleCssInheritBackground } from "./native-background-trace-private.ts";
import { parseCssStylesheet, type CssStyleRule, type CssStylesheet } from "../spec/index.ts";

import { adaptInlineCssDeclarationString, adaptInlineCssStyleSnapshot } from "./inline-css.ts";
import {
  cascadeStyleDeclarations,
  cssWideKeyword,
  resolveStyleCascadeValue,
  styleCascadeBackgroundSource,
  type StyleCascadeParent,
  type ResolvedStyleDeclaration,
  type StyleCascadeDeclaration,
  type StyleCascadeLayer,
  type StyleCascadeOrigin,
  type StyleCascadeResult,
} from "./style-cascade.ts";
import {
  containsCssVariable,
  evaluateCustomProperties,
  immutableMap,
  isCssValue,
  isReadonlyMap,
  substituteCssVariables,
  type CustomPropertyValue,
} from "./style-cascade-variables.ts";
import { applyTypedValue, isBoundedInteger, mapCssProperty } from "./style-cascade-typed.ts";
import { applyArbitraryUtility, validateArbitraryUtility } from "./style-utility-arbitrary.ts";
import { cloneLength, invalid, validateAuthorStyle, validateBound } from "./style-validation.ts";
import type { AuthorStyle } from "./style.ts";
import type { MutableStyle } from "./style-utilities.ts";

export interface StyleConditionEvidence {
  readonly kind: "media" | "container" | "supports";
  readonly prelude: string;
  readonly status: "active" | "inactive" | "unsupported";
}

export type StyleConditionRequirement = Omit<StyleConditionEvidence, "status"> &
  Partial<Pick<StyleConditionEvidence, "status">>;

/** One already-matched stylesheet rule. The adapter never matches selectors. */
export interface MatchedStylesheetRuleInput {
  readonly rule?: CssStyleRule;
  readonly selector?: string;
  /** An expanded selector is required when the source rule used nesting. */
  readonly expandedSelector?: string;
  readonly declarations?: readonly StyleCascadeDeclaration[];
  readonly matchedArm?: number;
  readonly order?: number;
  readonly sourceOrder?: number;
  readonly origin?: StyleCascadeOrigin;
  readonly layer?: StyleCascadeLayer;
  readonly conditions?: readonly StyleConditionRequirement[];
  readonly atRules?: readonly StyleConditionRequirement[];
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
  readonly parent?: StyleCascadeParent;
}

/** CSS fields consumed when the style compiler applies the cascade. */
export interface StyleCascadeCompileInput {
  readonly stylesheet?: StylesheetSource;
  readonly matchedStylesheetRules?: readonly MatchedStylesheetRuleInput[];
  readonly stylesheetRules?: readonly MatchedStylesheetRuleInput[];
  readonly matchedRules?: readonly MatchedStylesheetRuleInput[];
  readonly conditionEvidence?: readonly StyleConditionEvidence[];
  readonly inlineCss?: string;
  readonly inlineDeclarations?: string;
  readonly style?: AuthorStyle;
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
  "border-width",
  "border-top-width",
  "border-right-width",
  "border-bottom-width",
  "border-left-width",
  "border-radius",
  "color",
  "direction",
  "gap",
  "justify-content",
  "align-items",
  "text-align",
  "height",
  "min-height",
  "min-width",
  "flex-basis",
  "flex-grow",
  "flex-shrink",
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
  "padding-inline-start",
  "padding-inline-end",
  "padding-block-start",
  "padding-block-end",
  "pointer-events",
  "scrollbar-width",
  "width",
]);
/**
 * Resolve already-matched stylesheet rules together with optional inline CSS.
 * Selectors are only used for specificity; this function deliberately does
 * not inspect a UI tree or guess whether a selector matches.
 */
export function resolveStyleCascadeIntegration(
  input: StyleCascadeIntegrationInput = {},
): StyleCascadeResult {
  const declarations: StyleCascadeDeclaration[] = [
    ...(input.utilityDeclarations ?? []).map(canonicalizeDeclaration),
    ...matchedStylesheetDeclarations(input),
    ...authorStyleDeclarations(input.style),
    ...inlineCssDeclarations(input),
  ];
  if (declarations.length > MAX_INTEGRATED_DECLARATIONS) {
    throw new RangeError("integrated CSS declaration count exceeds its limit");
  }
  const parentValues = computedCustomProperties(input.parent);
  const parent = parentWithComputedCustomProperties(input.parent, parentValues);
  const options = parent === undefined ? {} : { parent };
  return publishComputedCustomProperties(
    cascadeStyleDeclarations(declarations, options),
    parentValues,
  );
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
  const variables = cssVariables(result.declarations, input.parent);
  for (const declaration of result.declarations) {
    if (declaration.property.startsWith("--")) continue;
    applyResolvedDeclaration(target, declaration, variables, input.parent);
  }
  return result;
}

export function applyStyleCompileCascade(
  target: MutableStyle,
  input: StyleCascadeCompileInput,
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
  let nextImplicitOrder = 0;
  for (const [index, entry] of rules.entries()) {
    const normalized = normalizeMatchedRule(entry, index, stylesheet);
    if (!conditionSetIsActive(normalized.conditions, input.conditionEvidence)) continue;
    const hasExplicitRuleOrder = entry.order !== undefined || entry.sourceOrder !== undefined;
    for (const [declarationIndex, declaration] of normalized.declarations.entries()) {
      if (output.length >= MAX_INTEGRATED_DECLARATIONS) {
        throw new RangeError("integrated CSS declaration count exceeds its limit");
      }
      validateStylesheetProperty(declaration.property);
      const explicitDeclarationOrder =
        ("order" in declaration ? declaration.order : undefined) ??
        ("sourceOrder" in declaration ? declaration.sourceOrder : undefined);
      const order =
        explicitDeclarationOrder ??
        (hasExplicitRuleOrder
          ? normalized.order + declarationIndex
          : Math.max(normalized.order + declarationIndex, nextImplicitOrder));
      if (!Number.isSafeInteger(order) || order < 0 || order >= MAX_INTEGRATED_DECLARATIONS) {
        throw new RangeError("CSS declaration order exceeds its limit");
      }
      output.push({
        ...declaration,
        property: canonicalIntegrationProperty(declaration.property),
        selector: normalized.selector,
        matchedArm: normalized.matchedArm,
        origin: ("origin" in declaration ? declaration.origin : undefined) ?? normalized.origin,
        layer: ("layer" in declaration ? declaration.layer : undefined) ?? normalized.layer,
        order,
      });
      if (!hasExplicitRuleOrder && explicitDeclarationOrder === undefined) {
        nextImplicitOrder = order + 1;
      }
    }
  }
  return output;
}

interface NormalizedMatchedRule {
  readonly selector: string;
  readonly matchedArm: number | undefined;
  readonly declarations: readonly StyleCascadeDeclaration[];
  readonly conditions: readonly StyleConditionRequirement[];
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
  const conditions = [
    ...(input.conditions ?? []),
    ...(input.atRules ?? []),
    ...enclosingConditions(stylesheet, sourceRule),
  ];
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

function enclosingConditions(
  stylesheet: CssStylesheet | undefined,
  target: CssStyleRule | undefined,
): readonly StyleConditionRequirement[] {
  if (stylesheet === undefined || target === undefined) return [];
  type Rule = CssStylesheet["rules"][number] | CssStyleRule["block"]["rules"][number];
  const visit = (
    rules: readonly Rule[],
    conditions: readonly StyleConditionRequirement[],
  ): readonly StyleConditionRequirement[] | null => {
    for (const rule of rules) {
      if (rule === target) return conditions;
      if (rule.kind !== "style-rule" && rule.kind !== "at-rule") continue;
      const block = rule.block;
      if (block === null) continue;
      const next =
        rule.kind === "at-rule" && isConditionalAtRule(rule.atRule)
          ? [...conditions, { kind: rule.atRule, prelude: rule.prelude.raw }]
          : conditions;
      const result = visit(block.rules, next);
      if (result !== null) return result;
    }
    return null;
  };
  return visit(stylesheet.rules, []) ?? [];
}

function isConditionalAtRule(
  value: "media" | "container" | "supports" | "layer" | "theme" | "utility" | "keyframes",
): value is "media" | "container" | "supports" {
  return value === "media" || value === "container" || value === "supports";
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
  conditions: readonly StyleConditionRequirement[],
  global: readonly StyleConditionEvidence[] | undefined,
): boolean {
  for (const condition of conditions) {
    if (!isConditionRequirement(condition)) {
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
  condition: StyleConditionRequirement,
  global: readonly StyleConditionEvidence[] | undefined,
): StyleConditionEvidence | undefined {
  if (!isConditionRequirement(condition)) {
    throw new TypeError("stylesheet condition evidence is malformed");
  }
  if (global === undefined) {
    return condition.status === undefined ? undefined : { ...condition, status: condition.status };
  }
  const match = global.find(
    (candidate) =>
      isConditionEvidence(candidate) &&
      candidate.kind === condition.kind &&
      candidate.prelude === condition.prelude,
  );
  return (
    match ??
    (condition.status === undefined ? undefined : { ...condition, status: condition.status })
  );
}

function isConditionRequirement(value: unknown): value is StyleConditionRequirement {
  if (value === null || typeof value !== "object") return false;
  const kind = ownValue(value, "kind");
  const prelude = ownValue(value, "prelude");
  const status = ownValue(value, "status");
  return (
    (kind === "media" || kind === "container" || kind === "supports") &&
    typeof prelude === "string" &&
    (status === undefined ||
      status === "active" ||
      status === "inactive" ||
      status === "unsupported")
  );
}

function isConditionEvidence(value: unknown): value is StyleConditionEvidence {
  return isConditionRequirement(value) && value.status !== undefined;
}

function inlineCssDeclarations(
  input: StyleCascadeIntegrationInput,
): readonly StyleCascadeDeclaration[] {
  const source = input.inlineCss ?? input.inlineDeclarations;
  if (source === undefined) return [];
  const result = source.trimStart().startsWith("{")
    ? adaptInlineCssStyleSnapshot(source)
    : adaptInlineCssDeclarationString(source);
  if (!result.ok) throw new TypeError(result.error.message);
  for (const declaration of result.value) validateStylesheetProperty(declaration.property);
  return result.value.map(canonicalizeDeclaration);
}

function canonicalizeDeclaration(declaration: StyleCascadeDeclaration): StyleCascadeDeclaration {
  return { ...declaration, property: canonicalIntegrationProperty(declaration.property) };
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
    if (layout.justify !== undefined) push("justify-content", layout.justify);
    if (layout.align !== undefined) push("align-items", layout.align);
    if (layout.textAlign !== undefined) push("text-align", layout.textAlign);
    if (layout.padding !== undefined) push("padding", layout.padding);
    if (layout.paddingTop !== undefined) push("padding-top", layout.paddingTop);
    if (layout.paddingRight !== undefined) push("padding-right", layout.paddingRight);
    if (layout.paddingBottom !== undefined) push("padding-bottom", layout.paddingBottom);
    if (layout.paddingLeft !== undefined) push("padding-left", layout.paddingLeft);
    if (layout.overflow !== undefined) push("overflow", layout.overflow);
    if (layout.overflowX !== undefined) push("overflow-x", layout.overflowX);
    if (layout.overflowY !== undefined) push("overflow-y", layout.overflowY);
    if (layout.scrollbarWidth !== undefined) push("scrollbar-width", layout.scrollbarWidth);
    if (layout.minWidth !== undefined) push("min-width", layout.minWidth);
    if (layout.minHeight !== undefined) push("min-height", layout.minHeight);
    if (layout.flexGrow !== undefined) push("flex-grow", layout.flexGrow);
    if (layout.flexShrink !== undefined) push("flex-shrink", layout.flexShrink);
    if (layout.flexBasis !== undefined) push("flex-basis", cloneLength(layout.flexBasis));
  }
  if (style.paint !== undefined) appendAuthorPaintDeclarations(style.paint, push);
  const interaction = style.interaction;
  if (interaction !== undefined) {
    if (interaction.pointerEvents !== undefined) push("pointer-events", interaction.pointerEvents);
  }
  return output;
}

function appendAuthorPaintDeclarations(
  paint: NonNullable<AuthorStyle["paint"]>,
  push: (property: string, value: unknown) => void,
): void {
  if (paint.foreground !== undefined) push("color", paint.foreground);
  if (paint.background !== undefined) push("background-color", paint.background);
  if (paint.border !== undefined) push("border-color", paint.border);
  if (paint.borderWidth !== undefined) push("border-width", paint.borderWidth);
  if (paint.borderTopWidth !== undefined) push("border-top-width", paint.borderTopWidth);
  if (paint.borderRightWidth !== undefined) push("border-right-width", paint.borderRightWidth);
  if (paint.borderBottomWidth !== undefined) push("border-bottom-width", paint.borderBottomWidth);
  if (paint.borderLeftWidth !== undefined) push("border-left-width", paint.borderLeftWidth);
  if (paint.radius !== undefined) push("border-radius", paint.radius);
  if (paint.opacity !== undefined) push("opacity", paint.opacity);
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
  push("justify-content", target.layout.justify);
  push("align-items", target.layout.align);
  push("text-align", target.layout.textAlign);
  push("padding", target.layout.padding);
  push("padding-top", target.layout.paddingTop);
  push("padding-right", target.layout.paddingRight);
  push("padding-bottom", target.layout.paddingBottom);
  push("padding-left", target.layout.paddingLeft);
  push("overflow", target.layout.overflow);
  if (target.layout.overflowX !== undefined) push("overflow-x", target.layout.overflowX);
  if (target.layout.overflowY !== undefined) push("overflow-y", target.layout.overflowY);
  push("scrollbar-width", target.layout.scrollbarWidth);
  if (target.layout.minWidth !== null) push("min-width", target.layout.minWidth);
  if (target.layout.minHeight !== null) push("min-height", target.layout.minHeight);
  if (target.layout.flexGrow !== null) push("flex-grow", target.layout.flexGrow);
  if (target.layout.flexShrink !== null) push("flex-shrink", target.layout.flexShrink);
  if (target.layout.flexBasis !== null) push("flex-basis", cloneLength(target.layout.flexBasis));
  push("color", target.paint.foreground);
  push("background-color", target.paint.background);
  push("border-color", target.paint.border);
  if (target.paint.borderWidthsExplicit) {
    push("border-width", target.paint.borderWidth);
    push("border-top-width", target.paint.borderTopWidth);
    push("border-right-width", target.paint.borderRightWidth);
    push("border-bottom-width", target.paint.borderBottomWidth);
    push("border-left-width", target.paint.borderLeftWidth);
  }
  push("border-radius", target.paint.radius);
  push("opacity", target.paint.opacity);
  push("pointer-events", target.interaction.pointerEvents);
  return output;
}

function computedCustomProperties(
  parent: StyleCascadeParent | undefined,
): ReadonlyMap<string, string> {
  const values = new Map<string, CustomPropertyValue>();
  for (const [property, value] of parentEntries(parent)) {
    if (!property.startsWith("--")) continue;
    if (isCssValue(value) || typeof value === "string") values.set(property, value);
  }
  return evaluateCustomProperties(values);
}

function parentWithComputedCustomProperties(
  parent: StyleCascadeParent | undefined,
  values: ReadonlyMap<string, string>,
): StyleCascadeParent | undefined {
  if (parent === undefined) return undefined;
  const output = new Map(parentEntries(parent));
  for (const property of output.keys()) {
    if (!property.startsWith("--")) continue;
    const value = values.get(property);
    if (value === undefined) output.delete(property);
    else output.set(property, value);
  }
  return output;
}

function publishComputedCustomProperties(
  result: StyleCascadeResult,
  parent: ReadonlyMap<string, string>,
): StyleCascadeResult {
  const values = new Map<string, CustomPropertyValue>(parent);
  for (const declaration of result.declarations) {
    if (!declaration.property.startsWith("--")) continue;
    if (isCssValue(declaration.value) || typeof declaration.value === "string") {
      values.set(declaration.property, declaration.value);
    } else if (declaration.value === undefined) {
      values.delete(declaration.property);
    }
  }
  const computed = evaluateCustomProperties(values);
  const declarations = Object.freeze(
    result.declarations.map((declaration) =>
      declaration.property.startsWith("--")
        ? Object.freeze({ ...declaration, value: computed.get(declaration.property) })
        : declaration,
    ),
  );
  const resolvedValues = new Map(result.values);
  for (const declaration of declarations) {
    if (declaration.property.startsWith("--")) {
      resolvedValues.set(declaration.property, declaration.value);
    }
  }
  const frozenValues = immutableMap([...resolvedValues.entries()]);
  return Object.freeze({
    declarations,
    values: frozenValues,
    get: (property: string) =>
      declarations.find(
        (declaration) => declaration.property === canonicalIntegrationProperty(property),
      ),
  });
}

function cssVariables(
  declarations: readonly ResolvedStyleDeclaration[],
  parent: StyleCascadeParent | undefined,
): ReadonlyMap<string, CustomPropertyValue> {
  const variables = new Map<string, CustomPropertyValue>(computedCustomProperties(parent));
  for (const declaration of declarations) {
    if (!declaration.property.startsWith("--")) continue;
    if (isCssValue(declaration.value) || typeof declaration.value === "string") {
      variables.set(declaration.property, declaration.value);
    } else if (declaration.value === undefined) {
      variables.delete(declaration.property);
    }
  }
  return variables;
}

function parentEntries(
  parent: StyleCascadeParent | undefined,
): readonly (readonly [string, unknown])[] {
  if (parent === undefined) return [];
  if (isReadonlyMap(parent)) return [...parent.entries()];
  return Object.entries(parent);
}

function applyResolvedDeclaration(
  target: MutableStyle,
  declaration: ResolvedStyleDeclaration,
  variables: ReadonlyMap<string, CustomPropertyValue>,
  parent: StyleCascadeParent | undefined,
): void {
  let keyword = cssWideKeyword(styleCascadeBackgroundSource(declaration));
  if (isCssValue(declaration.value)) {
    const source = substituteCssVariables(declaration.value, variables);
    keyword = cssWideKeyword(source);
    if (source === undefined || keyword !== undefined) {
      applyTypedValue(
        target,
        declaration.property,
        resolveStyleCascadeValue(declaration.property, source ?? "unset", { parent }),
      );
    } else if (containsCssVariable(declaration.value)) {
      applySubstitutedCssValue(target, declaration.property, source, parent);
    } else {
      applyCssValue(target, declaration.property, source);
    }
  } else {
    applyTypedValue(target, declaration.property, declaration.value);
  }
  if (declaration.property === "background-color" && keyword === "inherit") {
    // CSS (inline text keeps its raw source; stylesheet rules carry a selector) asks for the
    // parent's computed background; a typed author-style `inherit` is the legacy marker.
    if ("rawValue" in declaration || declaration.selector !== undefined) {
      setStyleCssInheritBackground(target);
    } else target.backgroundDeclaration = "inherit";
  }
}

function applySubstitutedCssValue(
  target: MutableStyle,
  property: string,
  value: string,
  parent: StyleCascadeParent | undefined,
): void {
  try {
    const mapped = mapCssProperty(property);
    if (mapped === "scrollbar-width") {
      const numeric = Number(value);
      if (!isBoundedInteger(numeric)) invalid("a bounded scrollbar width", value);
      validateBound(numeric, "scrollbar width");
    } else {
      validateArbitraryUtility(`[${mapped}:${value}]`);
    }
    applyCssValue(target, property, value);
  } catch {
    applyTypedValue(target, property, resolveStyleCascadeValue(property, "unset", { parent }));
  }
}

function applyCssValue(target: MutableStyle, property: string, value: string): void {
  const mapped = mapCssProperty(property);
  if (!CSS_PROPERTIES.has(property) && !CSS_PROPERTIES.has(mapped)) {
    throw new TypeError(`CSS property ${property} is not retained by StyleIR`);
  }
  if (
    (mapped === "color" || mapped === "background-color" || mapped === "border-color") &&
    /^[A-Za-z][A-Za-z0-9_-]*$/u.test(value)
  ) {
    applyTypedValue(target, mapped, value);
    return;
  }
  if (mapped === "scrollbar-width") {
    applyTypedValue(target, mapped, Number(value));
    return;
  }
  applyArbitraryUtility(target, `[${mapped}:${value}]`);
}

function canonicalIntegrationProperty(property: string): string {
  const trimmed = property.trim();
  if (trimmed.startsWith("--")) return trimmed;
  const normalized = trimmed.replace(/([a-z0-9])([A-Z])/gu, "$1-$2").toLowerCase();
  return mapCssProperty(normalized);
}

function validateStylesheetProperty(property: string): void {
  if (property.startsWith("--")) return;
  const mapped = mapCssProperty(property);
  if (!CSS_PROPERTIES.has(property) && !CSS_PROPERTIES.has(mapped)) {
    throw new TypeError(`CSS property ${property} is not retained by StyleIR`);
  }
}

function ownValue(value: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}
