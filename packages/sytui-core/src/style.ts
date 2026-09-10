import {
  contractSuccess,
  type ContractResult,
  type DeclaredStyle,
  type InteractionStyle,
  type LayoutStyle,
  type LengthValue,
  type OverflowValue,
  type PaintStyle,
  type StyleGradient,
  type StylePaintCellFallback,
  type StyleShadow,
} from "@sytui/spec";

import { DEFAULT_THEME, lowerTerminalColor, resolveTheme } from "./style-theme.ts";
import { styleDiagnosticFailureFromError } from "./style-diagnostics.ts";
import {
  cloneLength,
  invalid,
  isSupportedTerminalColor,
  validateBound,
  validateCompileInput,
  validateCapabilities,
} from "./style-validation.ts";

import {
  applyAuthorStyle,
  applyUtility,
  applyVariants,
  createMutableStyle,
  expandUtilityGroups,
  finalizeStyle,
  resolveRecipe,
  validateUtilitySources,
} from "./style-utilities.ts";
import { styleVariantContext } from "./style-variants.ts";
import { orderStyleUtilities } from "./style-utility-order.ts";
import { cellFallbackForPaint } from "./style-rich.ts";
import {
  applyStyleCompileCascade,
  type MatchedStylesheetRuleInput,
  type StylesheetSource,
} from "./style-cascade-integration.ts";

const MAX_CACHE_ENTRIES = 1024;
const STYLE_ATTRIBUTES = ["bold", "dim", "inverse", "italic", "underline"] as const;

export {
  DARK_THEME,
  DEFAULT_THEME_PROFILE_HASH,
  LIGHT_THEME,
  resolveGlyph,
  resolveStyleEnvironment,
  resolveThemeGlyphText,
  resolveThemePaint,
  resolveTheme,
  resolvedThemeProfileHash,
} from "./style-theme.ts";
export { DEFAULT_THEME } from "./style-theme.ts";
export type { ResolvedStyleEnvironment } from "./style-theme.ts";
export {
  assessStyleContrast,
  DEFAULT_STYLE_CONTRAST_RATIO,
  styleContrastRatio,
} from "./style-contrast.ts";
export type { StyleContrastResult } from "./style-contrast.ts";

export type StyleAttribute = (typeof STYLE_ATTRIBUTES)[number];
export type ThemeMode = "adaptive" | "dark" | "light";
export type ColorDepth = "monochrome" | "ansi16" | "ansi256" | "truecolor";
export type StyleGlyphProfile = "unicode" | "ascii";
export type { StyleGradient, StylePaintCellFallback, StyleShadow } from "@sytui/spec";

/** Bounded values carried by ARIA/data and relationship variant evidence. */
export type StyleVariantAttribute = string | boolean | number;
export type StyleVariantAttributes = Readonly<Record<string, StyleVariantAttribute>>;

/** State and attributes observed on a related group or peer node. */
export interface StyleVariantRelationship {
  readonly state?: Readonly<Record<string, boolean>>;
  readonly aria?: StyleVariantAttributes;
  readonly data?: StyleVariantAttributes;
  /** Selector witnesses retained by the relationship index. */
  readonly selectors?: readonly string[];
}

/**
 * The closed, structural part of the Tailwind-like utility vocabulary.
 *
 * Token names and numeric values remain template literals because themes own
 * their names and the runtime boundary enforces the terminal-cell bounds.
 * Keeping the shape here gives editor completion without pretending that a
 * type can validate a caller's custom theme or numeric range.
 */
export type StyleUtilityLeaf<TokenName extends string = string> =
  | "row"
  | "col"
  | "grow"
  | `gap-${number}`
  | `p-${number}`
  | `px-${number}`
  | `py-${number}`
  | `pt-${number}`
  | `pr-${number}`
  | `pb-${number}`
  | `pl-${number}`
  | `w-${number}`
  | `h-${number}`
  | `min-w-${number}`
  | `min-h-${number}`
  | "justify-start"
  | "justify-center"
  | "justify-end"
  | "justify-between"
  | "justify-around"
  | "justify-evenly"
  | "items-start"
  | "items-center"
  | "items-end"
  | "items-stretch"
  | "font-bold"
  | "text-left"
  | "text-center"
  | "text-right"
  | "text-start"
  | "text-end"
  | `opacity-${number}`
  | `rounded-${number}`
  | "overflow-clip"
  | "overflow-hidden"
  | "overflow-scroll"
  | "overflow-visible"
  | StyleAttribute
  | "truncate"
  | "disabled"
  | `fg-${StyleUtilityName<TokenName>}`
  /** Tailwind-compatible semantic text colour alias. */
  | `text-${StyleUtilityName<TokenName>}`
  | `bg-${StyleUtilityName<TokenName>}`
  | `border-${StyleUtilityName<TokenName>}`;

