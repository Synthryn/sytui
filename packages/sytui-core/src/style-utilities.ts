import {
  type LengthValue,
  type OverflowValue,
  type StyleGradient,
  type StyleShadow,
} from "@sytui/spec";

import type {
  ResolvedTheme,
  StyleAttribute,
  StyleCapabilities,
  StyleCompilation,
  StyleCompileInput,
  StyleEnvironment,
  StylePredicate,
  StyleGlyphProfile,
  StyleRecipe,
  StyleState,
  StyleVariant,
  StyleCompoundVariant,
  StyleLayoutApproximationEvidence,
} from "./style.ts";
import { applyAuthorStyle } from "./style-author.ts";
import { setStyleBackground } from "./native-background-trace-private.ts";
import {
  composeStyleVariants,
  isMappedUnsupportedStyleVariant,
  parseStyleUtilityToken,
  splitStyleUtilityToken,
  styleVariantContext,
  type StyleVariantContext,
} from "./style-variants.ts";
import { stateValueKey } from "./style-variant-primitives.ts";
import { STATE_VARIANTS } from "./style-variant-tables.ts";
import {
  StyleInputError,
  cloneLength,
  invalid,
  limit,
  validateUtilityToken,
} from "./style-validation.ts";
import { richPaintForStyle } from "./style-rich.ts";
import { resolveColorName } from "./style-theme.ts";
import {
  applyInteractionUtility,
  validateInteractionUtility,
} from "./style-utility-interaction.ts";
import { applyLayoutUtility, validateLayoutUtility } from "./style-utility-layout.ts";
import { applyPaintUtility, validatePaintUtility } from "./style-utility-paint.ts";
import {
  applyLayoutPositionUtility,
  validateLayoutPositionUtility,
} from "./style-utility-layout-position.ts";
import {
  applyInteractivityUtility,
  validateInteractivityUtility,
} from "./style-utility-interactivity.ts";
import { applyTransformUtility, validateTransformUtility } from "./style-utility-transform.ts";
import { applyTypographyUtility, validateTypographyUtility } from "./style-utility-typography.ts";
import { applyBorderUtility, validateBorderUtility } from "./style-utility-borders.ts";
import {
  applyTableReplacedUtility,
  validateTableReplacedUtility,
} from "./style-utility-table-replaced.ts";
import { applyEffectsUtility, validateEffectsUtility } from "./utility-effects.ts";
import { applySpacingUtility, validateSpacingUtility } from "./utility-spacing.ts";
import { applyFlexGridUtility, validateFlexGridUtility } from "./utility-flex-grid.ts";
import {
  applySizingUtility,
  resolveSizingUtility,
  type SizingResolution,
} from "./style-utility-sizing.ts";
import {
  parseTailwindBackgroundUtility,
  richPaintForTailwindBackground,
  type TailwindBackgroundIntent,
} from "./tailwind-backgrounds.ts";
import { applyMotionUtility, validateMotionUtility } from "./utility-motion.ts";
import { compileMotionArtifact } from "./style-motion.ts";
import type { MotionAuthoringNativeAdapter } from "./motion-authoring.ts";
import { classifySvgUtility } from "./utility-svg.ts";
import {
  applyPseudoUtility,
  parsePseudoUtility,
  validatePseudoUtility,
} from "./style-utility-pseudo.ts";
import { applyArbitraryUtility, validateArbitraryUtility } from "./style-utility-arbitrary.ts";
import { MAX_ALIAS_DEPTH } from "./style-utility-values.ts";

export { resolveColorName } from "./style-theme.ts";

export { applyAuthorStyle } from "./style-author.ts";

const MAX_UTILITY_COUNT = 256;
const MAX_UTILITY_LENGTH = 128;
const MAX_UTILITY_SOURCE_LENGTH = MAX_UTILITY_COUNT * MAX_UTILITY_LENGTH;
const RECIPE_STATE_KEYS = new Set(
  Array.from(STATE_VARIANTS, (variantName) => stateValueKey(variantName)),
);
type ScalarStyleStateKey = {
  [Key in keyof StyleState]-?: NonNullable<StyleState[Key]> extends boolean ? Key : never;
}[keyof StyleState];

function isScalarStyleStateKey(value: string): value is ScalarStyleStateKey {
  return RECIPE_STATE_KEYS.has(value);
}

