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
  expandUtilities,
  finalizeStyle,
  resolveRecipe,
} from "./style-utilities.ts";
import {
  parseStyleUtilityToken,
  styleVariantContext,
  type ParsedStyleUtility,
} from "./style-variants.ts";
import { cellFallbackForPaint } from "./style-rich.ts";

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
  | `w-${number}`
  | `h-${number}`
  | `min-w-${number}`
  | `min-h-${number}`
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
  readonly minWidth: number | null;
  readonly minHeight: number | null;
}

export interface StylePaintIR extends PaintStyle {
  readonly border: string | null;
  readonly truncate: boolean;
}

/** Rich paint extension kept beside, not inside, the legacy 0.1 IR. */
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
    readonly revision: "0.1";
  }>;
  readonly layout: StyleLayoutIR;
  readonly paint: StylePaintIR;
  readonly interaction: InteractionStyle;
  readonly glyphProfile: StyleGlyphProfile;
}

export type StyleIR = DeclaredStyleIR;

export function toDeclaredStyle(style: StyleIR): DeclaredStyle {
  return Object.freeze({
    layout: Object.freeze({
      direction: style.layout.direction,
      width: cloneLength(style.layout.width),
      height: cloneLength(style.layout.height),
      gap: style.layout.gap,
      padding: style.layout.padding,
      overflow: style.layout.overflow,
      overflowX: style.layout.overflowX,
      overflowY: style.layout.overflowY,
      scrollbarWidth: style.layout.scrollbarWidth,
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

export interface StyleCompileInput {
  readonly defaults?: AuthorStyle;
  readonly theme?: StyleTheme;
  readonly themeRecipe?: StyleRecipe;
  readonly recipe?: string;
  readonly componentVariant?: AuthorStyle;
  readonly utilities?: string | readonly string[];
  readonly style?: AuthorStyle;
  readonly state?: Partial<StyleState>;
  readonly capabilities?: Partial<StyleCapabilities>;
  readonly conditions?: readonly string[];
  readonly environment?: StyleEnvironment;
}

export interface StyleCompilation {
  readonly ir: DeclaredStyleIR;
  /** Renderer-only rich paint; `ir` remains exact DeclaredStyleIR 0.1. */
  readonly richPaint: StyleRichPaintIR;
  readonly style: DeclaredStyle;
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
  ancestors.add(value);
  let result: string;
  if (Array.isArray(value)) {
    result = `array:${value.length}[${Array.from({ length: value.length }, (_, index) =>
      Object.hasOwn(value, index) ? serializeStyleCacheValue(value[index], ancestors) : "<hole>",
    ).join(",")}]`;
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
  const utilities = expandUtilities(input.utilities, theme);
  for (const utility of orderUtilityCascade(utilities)) {
    applyUtility(mutable, utility, state, capabilities, conditions, theme, variantContext);
  }
  applyAuthorStyle(mutable, input.style, "typed style");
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

/**
 * Utility source order is a generated stylesheet concern, not class-string
 * insertion order. Keep equal-property candidates stable across equivalent
 * class lists while preserving the authored order of additive emphasis.
 */
function orderUtilityCascade(utilities: readonly string[]): readonly string[] {
  return utilities
    .map((utility, index) => ({ utility, index, parsed: parseStyleUtilityToken(utility) }))
    .toSorted((left, right) => {
      if (isAdditiveEmphasis(left.parsed) && isAdditiveEmphasis(right.parsed)) {
        return left.index - right.index;
      }
      return compareCascadeText(utilityCascadeKey(left.parsed), utilityCascadeKey(right.parsed));
    })
    .map(({ utility }) => utility);
}

function utilityCascadeKey(parsed: ParsedStyleUtility): string {
  const body = parsed.utility;
  if (isAdditiveEmphasis(parsed)) {
    return `200:${body}`;
  }
  if (body === "truncate") return `210:${body}`;
  if (body === "disabled") return `220:${body}`;
  const family =
    body === "row" || body === "col" || body === "grow"
      ? "010"
      : body.startsWith("gap-")
        ? "020"
        : body.startsWith("p-")
          ? "030"
          : body.startsWith("w-") || body.startsWith("min-w-") || body.startsWith("size-")
            ? "040"
            : body.startsWith("h-") || body.startsWith("min-h-")
              ? "050"
              : body.startsWith("overflow-")
                ? "060"
                : body.startsWith("fg-") || body.startsWith("text-")
                  ? "070"
                  : body.startsWith("bg-")
                    ? "080"
                    : body.startsWith("border-")
                      ? "090"
                      : body.startsWith("opacity-") || body.startsWith("rounded-")
                        ? "100"
                        : "190";
  return `${family}:${variantCascadeRank(parsed.variants)}:${body}:${parsed.canonical}`;
}

function isAdditiveEmphasis(parsed: ParsedStyleUtility): boolean {
  const body = parsed.utility;
  return (
    body === "bold" ||
    body === "dim" ||
    body === "inverse" ||
    body === "italic" ||
    body === "underline"
  );
}

function variantCascadeRank(variants: readonly { readonly kind: string }[]): string {
  let rank = 0;
  for (const variant of variants) {
    rank += variant.kind === "capability" ? 2 : variant.kind === "state" ? 1 : 3;
  }
  return String(rank).padStart(2, "0");
}

function compareCascadeText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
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
    : state.focus || state.focusWithin || state.hover || state.selected || state.active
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