export type StyleUtilityVariantPrefix =
  | "sm"
  | "md"
  | "lg"
  | "xl"
  | "2xl"
  | `min-${string}`
  | `max-${string}`
  | `min-[${string}]`
  | `max-[${string}]`
  | "dark"
  | "rtl"
  | "ltr"
  | "motion-safe"
  | "motion-reduce"
  | "focus"
  | "focus-visible"
  | "focus-within"
  /** Pointer hover is an explicit committed state; it never implies focus. */
  | "hover"
  | "selected"
  | "active"
  | "disabled"
  | "enabled"
  | "checked"
  | "indeterminate"
  | "open"
  | "optional"
  | "user-valid"
  | "user-invalid"
  | "inert"
  | "group-hover"
  | "group-focus"
  | `group-${string}`
  | "peer-hover"
  | "peer-focus"
  | `peer-${string}`
  | "before"
  | "after"
  | "placeholder"
  | "marker"
  | "file"
  | "selection"
  | "first-letter"
  | "first-line"
  | "backdrop"
  | "has-checked"
  | `has-${string}`
  | `aria-${string}`
  | `data-${string}`
  | `supports-[${string}]`
  | `has-[${string}]`
  | `not-${string}`
  | `nth-${string}`
  | `nth-last-${string}`
  | `nth-of-type-${string}`
  | `nth-last-of-type-${string}`
  | `in-${string}`
  | "*"
  | "**"
  | "any-pointer-coarse"
  | "any-pointer-fine"
  | "any-pointer-none"
  | "contrast-less"
  | "contrast-more"
  | "forced-colors"
  | "inverted-colors"
  | "landscape"
  | "noscript"
  | "orientation"
  | "pointer-coarse"
  | "pointer-fine"
  | "pointer-none"
  | "portrait"
  | "prefers-color-scheme"
  | "prefers-contrast"
  | "prefers-reduced-motion"
  | "print"
  | "scripting"
  | "starting"
  | `[${string}]`
  | "mono"
  | "ansi16"
  | "ansi256"
  | "truecolor"
  | "mouse"
  | "reduced-motion"
  | `@${string}`;

/** Utility separators are structural; a colon cannot be part of a name. */
type StyleUtilityName<Name extends string> = Name extends `${string}:${string}` ? never : Name;

/** A bounded type-level approximation of one utility body. */
type StyleUtilityBody<TokenName extends string, AliasName extends string> =
  | StyleUtilityLeaf<TokenName>
  | StyleUtilityName<AliasName>;

/**
 * Prefixes are intentionally capped at two authoring segments. Runtime
 * expansion remains bounded and accepts longer chains for dynamic callers;
 * static callers keep a useful vocabulary without multiplying every theme
 * token by an unbounded template-literal union.
 */
type StyleUtilityWithVariants<Body extends string> =
  | Body
  | `${StyleUtilityVariantPrefix}:${Body}`
  | `${StyleUtilityVariantPrefix}:${StyleUtilityVariantPrefix}:${Body}`;

/**
 * A bounded type-level approximation of composable utility prefixes.
 *
 * Runtime parsing accepts longer chains, but keeping authoring types to two
 * prefixes avoids multiplying custom theme token unions into an unusable
 * template-literal type. Dynamic chains remain valid through the string
 * compile boundary. The second generic admits aliases declared by a theme;
 * token aliases remain part of `TokenName` because they are used in the
 * `fg-*`, `bg-*`, and `border-*` utility leaves.
 */
export type StyleUtility<
  TokenName extends string = string,
  UtilityAliasName extends string = never,
> = StyleUtilityWithVariants<StyleUtilityBody<TokenName, UtilityAliasName>>;