function readScalarStyleState(
  state: StyleState,
  key: string,
  canonicalKey: ScalarStyleStateKey,
): boolean | undefined {
  return isScalarStyleStateKey(key) ? state[key] : state[canonicalKey];
}

interface UtilityFamily {
  readonly apply: (target: MutableStyle, utility: string, theme: ResolvedTheme) => boolean;
  readonly validate: (utility: string, theme: ResolvedTheme) => boolean;
}

const UTILITY_FAMILIES: readonly UtilityFamily[] = [
  // Keep overlapping namespaces in one place: pseudo content wins over
  // alignment, flex/grid wins over display, sizing wins over cell shorthands,
  // and Tailwind backgrounds win over semantic theme-color paint utilities.
  { apply: applyArbitraryUtility, validate: validateArbitraryUtility },
  { apply: applyPseudoContentUtility, validate: validatePseudoContentUtility },
  { apply: applyFlexGridUtility, validate: validateFlexGridUtility },
  { apply: applySizingUtilityAdapter, validate: validateSizingUtilityAdapter },
  { apply: applyLayoutPositionUtility, validate: validateLayoutPositionUtility },
  { apply: applySpacingUtility, validate: validateSpacingUtility },
  { apply: applyInteractivityUtility, validate: validateInteractivityUtility },
  { apply: applyMotionUtilityAdapter, validate: validateMotionUtilityAdapter },
  { apply: applyTransformUtility, validate: validateTransformUtility },
  { apply: applySvgUtility, validate: validateSvgUtility },
  { apply: applyTypographyUtility, validate: validateTypographyUtility },
  { apply: applyBorderUtility, validate: validateBorderUtility },
  { apply: applyTableReplacedUtility, validate: validateTableReplacedUtility },
  { apply: applyEffectsUtility, validate: validateEffectsUtility },
  { apply: applyLayoutUtility, validate: validateLayoutUtility },
  { apply: applyInteractionUtility, validate: validateInteractionUtility },
  { apply: applyTailwindBackgroundUtility, validate: validateTailwindBackgroundUtility },
  { apply: applyPaintUtility, validate: validatePaintUtility },
];

function validateSizingUtilityAdapter(utility: string, _theme: ResolvedTheme): boolean {
  const resolution = resolveSizingUtility(utility);
  if (resolution.kind === "unrecognized") return false;
  if (resolution.kind === "diagnostic") throw sizingFailure(resolution);
  return true;
}

function applySizingUtilityAdapter(
  target: MutableStyle,
  utility: string,
  _theme: ResolvedTheme,
): boolean {
  const resolution = resolveSizingUtility(utility);
  if (resolution.kind === "unrecognized") return false;
  if (resolution.kind === "diagnostic") throw sizingFailure(resolution);
  return applySizingUtility(target, utility);
}

function sizingFailure(resolution: SizingResolution): StyleInputError {
  const property = resolution.property ?? "size";
  const diagnostic = resolution.diagnostic;
  if (diagnostic?.code === "SYTUI_THEME_UNRESOLVED") {
    return new StyleInputError(
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
      `a resolved theme ${property} sizing value`,
      resolution.utility,
      diagnostic.remedy,
    );
  }
  if (diagnostic?.code === "SYTUI_STYLE_INVALID_VALUE") {
    return new StyleInputError(
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
      `a valid ${property} sizing value`,
      resolution.utility,
      diagnostic.remedy,
    );
  }
  return new StyleInputError(
    "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
    `a retained StyleIR ${property} utility`,
    resolution.utility,
    diagnostic?.remedy ?? "replace the sizing utility with a retained StyleIR mapping and retry",
  );
}

function isTransparentTailwindBackground(
  utility: string,
  intent: TailwindBackgroundIntent,
): boolean {
  return (
    utility === "bg-transparent" &&
    intent.kind === "color" &&
    intent.color.kind === "keyword" &&
    intent.color.value === "transparent"
  );
}

function validateTailwindBackgroundUtility(utility: string, _theme: ResolvedTheme): boolean {
  const parsed = parseTailwindBackgroundUtility(utility);
  if (!parsed.ok) {
    if (parsed.kind === "unrecognized") return false;
    unsupportedStyleUtility(parsed.diagnostic.property, utility, parsed.diagnostic.remedy);
  }
  if (isTransparentTailwindBackground(utility, parsed.value)) return true;
  const paint = richPaintForTailwindBackground(parsed.value);
  if (parsed.value.kind === "color" && paint.cellFallback.kind === "solid") return true;
  unsupportedStyleUtility(
    parsed.value.kind === "gradient" ? "background-gradient" : "background-color",
    utility,
    "replace the background with an exact terminal color or handle the diagnostic explicitly",
  );
}

