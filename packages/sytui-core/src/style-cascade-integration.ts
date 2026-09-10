import {
  parseCssStylesheet,
  type CssStyleRule,
  type CssStylesheet,
  type LengthValue,
} from "@sytui/spec";

import { adaptInlineCssDeclarationString, adaptInlineCssStyleSnapshot } from "./inline-css.ts";
import {
  cascadeStyleDeclarations,
  cssWideKeyword,
  resolveStyleCascadeValue,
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
  }
  const paint = style.paint;
  if (paint !== undefined) {
    if (paint.foreground !== undefined) push("color", paint.foreground);
    if (paint.background !== undefined) push("background-color", paint.background);
    if (paint.border !== undefined) push("border-color", paint.border);
    if (paint.radius !== undefined) push("border-radius", paint.radius);
    if (paint.opacity !== undefined) push("opacity", paint.opacity);
  }
  const interaction = style.interaction;
  if (interaction !== undefined) {
    if (interaction.pointerEvents !== undefined) push("pointer-events", interaction.pointerEvents);
  }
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
  push("color", target.paint.foreground);
  push("background-color", target.paint.background);
  push("border-color", target.paint.border);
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
  if (isCssValue(declaration.value)) {
    const source = substituteCssVariables(declaration.value, variables);
    const keyword = cssWideKeyword(source);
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
    applyTypedScrollbarWidthValue(target, Number(value));
    return;
  }
  applyArbitraryUtility(target, `[${mapped}:${value}]`);
}

function applyTypedValue(target: MutableStyle, property: string, value: unknown): void {
  const mapped = mapCssProperty(property);
  if (mapped === "color" || mapped === "background-color" || mapped === "border-color") {
    applyTypedColorValue(target, mapped, value);
  } else if (mapped === "direction") {
    if (value !== "row" && value !== "column")
      invalid("a row or column direction", valueText(value));
    target.layout.direction = value;
  } else if (mapped === "justify-content") {
    if (
      value !== "start" &&
      value !== "center" &&
      value !== "end" &&
      value !== "space-between" &&
      value !== "space-around" &&
      value !== "space-evenly"
    ) {
      invalid("a terminal justify-content value", valueText(value));
    }
    target.layout.justify = value;
  } else if (mapped === "align-items" || mapped === "text-align") {
    applyTypedAlignmentValue(target, mapped, value);
  } else if (mapped === "width" || mapped === "height") {
    applyTypedLengthValue(target, mapped, value);
  } else if (
    mapped === "gap" ||
    mapped === "padding" ||
    mapped === "padding-top" ||
    mapped === "padding-right" ||
    mapped === "padding-bottom" ||
    mapped === "padding-left" ||
    mapped === "padding-inline" ||
    mapped === "padding-block" ||
    mapped === "padding-inline-start" ||
    mapped === "padding-inline-end" ||
    mapped === "padding-block-start" ||
    mapped === "padding-block-end"
  ) {
    applyTypedIntegerValue(target, mapped, value);
  } else if (mapped === "min-width" || mapped === "min-height") {
    applyTypedMinValue(target, mapped, value);
  } else if (mapped === "overflow" || mapped === "overflow-x" || mapped === "overflow-y") {
    applyTypedOverflowValue(target, mapped, value);
  } else if (mapped === "scrollbar-width") {
    applyTypedScrollbarWidthValue(target, value);
  } else if (mapped === "border-radius" || mapped === "opacity") {
    applyTypedNumericValue(target, mapped, value);
  } else if (mapped === "pointer-events") {
    applyTypedPointerValue(target, value);
  } else {
    throw new TypeError(`CSS property ${property} is not retained by StyleIR`);
  }
}

function applyTypedAlignmentValue(
  target: MutableStyle,
  property: "align-items" | "text-align",
  value: unknown,
): void {
  const isTextAlign = property === "text-align";
  const valid = isTextAlign
    ? value === "start" || value === "center" || value === "end"
    : value === "start" || value === "center" || value === "end" || value === "stretch";
  if (!valid)
    invalid(
      isTextAlign ? "a terminal text-align value" : "a terminal align-items value",
      valueText(value),
    );
  if (isTextAlign) target.layout.textAlign = value;
  else target.layout.align = value;
}

function applyTypedScrollbarWidthValue(target: MutableStyle, value: unknown): void {
  if (!isBoundedInteger(value)) invalid("a bounded scrollbar width", valueText(value));
  validateBound(value, "scrollbar width");
  target.layout.scrollbarWidth = value;
}

function applyTypedLengthValue(
  target: MutableStyle,
  property: "width" | "height",
  value: unknown,
): void {
  if (!isLengthValue(value)) invalid("a style length", valueText(value));
  if (property === "width") target.layout.width = cloneLength(value);
  else target.layout.height = cloneLength(value);
}

function applyTypedIntegerValue(
  target: MutableStyle,
  property:
    | "gap"
    | "padding"
    | "padding-top"
    | "padding-right"
    | "padding-bottom"
    | "padding-left"
    | "padding-inline"
    | "padding-block"
    | "padding-inline-start"
    | "padding-inline-end"
    | "padding-block-start"
    | "padding-block-end",
  value: unknown,
): void {
  if (!isBoundedInteger(value)) invalid("a bounded style integer", valueText(value));
  if (property === "gap") target.layout.gap = value;
  else if (property === "padding") {
    target.layout.padding = value;
    target.layout.paddingTop = value;
    target.layout.paddingRight = value;
    target.layout.paddingBottom = value;
    target.layout.paddingLeft = value;
  } else if (property === "padding-top" || property === "padding-block-start") {
    target.layout.paddingTop = value;
  } else if (property === "padding-right" || property === "padding-inline-end") {
    target.layout.paddingRight = value;
  } else if (property === "padding-bottom" || property === "padding-block-end") {
    target.layout.paddingBottom = value;
  } else if (property === "padding-left" || property === "padding-inline-start") {
    target.layout.paddingLeft = value;
  } else if (property === "padding-inline") {
    target.layout.paddingLeft = value;
    target.layout.paddingRight = value;
  } else {
    target.layout.paddingTop = value;
    target.layout.paddingBottom = value;
  }
}

function applyTypedMinValue(
  target: MutableStyle,
  property: "min-width" | "min-height",
  value: unknown,
): void {
  if (!isBoundedInteger(value)) invalid("a bounded style integer", valueText(value));
  if (property === "min-width") target.layout.minWidth = value;
  else target.layout.minHeight = value;
}

function applyTypedNumericValue(
  target: MutableStyle,
  property: "border-radius" | "opacity",
  value: unknown,
): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    invalid("a bounded style number", valueText(value));
  if (property === "border-radius") {
    if (!Number.isSafeInteger(value)) invalid("a bounded border radius", valueText(value));
    target.paint.radius = value;
  } else {
    if (value > 1) invalid("an opacity number from 0 through 1", valueText(value));
    target.paint.opacity = value;
  }
}

function applyTypedPointerValue(target: MutableStyle, value: unknown): void {
  if (value !== "auto" && value !== "none")
    invalid("auto or none pointer events", valueText(value));
  target.interaction.pointerEvents = value;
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

function isBoundedInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function valueText(value: unknown): string {
  if (value === null) return "null";
  return typeof value === "string" ? value : typeof value;
}

function mapCssProperty(property: string): string {
  if (property === "background") return "background-color";
  if (property === "border") return "border-color";
  if (property === "foreground") return "color";
  return property;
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