export interface StyleLayoutPatch {
  readonly direction?: "column" | "row";
  readonly width?: LengthValue;
  readonly height?: LengthValue;
  readonly gap?: number;
  readonly padding?: number;
  readonly paddingTop?: number;
  readonly paddingRight?: number;
  readonly paddingBottom?: number;
  readonly paddingLeft?: number;
  readonly justify?: "start" | "center" | "end" | "space-between" | "space-around" | "space-evenly";
  readonly align?: "start" | "center" | "end" | "stretch";
  readonly textAlign?: "start" | "center" | "end";
  readonly overflow?: OverflowValue;
  readonly overflowX?: OverflowValue;
  readonly overflowY?: OverflowValue;
  readonly scrollbarWidth?: number;
  readonly minWidth?: number;
  readonly minHeight?: number;
}

export interface StylePaintPatch {
  readonly foreground?: string;
  readonly background?: string;
  readonly emphasis?: readonly StyleAttribute[];
  readonly border?: string;
  readonly truncate?: boolean;
  /** Uniform rounded-corner radius in terminal-cell units. */
  readonly radius?: number;
  /** Placement-independent linear gradient intent. */
  readonly gradient?: StyleGradient;
  /** Bounded drop-shadow intent. */
  readonly shadow?: StyleShadow;
  /** Normalized local opacity in the inclusive range 0..1. */
  readonly opacity?: number;
}

export interface StyleInteractionPatch {
  readonly disabled?: boolean;
  readonly focusable?: boolean;
  readonly pointerEvents?: "auto" | "none";
}

export interface AuthorStyle {
  readonly layout?: StyleLayoutPatch;
  readonly paint?: StylePaintPatch;
  readonly interaction?: StyleInteractionPatch;
  readonly glyphProfile?: StyleGlyphProfile;
}

export interface StyleState {
  readonly focus: boolean;
  readonly focusWithin: boolean;
  /** True only while the pointer is over this node in the committed frame. */
  readonly hover?: boolean;
  readonly selected: boolean;
  readonly active: boolean;
  readonly disabled: boolean;
  readonly focusVisible?: boolean;
  readonly visited?: boolean;
  readonly target?: boolean;
  readonly first?: boolean;
  readonly last?: boolean;
  readonly only?: boolean;
  readonly odd?: boolean;
  readonly even?: boolean;
  readonly firstOfType?: boolean;
  readonly lastOfType?: boolean;
  readonly onlyOfType?: boolean;
  readonly empty?: boolean;
  readonly enabled?: boolean;
  readonly checked?: boolean;
  readonly indeterminate?: boolean;
  readonly default?: boolean;
  readonly required?: boolean;
  readonly valid?: boolean;
  readonly invalid?: boolean;
  readonly inRange?: boolean;
  readonly outOfRange?: boolean;
  readonly placeholderShown?: boolean;
  readonly autofill?: boolean;
  readonly readOnly?: boolean;
  readonly open?: boolean;
  readonly optional?: boolean;
  readonly userValid?: boolean;
  readonly userInvalid?: boolean;
  readonly inert?: boolean;
  readonly group?: StyleVariantRelationship;
  readonly peer?: StyleVariantRelationship;
  readonly has?: readonly string[];
  readonly aria?: StyleVariantAttributes;
  readonly data?: StyleVariantAttributes;
}

export interface StyleCapabilities {
  readonly colorDepth: ColorDepth;
  readonly mouse: boolean;
  readonly reducedMotion: boolean;
}

export interface StyleEnvironment {
  readonly colorScheme?: "dark" | "light";
  readonly colorDepth?: ColorDepth;
  readonly mouse?: boolean;
  readonly reducedMotion?: boolean;
  readonly noColor?: boolean;
  readonly ascii?: boolean;
  readonly direction?: "ltr" | "rtl";
  readonly viewportWidth?: number;
  readonly viewportHeight?: number;
  readonly containerWidth?: number;
  readonly containerHeight?: number;
  readonly viewport?: Readonly<{ readonly width: number; readonly height?: number }>;
  readonly container?: Readonly<{
    readonly width: number;
    readonly height?: number;
    readonly name?: string;
  }>;
  readonly supports?: readonly string[];
  readonly arbitrary?: readonly string[];
  readonly breakpoints?: Readonly<Record<string, number>>;
  readonly containerBreakpoints?: Readonly<Record<string, number>>;
}