function applyTailwindBackgroundUtility(
  target: MutableStyle,
  utility: string,
  _theme: ResolvedTheme,
): boolean {
  const parsed = parseTailwindBackgroundUtility(utility);
  if (!parsed.ok) {
    if (parsed.kind === "unrecognized") return false;
    unsupportedStyleUtility(parsed.diagnostic.property, utility, parsed.diagnostic.remedy);
  }
  if (isTransparentTailwindBackground(utility, parsed.value)) {
    setStyleBackground(target, "transparent");
    return true;
  }
  const paint = richPaintForTailwindBackground(parsed.value);
  const fallback = paint.cellFallback;
  if (parsed.value.kind === "color" && fallback.kind === "solid" && fallback.color !== undefined) {
    setStyleBackground(target, fallback.color);
    return true;
  }
  unsupportedStyleUtility(
    parsed.value.kind === "gradient" ? "background-gradient" : "background-color",
    utility,
    "replace the background with an exact terminal color or handle the diagnostic explicitly",
  );
}

function validateMotionUtilityAdapter(utility: string, theme: ResolvedTheme): boolean {
  return validateMotionUtility(utility, theme, true);
}

function applyMotionUtilityAdapter(
  target: MutableStyle,
  utility: string,
  _theme: ResolvedTheme,
): boolean {
  return applyMotionUtility(target, utility, true);
}

function validateSvgUtility(utility: string, theme: ResolvedTheme): boolean {
  const classified = classifySvgUtility(utility, theme);
  if (classified === null) return false;
  unsupportedStyleUtility(
    `SVG ${classified.parsed.property}`,
    utility,
    classified.diagnostic.remedy,
  );
}

function applySvgUtility(_target: MutableStyle, utility: string, theme: ResolvedTheme): boolean {
  return validateSvgUtility(utility, theme);
}

function validatePseudoContentUtility(utility: string, theme: ResolvedTheme): boolean {
  const parsed = parsePseudoUtility(utility);
  if (parsed === undefined) return false;
  try {
    return validatePseudoUtility(utility, theme);
  } catch (cause: unknown) {
    throw normalizeUnavailableUtility(cause, `pseudo/content ${parsed.property}`, utility);
  }
}

function applyPseudoContentUtility(
  target: MutableStyle,
  utility: string,
  _theme: ResolvedTheme,
): boolean {
  const parsed = parsePseudoUtility(utility);
  if (parsed === undefined) return false;
  try {
    return applyPseudoUtility(target, utility);
  } catch (cause: unknown) {
    throw normalizeUnavailableUtility(cause, `pseudo/content ${parsed.property}`, utility);
  }
}

function unsupportedStyleUtility(property: string, utility: string, remedy: string): never {
  throw new StyleInputError(
    "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
    `a retained StyleIR ${property} utility`,
    utility,
    remedy,
  );
}

function normalizeUnavailableUtility(cause: unknown, property: string, utility: string): unknown {
  if (cause instanceof StyleInputError && cause.code === "SYTUI_REQUIRED_FEATURE_UNAVAILABLE") {
    return new StyleInputError(
      "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
      `a retained StyleIR ${property} utility`,
      utility,
      cause.remedy,
    );
  }
  return cause;
}

export interface MutableStyle {
  /** Last explicit background declaration before profile defaults are materialized. */
  backgroundDeclaration: string | undefined;
  /** Active motion utilities are lowered once through the native adapter. */
  readonly motionUtilities: string[];
  readonly layout: {
    direction: "column" | "row";
    width: LengthValue;
    height: LengthValue;
    gap: number;
    padding: number;
    justify: "start" | "center" | "end" | "space-between" | "space-around" | "space-evenly";
    align: "start" | "center" | "end" | "stretch";
    textAlign: "start" | "center" | "end";
    paddingTop: number;
    paddingRight: number;
    paddingBottom: number;
    paddingLeft: number;
    overflow: OverflowValue;
    overflowX: OverflowValue | undefined;
    overflowY: OverflowValue | undefined;
    scrollbarWidth: number;
    minWidth: number | null;
    minHeight: number | null;
    layoutApproximations: StyleLayoutApproximationEvidence[];
  };
  readonly paint: {
    foreground: string;
    background: string;
    emphasis: StyleAttribute[];
    border: string | null;
    borderWidth: number;
    borderTopWidth: number;
    borderRightWidth: number;
    borderBottomWidth: number;
    borderLeftWidth: number;
    borderWidthsExplicit: boolean;
    truncate: boolean;
    radius: number;
    gradient: StyleGradient | null;
    shadow: StyleShadow | null;
    opacity: number;
  };
  readonly interaction: {
    disabled: boolean;
    focusable: boolean;
    pointerEvents: "auto" | "none";
  };
  glyphProfile: StyleGlyphProfile;
  grow: boolean;
}