export interface StylePredicate {
  readonly state?: Readonly<Partial<StyleState>>;
  readonly capabilities?: Readonly<Partial<StyleCapabilities>>;
  readonly conditions?: readonly string[];
}

export interface StyleVariant {
  readonly name?: string;
  readonly when: StylePredicate;
  readonly style: AuthorStyle;
}

export interface StyleCompoundVariant {
  readonly name?: string;
  readonly when: StylePredicate;
  readonly style: AuthorStyle;
}

export interface StyleRecipe {
  readonly base?: AuthorStyle;
  readonly variants?: readonly StyleVariant[];
  readonly compoundVariants?: readonly StyleCompoundVariant[];
}

export interface ThemeGlyph {
  readonly unicode: string;
  readonly ascii: string;
}

export interface ThemeBranch {
  readonly tokens?: Readonly<Record<string, string>>;
  readonly glyphs?: Readonly<Record<string, ThemeGlyph>>;
}

export interface StyleTheme {
  readonly id: string;
  readonly mode: ThemeMode;
  readonly colorDepth: ColorDepth;
  readonly tokens: Readonly<Record<string, string>>;
  readonly tokenAliases?: Readonly<Record<string, string>>;
  readonly utilityAliases?: Readonly<Record<string, string>>;
  readonly glyphs: Readonly<Record<string, ThemeGlyph>>;
  readonly branches?: Readonly<{
    readonly dark?: ThemeBranch;
    readonly light?: ThemeBranch;
  }>;
  readonly recipes?: Readonly<Record<string, StyleRecipe>>;
}

export interface ResolvedTheme {
  readonly id: string;
  readonly mode: "dark" | "light";
  readonly colorDepth: ColorDepth;
  readonly noColor: boolean;
  readonly ascii: boolean;
  readonly tokens: Readonly<Record<string, string>>;
  readonly tokenAliases: Readonly<Record<string, string>>;
  readonly utilityAliases: Readonly<Record<string, string>>;
  readonly glyphs: Readonly<Record<string, ThemeGlyph>>;
  readonly recipes: Readonly<Record<string, StyleRecipe>>;
}

export interface StyleLayoutIR extends LayoutStyle {
  readonly justify: "start" | "center" | "end" | "space-between" | "space-around" | "space-evenly";
  readonly align: "start" | "center" | "end" | "stretch";
  /** Inline text alignment retained by the terminal text lowerer. */
  readonly textAlign: "start" | "center" | "end";
  /** Physical cell insets retained beside the legacy uniform padding value. */
  readonly paddingTop: number;
  readonly paddingRight: number;
  readonly paddingBottom: number;
  readonly paddingLeft: number;
  readonly minWidth: number | null;
  readonly minHeight: number | null;
}

/** Explicit evidence for a layout value approximated from a non-cell unit. */
export interface StyleLayoutApproximationEvidence {
  readonly property: "width" | "height";
  readonly utility: string;
  readonly requested: string;
  readonly value: LengthValue;
}

export interface StylePaintIR extends PaintStyle {
  readonly border: string | null;
  readonly truncate: boolean;
}

/** Rich paint extension kept beside, not inside, the versioned scalar IR. */
export interface StyleRichPaintIR extends StylePaintIR {
  readonly radius: number;
  readonly gradient: StyleGradient | null;
  readonly shadow: StyleShadow | null;
  readonly opacity: number;
  readonly cellFallback: StylePaintCellFallback;
}

export interface DeclaredStyleIR {
  readonly spec: Readonly<{
    readonly contractId: "DeclaredStyleIR";
    readonly revision: "0.4";
  }>;
  readonly layout: StyleLayoutIR;
  readonly paint: StylePaintIR;
  readonly interaction: InteractionStyle;
  readonly glyphProfile: StyleGlyphProfile;
}

/** Explicit immutable layout shape retained for DeclaredStyleIR revision 0.3. */
export interface StyleLayoutIR03 {
  readonly direction: "column" | "row";
  readonly width: LengthValue;
  readonly height: LengthValue;
  readonly gap: number;
  readonly padding: number;
  readonly justify: "start" | "center" | "end" | "space-between" | "space-around" | "space-evenly";
  readonly align: "start" | "center" | "end" | "stretch";
  readonly paddingTop: number;
  readonly paddingRight: number;
  readonly paddingBottom: number;
  readonly paddingLeft: number;
  readonly overflow: OverflowValue;
  readonly overflowX: OverflowValue;
  readonly overflowY: OverflowValue;
  readonly scrollbarWidth: number;
  readonly minWidth: number | null;
  readonly minHeight: number | null;
}