export function createMutableStyle(): MutableStyle {
  return {
    backgroundDeclaration: undefined,
    motionUtilities: [],
    layout: {
      direction: "column",
      width: Object.freeze({ kind: "auto" }),
      height: Object.freeze({ kind: "auto" }),
      gap: 0,
      padding: 0,
      justify: "start",
      align: "stretch",
      textAlign: "start",
      paddingTop: 0,
      paddingRight: 0,
      paddingBottom: 0,
      paddingLeft: 0,
      overflow: "visible",
      overflowX: undefined,
      overflowY: undefined,
      scrollbarWidth: 0,
      minWidth: null,
      minHeight: null,
      layoutApproximations: [],
    },
    paint: {
      foreground: "default",
      background: "default",
      emphasis: [],
      border: null,
      borderWidth: 0,
      borderTopWidth: 0,
      borderRightWidth: 0,
      borderBottomWidth: 0,
      borderLeftWidth: 0,
      borderWidthsExplicit: false,
      truncate: false,
      radius: 0,
      gradient: null,
      shadow: null,
      opacity: 1,
    },
    interaction: {
      disabled: false,
      focusable: false,
      pointerEvents: "auto",
    },
    glyphProfile: "unicode",
    grow: false,
  };
}

export function applyVariants(
  target: MutableStyle,
  variants: readonly StyleVariant[] | readonly StyleCompoundVariant[],
  state: StyleState,
  capabilities: StyleCapabilities,
  conditions: ReadonlySet<string>,
  applied: string[],
): void {
  for (const [index, variant] of variants.entries()) {
    if (!predicateMatches(variant.when, state, capabilities, conditions)) continue;
    applyAuthorStyle(target, variant.style, `variant ${index}`);
    applied.push(variant.name ?? String(index));
  }
}

function predicateMatches(
  predicate: StylePredicate,
  state: StyleState,
  capabilities: StyleCapabilities,
  conditions: ReadonlySet<string>,
): boolean {
  for (const [key, expected] of Object.entries(predicate.state ?? {})) {
    const canonicalKey = stateValueKey(key);
    if (!isScalarStyleStateKey(canonicalKey)) {
      throw new StyleInputError(
        "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        "a scalar StyleState recipe predicate",
        key,
        "replace relationship, ARIA, or data-shaped predicates with a supported scalar state",
      );
    }
    if (expected !== undefined && typeof expected !== "boolean") {
      throw new StyleInputError(
        "SYTUI_BOUNDARY_MALFORMED_VALUE",
        "a boolean scalar StyleState recipe predicate",
        key,
        "replace the predicate value with true or false and retry",
      );
    }
    if (expected !== undefined) {
      const actual = readScalarStyleState(state, key, canonicalKey);
      if (actual !== expected) return false;
    }
  }
  for (const key of ["colorDepth", "mouse", "reducedMotion"] as const) {
    const expected = predicate.capabilities?.[key];
    if (expected !== undefined && capabilities[key] !== expected) return false;
  }
  return (predicate.conditions ?? []).every((condition) => conditions.has(condition));
}

export function resolveRecipe(
  input: StyleCompileInput,
  theme: ResolvedTheme,
): StyleRecipe | undefined {
  if (input.themeRecipe !== undefined) return input.themeRecipe;
  if (typeof input.recipe === "string") {
    const recipe = Object.hasOwn(theme.recipes, input.recipe)
      ? theme.recipes[input.recipe]
      : undefined;
    if (recipe === undefined) invalid("a declared theme recipe", input.recipe);
    return recipe;
  }
  return undefined;
}