/** Immutable historical shape retained for DeclaredStyleIR revision 0.3. */
export interface DeclaredStyleIR03 {
  readonly spec: Readonly<{
    readonly contractId: "DeclaredStyleIR";
    readonly revision: "0.3";
  }>;
  readonly layout: StyleLayoutIR03;
  readonly paint: StylePaintIR;
  readonly interaction: InteractionStyle;
  readonly glyphProfile: StyleGlyphProfile;
}

export type StyleIR = DeclaredStyleIR;

/** Public style projection with exact physical cell padding retained. */
export type CompiledDeclaredStyle = Omit<DeclaredStyle, "layout"> & {
  readonly layout: StyleLayoutIR;
};

export function toDeclaredStyle(style: StyleIR): CompiledDeclaredStyle {
  return Object.freeze({
    layout: Object.freeze({
      direction: style.layout.direction,
      width: cloneLength(style.layout.width),
      height: cloneLength(style.layout.height),
      gap: style.layout.gap,
      padding: style.layout.padding,
      justify: style.layout.justify,
      align: style.layout.align,
      textAlign: style.layout.textAlign,
      paddingTop: style.layout.paddingTop,
      paddingRight: style.layout.paddingRight,
      paddingBottom: style.layout.paddingBottom,
      paddingLeft: style.layout.paddingLeft,
      overflow: style.layout.overflow,
      overflowX: style.layout.overflowX,
      overflowY: style.layout.overflowY,
      scrollbarWidth: style.layout.scrollbarWidth,
      minWidth: style.layout.minWidth,
      minHeight: style.layout.minHeight,
    }),
    paint: Object.freeze({
      foreground: style.paint.foreground,
      background: style.paint.background,
      emphasis: Object.freeze([...style.paint.emphasis]),
    }),
    interaction: Object.freeze({
      disabled: style.interaction.disabled,
      focusable: style.interaction.focusable,
      pointerEvents: style.interaction.pointerEvents,
    }),
  });
}

/** Project the current IR into the immutable historical 0.3 shape. */
export function toDeclaredStyleIR03(style: StyleIR): DeclaredStyleIR03 {
  return Object.freeze({
    spec: Object.freeze({ contractId: "DeclaredStyleIR", revision: "0.3" }),
    layout: Object.freeze({
      direction: style.layout.direction,
      width: cloneLength(style.layout.width),
      height: cloneLength(style.layout.height),
      gap: style.layout.gap,
      padding: style.layout.padding,
      justify: style.layout.justify,
      align: style.layout.align,
      paddingTop: style.layout.paddingTop,
      paddingRight: style.layout.paddingRight,
      paddingBottom: style.layout.paddingBottom,
      paddingLeft: style.layout.paddingLeft,
      overflow: style.layout.overflow,
      overflowX: style.layout.overflowX,
      overflowY: style.layout.overflowY,
      scrollbarWidth: style.layout.scrollbarWidth,
      minWidth: style.layout.minWidth,
      minHeight: style.layout.minHeight,
    }),
    paint: Object.freeze({
      foreground: style.paint.foreground,
      background: style.paint.background,
      emphasis: Object.freeze([...style.paint.emphasis]),
      border: style.paint.border,
      truncate: style.paint.truncate,
    }),
    interaction: Object.freeze({
      disabled: style.interaction.disabled,
      focusable: style.interaction.focusable,
      pointerEvents: style.interaction.pointerEvents,
    }),
    glyphProfile: style.glyphProfile,
  });
}

export interface StyleCompileInput {
  readonly defaults?: AuthorStyle;
  readonly theme?: StyleTheme;
  readonly themeRecipe?: StyleRecipe;
  readonly recipe?: string;
  readonly componentVariant?: AuthorStyle;
  /** JSX className utilities are a distinct source layer from style.utilities. */
  readonly classUtilities?: string | readonly string[];
  /** Compatibility spelling for callers compiling a complete JSX-like input. */
  readonly className?: string;
  readonly utilities?: string | readonly string[];
  /** Ordered utility sources; later groups win equal-property ties. */
  readonly utilityGroups?: readonly (string | readonly string[])[];
  readonly style?: AuthorStyle;
  readonly state?: Partial<StyleState>;
  readonly capabilities?: Partial<StyleCapabilities>;
  readonly conditions?: readonly string[];
  readonly environment?: StyleEnvironment;
  /** Parsed or source CSS; selectors must be supplied as matched rule inputs. */
  readonly stylesheet?: StylesheetSource;
  readonly matchedStylesheetRules?: readonly MatchedStylesheetRuleInput[];
  readonly stylesheetRules?: readonly MatchedStylesheetRuleInput[];
  readonly matchedRules?: readonly MatchedStylesheetRuleInput[];
  readonly conditionEvidence?: readonly {
    readonly kind: "media" | "container" | "supports";
    readonly prelude: string;
    readonly status: "active" | "inactive" | "unsupported";
  }[];
  /** CSS declaration text or a serialized JSON style snapshot. */
  readonly inlineCss?: string;
  readonly inlineDeclarations?: string;
}

export interface StyleCompilation {
  readonly ir: DeclaredStyleIR;
  /** Renderer-only rich paint; `ir` remains exact DeclaredStyleIR 0.4. */
  readonly richPaint: StyleRichPaintIR;
  /** Retained evidence for cell approximations applied during compilation. */
  readonly layoutApproximations: readonly StyleLayoutApproximationEvidence[];
  readonly style: CompiledDeclaredStyle;
  readonly glyphs: Readonly<Record<string, string>>;
  readonly utilities: readonly string[];
  readonly appliedVariants: readonly string[];
}

export interface StyleCompilerOptions {
  readonly maxCacheEntries?: number;
  readonly theme?: StyleTheme;
}

export function compileStyle(input: StyleCompileInput): ContractResult<StyleCompilation> {
  return new StyleCompiler().compile(input);
}

export function createStyleCompiler(options: StyleCompilerOptions = {}): StyleCompiler {
  return new StyleCompiler(options);
}

export class StyleCompiler {
  readonly #maxCacheEntries: number;
  readonly #defaultTheme: StyleTheme;
  readonly #cache = new Map<string, StyleCompilation>();

  constructor(options: StyleCompilerOptions = {}) {
    const maxCacheEntries = options.maxCacheEntries ?? MAX_CACHE_ENTRIES;
    validateBound(maxCacheEntries, "style cache entries");
    if (maxCacheEntries < 1) invalid("at least one style cache entry", String(maxCacheEntries));
    this.#maxCacheEntries = maxCacheEntries;
    this.#defaultTheme = options.theme ?? DEFAULT_THEME;
  }