/** Validate every grouped source before it enters the compiler cache key. */
export function validateUtilitySources(
  input: Pick<StyleCompileInput, "className" | "classUtilities" | "utilities" | "utilityGroups">,
): void {
  const groups =
    input.utilityGroups ??
    [input.classUtilities ?? input.className, input.utilities].filter(
      (source): source is string | readonly string[] => source !== undefined,
    );
  if (groups.length > MAX_UTILITY_COUNT) {
    limit("utility source group count", groups.length);
  }
  let sourceLength = 0;
  let tokenCount = 0;
  for (const group of groups) {
    if (typeof group !== "string" && !Array.isArray(group)) {
      invalid("a utility source", String(group));
    }
    if (Array.isArray(group) && group.length > MAX_UTILITY_COUNT) {
      limit("utility count", group.length);
    }
    const entries = typeof group === "string" ? [group] : group;
    for (const entry of entries) {
      if (typeof entry !== "string") invalid("a string utility token", String(entry));
      if (entry.trim().length === 0) invalid("a non-empty utility source", entry);
      sourceLength += entry.length;
      if (sourceLength > MAX_UTILITY_SOURCE_LENGTH) {
        limit("utility source length", sourceLength);
      }
      const tokens = entry.split(/\s+/u).filter((token) => token !== "");
      tokenCount += tokens.length;
      if (tokenCount > MAX_UTILITY_COUNT) limit("utility count", tokenCount);
      for (const token of tokens) validateUtilityToken(token);
    }
  }
}

export function expandUtilities(
  utilities: string | readonly string[] | undefined,
  theme: ResolvedTheme,
): readonly string[] {
  if (utilities === undefined) return Object.freeze([]);
  return Object.freeze(expandUtilityGroups([utilities], theme).map(({ utility }) => utility));
}

export function expandUtilityGroups(
  groups: readonly (string | readonly string[])[],
  theme: ResolvedTheme,
  allowMotion = false,
): readonly { readonly utility: string; readonly group: number }[] {
  return Object.freeze(
    expandValidatedUtilityGroups(groups, theme, allowMotion).map(({ utility, group }) =>
      Object.freeze({ utility, group }),
    ),
  );
}

type ValidatedUtilityLeaf = Readonly<{
  utility: string;
  group: number;
  theme: ResolvedTheme;
  allowMotion: boolean;
}>;

/** Expand and validate leaves once for the compiler's apply pass. */
export function expandValidatedUtilityGroups(
  groups: readonly (string | readonly string[])[],
  theme: ResolvedTheme,
  allowMotion = false,
): readonly ValidatedUtilityLeaf[] {
  const expanded: { utility: string; group: number }[] = [];
  for (const [group, source] of groups.entries()) {
    if (typeof source !== "string" && !Array.isArray(source)) {
      invalid("a utility source", String(source));
    }
    const values = typeof source === "string" ? [source] : source;
    for (const value of values) {
      if (typeof value !== "string") invalid("a string utility token", String(value));
      for (const token of value.split(/\s+/u)) {
        if (token === "") continue;
        expandUtility(token, theme.utilityAliases, [], expanded, group);
        if (expanded.length > MAX_UTILITY_COUNT) limit("utility count", expanded.length);
      }
    }
  }
  // Expansion is a canonical admission boundary. Validate every leaf before
  // any state or capability predicate can skip its application.
  for (const { utility } of expanded) {
    if (
      utility.includes("!") &&
      splitStyleUtilityToken(utility).prefixes.some((prefix) => prefix.startsWith("!"))
    ) {
      validateArbitraryUtility(utility, theme);
    }
    validateUtility(parseStyleUtilityToken(utility).utility, theme, allowMotion);
  }
  return Object.freeze(
    expanded.map(({ utility, group }) => Object.freeze({ utility, group, theme, allowMotion })),
  );
}

function expandUtility(
  token: string,
  aliases: Readonly<Record<string, string>>,
  stack: readonly string[],
  output: { utility: string; group: number }[],
  group: number,
): void {
  validateUtilityToken(token);
  const parsed = splitStyleUtilityToken(token);
  const alias = Object.hasOwn(aliases, parsed.utility) ? aliases[parsed.utility] : undefined;
  if (alias === undefined) {
    output.push({ utility: token, group });
    if (output.length > MAX_UTILITY_COUNT) limit("utility alias expansion", output.length);
    return;
  }
  if (stack.length >= MAX_ALIAS_DEPTH || stack.includes(parsed.utility)) {
    throw new StyleInputError(
      "SYTUI_BOUNDARY_CYCLE",
      "an acyclic utility alias graph",
      parsed.utility,
      "remove the alias cycle and retry",
    );
  }
  const aliasParts = alias.split(/\s+/u).filter((part) => part !== "");
  if (aliasParts.length === 0) invalid("a non-empty utility alias expansion", parsed.utility);
  if (aliasParts.length > MAX_UTILITY_COUNT) limit("utility alias expansion", aliasParts.length);
  for (const aliasPart of aliasParts) {
    const prefixed =
      parsed.prefixes.length === 0 ? aliasPart : `${parsed.prefixes.join(":")}:${aliasPart}`;
    expandUtility(prefixed, aliases, [...stack, parsed.utility], output, group);
  }
}

export function applyUtility(
  target: MutableStyle,
  token: string,
  state: StyleState,
  capabilities: StyleCapabilities,
  conditions: ReadonlySet<string>,
  theme: ResolvedTheme,
  variantContext?: StyleVariantContext,
  allowMotion = false,
): void {
  validateUtilityToken(token);
  applyUtilityWithValidatedLeaf(
    target,
    { utility: token, theme, allowMotion },
    state,
    capabilities,
    conditions,
    variantContext,
    false,
  );
}

function applyUtilityWithValidatedLeaf(
  target: MutableStyle,
  leaf: Pick<ValidatedUtilityLeaf, "utility" | "theme" | "allowMotion">,
  state: StyleState,
  capabilities: StyleCapabilities,
  conditions: ReadonlySet<string>,
  variantContext?: StyleVariantContext,
  skipValidation = true,
): void {
  const { utility: token, theme, allowMotion } = leaf;
  const parsed = parseStyleUtilityToken(token);
  const composition = composeStyleVariants(
    parsed,
    variantContext ?? styleVariantContext(state, capabilities, {}, conditions),
  );
  if (composition.status === "unsupported") {
    if (validateMotionUtility(parsed.utility, theme, true) && !allowMotion) {
      throw new StyleInputError(
        "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        "the explicit native motion authoring handoff",
        parsed.utility,
        "compile the style with a native motion authoring adapter",
      );
    }
    const evaluation = composition.evaluations.at(-1);
    const mappedUnsupported = isMappedUnsupportedStyleVariant(evaluation?.variant);
    throw new StyleInputError(
      mappedUnsupported ? "SYTUI_STYLE_UNSUPPORTED_PROPERTY" : "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
      mappedUnsupported
        ? "a terminal-supported style variant"
        : "a runtime-supported style variant",
      `${evaluation?.variant.raw ?? token}: ${evaluation?.reason ?? "unsupported"}`,
      mappedUnsupported
        ? "replace the unsupported variant with a terminal-supported variant"
        : "remove the unsupported variant or provide its runtime evidence",
    );
  }
  if (!skipValidation) validateUtility(parsed.utility, theme, allowMotion);
  if (composition.status === "inactive") return;
  const utility = parsed.utility;
  for (const family of UTILITY_FAMILIES) {
    if (family.apply(target, utility, theme)) return;
  }
  invalid("a recognized SyTUI utility", utility);
}

export const applyValidatedUtility = applyUtilityWithValidatedLeaf;

/** Validate the utility body before state predicates can skip its application. */
function validateUtility(utility: string, theme: ResolvedTheme, allowMotion = false): void {
  if (validateMotionUtility(utility, theme, true)) {
    if (!allowMotion) {
      throw new StyleInputError(
        "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        "the explicit native motion authoring handoff",
        utility,
        "compile the style with a native motion authoring adapter",
      );
    }
    return;
  }
  if (UTILITY_FAMILIES.some((family) => family.validate(utility, theme))) return;
  invalid("a recognized SyTUI utility", utility);
}