  compile(input: StyleCompileInput): ContractResult<StyleCompilation> {
    try {
      validateCompileInput(input);
      validateUtilitySources(input);
      // Include the configured default theme in the key.  StyleTheme is a
      // readonly authoring contract, but JavaScript callers can still mutate
      // an object passed to the constructor; a stale cached compilation would
      // otherwise make a custom theme appear nondeterministic.
      const cacheInput =
        input.theme === undefined ? { ...input, theme: this.#defaultTheme } : input;
      const key = styleCacheKey(cacheInput);
      const cached = this.#cache.get(key);
      if (cached !== undefined) return contractSuccess(cached);
      const result = compileUncached({ ...input, theme: input.theme ?? this.#defaultTheme });
      if (!result.ok) return result;
      if (this.#cache.size >= this.#maxCacheEntries) {
        const first = this.#cache.keys().next().value;
        if (first !== undefined) this.#cache.delete(first);
      }
      this.#cache.set(key, result.value);
      return result;
    } catch (cause: unknown) {
      return styleDiagnosticFailureFromError(cause);
    }
  }

  get cacheSize(): number {
    return this.#cache.size;
  }

  clear(): void {
    this.#cache.clear();
  }
}

function styleCacheKey(value: unknown): string {
  return serializeStyleCacheValue(value, new WeakSet<object>());
}

function serializeStyleCacheValue(value: unknown, ancestors: WeakSet<object>): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  switch (typeof value) {
    case "string":
      return `string:${JSON.stringify(value)}`;
    case "boolean":
      return value ? "boolean:true" : "boolean:false";
    case "number":
      if (Number.isNaN(value)) return "number:NaN";
      if (Object.is(value, -0)) return "number:-0";
      if (value === Number.POSITIVE_INFINITY) return "number:+Infinity";
      if (value === Number.NEGATIVE_INFINITY) return "number:-Infinity";
      return `number:${String(value)}`;
    case "bigint":
      return `bigint:${String(value)}`;
    case "object":
      break;
    case "undefined":
      return "undefined";
    case "function":
    case "symbol":
      invalid("a serializable style input", typeof value);
  }
  if (ancestors.has(value)) invalid("an acyclic style input", "cycle");
  if (
    Reflect.get(value, "kind") === "stylesheet" &&
    typeof Reflect.get(value, "source") === "string"
  ) {
    return `stylesheet:${JSON.stringify(Reflect.get(value, "source"))}`;
  }
  ancestors.add(value);
  let result: string;
  if (Array.isArray(value)) {
    result = `array:${value.length}[${Array.from({ length: value.length }, (_, index) =>
      Object.hasOwn(value, index) ? serializeStyleCacheValue(value[index], ancestors) : "<hole>",
    ).join(",")}]`;
  } else if (ArrayBuffer.isView(value)) {
    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    result = `view:${value.constructor.name}:${Array.from(bytes).join(",")}`;
  } else {
    const prototype = Reflect.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      invalid("a plain serializable style input", Object.prototype.toString.call(value));
    }
    const entries = Object.keys(value).toSorted();
    result = `object:{${entries
      .map(
        (key) =>
          `${JSON.stringify(key)}:${serializeStyleCacheValue(Reflect.get(value, key), ancestors)}`,
      )
      .join(",")}}`;
  }
  ancestors.delete(value);
  return result;
}

function compileUncached(input: StyleCompileInput): ContractResult<StyleCompilation> {
  const environment = input.environment ?? {};
  const resolvedThemeResult = resolveTheme(input.theme ?? DEFAULT_THEME, environment);
  if (!resolvedThemeResult.ok) return styleDiagnosticFailureFromError(resolvedThemeResult.error);
  const theme = resolvedThemeResult.value;
  const state = createStyleState(input.state);
  const capabilities: StyleCapabilities = {
    colorDepth: theme.noColor
      ? "monochrome"
      : (input.capabilities?.colorDepth ?? environment.colorDepth ?? theme.colorDepth),
    mouse: input.capabilities?.mouse ?? environment.mouse ?? false,
    reducedMotion: input.capabilities?.reducedMotion ?? environment.reducedMotion ?? false,
  };
  validateCapabilities(capabilities);
  const conditions = new Set<string>();
  for (const condition of input.conditions ?? []) conditions.add(condition);
  const variantContext = styleVariantContext(
    state,
    capabilities,
    { ...environment, colorScheme: theme.mode },
    conditions,
  );
  const mutable = createMutableStyle();
  const appliedVariants: string[] = [];
  applyAuthorStyle(mutable, input.defaults, "defaults");
  const recipe = resolveRecipe(input, theme);
  if (recipe !== undefined) {
    applyAuthorStyle(mutable, recipe.base, "theme recipe");
    applyVariants(mutable, recipe.variants ?? [], state, capabilities, conditions, appliedVariants);
    applyVariants(
      mutable,
      recipe.compoundVariants ?? [],
      state,
      capabilities,
      conditions,
      appliedVariants,
    );
  }
  applyAuthorStyle(mutable, input.componentVariant, "component variant");
  const utilitySources =
    input.utilityGroups ??
    [input.classUtilities ?? input.className, input.utilities].filter(
      (source): source is string | readonly string[] => source !== undefined,
    );
  const expandedUtilities = expandUtilityGroups(utilitySources, theme);
  const utilities = expandedUtilities.map(({ utility }) => utility);
  const utilityGroups = new Map<number, string[]>();
  for (const { utility, group } of expandedUtilities) {
    const values = utilityGroups.get(group) ?? [];
    values.push(utility);
    utilityGroups.set(group, values);
  }
  for (const group of utilityGroups.values()) {
    for (const utility of orderStyleUtilities(group, {}, variantContext)) {
      applyUtility(mutable, utility, state, capabilities, conditions, theme, variantContext);
    }
  }
  // Keep rich and legacy structured style fields on their existing path. The
  // integration pass below adds their scalar declarations to the cascade so
  // external CSS cannot accidentally bypass inline precedence.
  applyAuthorStyle(mutable, input.style, "typed style");
  applyStyleCompileCascade(mutable, input);
  const compilation = finalizeStyle(
    mutable,
    theme,
    capabilities,
    environment,
    utilities,
    appliedVariants,
  );
  const cued = addMonochromeStateCue(compilation, state, capabilities, environment);
  const lowered = lowerCompilationColors(cued, capabilities, environment);
  return contractSuccess(
    Object.freeze({
      ...lowered,
      style: toDeclaredStyle(lowered.ir),
    }),
  );
}

function createStyleState(input: Partial<StyleState> | undefined): StyleState {
  return {
    focus: input?.focus ?? false,
    focusWithin: input?.focusWithin ?? false,
    hover: input?.hover ?? false,
    selected: input?.selected ?? false,
    active: input?.active ?? false,
    disabled: input?.disabled ?? false,
    ...input,
    enabled: input?.enabled ?? !input?.disabled,
  };
}

/** Preserve a state distinction when colour is unavailable. */
function addMonochromeStateCue(
  compilation: StyleCompilation,
  state: StyleState,
  capabilities: StyleCapabilities,
  environment: StyleEnvironment,
): StyleCompilation {
  if (environment.noColor !== true && capabilities.colorDepth !== "monochrome") {
    return compilation;
  }
  const cue = state.disabled
    ? "dim"
    : state.focus || state.hover || state.selected || state.active
      ? "inverse"
      : undefined;
  if (cue === undefined) return compilation;
  if (compilation.ir.paint.emphasis.includes(cue)) return compilation;
  const emphasis: readonly StyleAttribute[] = Object.freeze([
    ...compilation.ir.paint.emphasis,
    cue,
  ]);
  const paint = Object.freeze({ ...compilation.ir.paint, emphasis });
  const richPaint = Object.freeze({ ...compilation.richPaint, emphasis });
  const ir = Object.freeze({ ...compilation.ir, paint });
  const style = Object.freeze({
    ...compilation.style,
    paint: Object.freeze({ ...compilation.style.paint, emphasis }),
  });
  return Object.freeze({ ...compilation, ir, richPaint, style });
}

function lowerCompilationColors(
  compilation: StyleCompilation,
  capabilities: StyleCapabilities,
  environment: StyleEnvironment,
): StyleCompilation {
  const noColor = environment.noColor === true || capabilities.colorDepth === "monochrome";
  const lower = (value: string): string => {
    if (noColor) return "default";
    return isSupportedTerminalColor(value)
      ? lowerTerminalColor(value, capabilities.colorDepth)
      : value;
  };
  const paint = Object.freeze({
    ...compilation.ir.paint,
    foreground: lower(compilation.ir.paint.foreground),
    background: lower(compilation.ir.paint.background),
    border: compilation.ir.paint.border === null ? null : lower(compilation.ir.paint.border),
  });
  const richPaint = Object.freeze({
    ...compilation.richPaint,
    foreground: lower(compilation.richPaint.foreground),
    background: lower(compilation.richPaint.background),
    border: compilation.richPaint.border === null ? null : lower(compilation.richPaint.border),
    gradient:
      compilation.richPaint.gradient === null
        ? null
        : Object.freeze({
            stops: Object.freeze(
              compilation.richPaint.gradient.stops.map((stop) =>
                Object.freeze({ ...stop, color: lower(stop.color) }),
              ),
            ),
          }),
    shadow:
      compilation.richPaint.shadow === null
        ? null
        : Object.freeze({
            ...compilation.richPaint.shadow,
            color: lower(compilation.richPaint.shadow.color),
            offset: Object.freeze({ ...compilation.richPaint.shadow.offset }),
          }),
  });
  const richPaintWithFallback = Object.freeze({
    ...richPaint,
    cellFallback: cellFallbackForPaint(richPaint),
  });
  return Object.freeze({
    ...compilation,
    ir: Object.freeze({ ...compilation.ir, paint }),
    richPaint: richPaintWithFallback,
  });
}