export function finalizeStyle(
  mutable: MutableStyle,
  theme: ResolvedTheme,
  capabilities: StyleCapabilities,
  environment: StyleEnvironment,
  utilities: readonly string[],
  appliedVariants: readonly string[],
  motionAuthoring?: MotionAuthoringNativeAdapter,
): StyleCompilation {
  if (mutable.grow) {
    if (mutable.layout.direction === "row" && mutable.layout.width.kind === "auto") {
      mutable.layout.width = Object.freeze({ kind: "fraction", weight: 1 });
    }
    if (mutable.layout.direction === "column" && mutable.layout.height.kind === "auto") {
      mutable.layout.height = Object.freeze({ kind: "fraction", weight: 1 });
    }
  }
  const noColor = environment.noColor === true || capabilities.colorDepth === "monochrome";
  const foreground = noColor ? "default" : resolveColorName(mutable.paint.foreground, theme, true);
  const background = noColor ? "default" : resolveColorName(mutable.paint.background, theme, true);
  const border =
    mutable.paint.border === null
      ? null
      : noColor
        ? "default"
        : resolveColorName(mutable.paint.border, theme, true);
  const interaction = Object.freeze({
    disabled: mutable.interaction.disabled,
    focusable: mutable.interaction.focusable,
    pointerEvents: mutable.interaction.disabled ? "none" : mutable.interaction.pointerEvents,
  });
  const layout = Object.freeze({
    direction: mutable.layout.direction,
    width: cloneLength(mutable.layout.width),
    height: cloneLength(mutable.layout.height),
    gap: mutable.layout.gap,
    padding: mutable.layout.padding,
    justify: mutable.layout.justify,
    align: mutable.layout.align,
    textAlign: mutable.layout.textAlign,
    paddingTop: mutable.layout.paddingTop,
    paddingRight: mutable.layout.paddingRight,
    paddingBottom: mutable.layout.paddingBottom,
    paddingLeft: mutable.layout.paddingLeft,
    overflow: mutable.layout.overflow,
    overflowX: mutable.layout.overflowX ?? mutable.layout.overflow,
    overflowY: mutable.layout.overflowY ?? mutable.layout.overflow,
    scrollbarWidth: mutable.layout.scrollbarWidth,
    minWidth: mutable.layout.minWidth,
    minHeight: mutable.layout.minHeight,
  });
  const scalarPaint = Object.freeze({
    foreground,
    background,
    emphasis: Object.freeze([...mutable.paint.emphasis]),
    border,
    truncate: mutable.paint.truncate,
  });
  const richPaint = richPaintForStyle(scalarPaint, mutable.paint, theme, capabilities, environment);
  const ir = Object.freeze({
    spec: Object.freeze({ contractId: "DeclaredStyleIR" as const, revision: "0.4" as const }),
    layout,
    paint: scalarPaint,
    interaction,
    glyphProfile: environment.ascii === true ? "ascii" : mutable.glyphProfile,
  });
  const style = Object.freeze({
    layout: Object.freeze({
      direction: layout.direction,
      width: layout.width,
      height: layout.height,
      gap: layout.gap,
      padding: layout.padding,
      justify: layout.justify,
      align: layout.align,
      textAlign: layout.textAlign,
      paddingTop: layout.paddingTop,
      paddingRight: layout.paddingRight,
      paddingBottom: layout.paddingBottom,
      paddingLeft: layout.paddingLeft,
      overflow: layout.overflow,
      overflowX: layout.overflowX,
      overflowY: layout.overflowY,
      scrollbarWidth: layout.scrollbarWidth,
      minWidth: layout.minWidth,
      minHeight: layout.minHeight,
    }),
    paint: Object.freeze({
      foreground,
      background,
      emphasis: scalarPaint.emphasis,
    }),
    interaction,
  });
  const glyphs = resolvedGlyphs(theme, environment);
  const motion = compileMotionArtifact(
    mutable.motionUtilities,
    capabilities.reducedMotion,
    motionAuthoring,
  );
  return Object.freeze({
    ir,
    richPaint,
    layoutApproximations: Object.freeze(
      mutable.layout.layoutApproximations.map((evidence) =>
        Object.freeze({ ...evidence, value: cloneLength(evidence.value) }),
      ),
    ),
    style,
    glyphs,
    utilities: Object.freeze([...utilities]),
    appliedVariants: Object.freeze([...appliedVariants]),
    motion,
  });
}

function resolvedGlyphs(
  theme: ResolvedTheme,
  environment: StyleEnvironment,
): Readonly<Record<string, string>> {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(theme.glyphs).map(([name, glyph]) => [
        name,
        environment.ascii === true || theme.ascii ? glyph.ascii : glyph.unicode,
      ]),
    ) as Record<string, string>,
  );
}
