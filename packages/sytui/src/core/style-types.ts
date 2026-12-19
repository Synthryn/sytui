import type { LengthValue, OverflowValue, StyleGradient, StyleShadow } from "../spec/index.ts";

const STYLE_ATTRIBUTES = ["bold", "dim", "inverse", "italic", "underline"] as const;

/** Corner keys in clockwise order from the top-left. */
export const STYLE_CORNERS = ["topLeft", "topRight", "bottomRight", "bottomLeft"] as const;

type StyleGlyphProfile = "unicode" | "ascii";

type StyleCornerRadii = Readonly<{
  topLeft?: number;
  topRight?: number;
  bottomRight?: number;
  bottomLeft?: number;
}>;

export type StyleAttribute = (typeof STYLE_ATTRIBUTES)[number];
type ThemeMode = "adaptive" | "dark" | "light";
export type ColorDepth = "monochrome" | "ansi16" | "ansi256" | "truecolor";
/** Bounded values carried by ARIA/data and relationship variant evidence. */
type StyleVariantAttribute = string | boolean | number;
type StyleVariantAttributes = Readonly<Record<string, StyleVariantAttribute>>;

/** State and attributes observed on a related group or peer node. */
interface StyleVariantRelationship {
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
type StyleBorderUtility =
  | "border"
  | `border-${0 | 1 | 2 | 4 | 8}`
  | `border-${"x" | "y" | "t" | "r" | "b" | "l"}`
  | `border-${"x" | "y" | "t" | "r" | "b" | "l"}-${0 | 1 | 2 | 4 | 8}`;

export type StyleUtilityLeaf<TokenName extends string = string> =
  | "row"
  | "col"
  | "flex-row"
  | "flex-col"
  | "grow"
  | "grow-0"
  | `grow-${number}`
  | "shrink"
  | "shrink-0"
  | `shrink-${number}`
  | "basis-auto"
  | `basis-${number}`
  | `gap-${number}`
  | `p-${number}`
  | `px-${number}`
  | `py-${number}`
  | `pt-${number}`
  | `pr-${number}`
  | `pb-${number}`
  | `pl-${number}`
  | `pbs-${number}`
  | `pbe-${number}`
  | `w-${number}`
  | `h-${number}`
  | "w-full"
  | "h-full"
  | `min-w-${number}`
  | `min-h-${number}`
  | "justify-start"
  | "justify-center"
  | "justify-end"
  | "justify-between"
  | "justify-around"
  | "justify-evenly"
  | "justify-stretch"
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
  | "rounded"
  | "rounded-none"
  | "rounded-sm"
  | "rounded-md"
  | "rounded-lg"
  | "rounded-xl"
  | "rounded-2xl"
  | "rounded-3xl"
  | "rounded-full"
  | `rounded-${number}`
  | "overflow-clip"
  | "overflow-hidden"
  | "overflow-scroll"
  | "overflow-visible"
  | StyleAttribute
  | "truncate"
  | "disabled"
  | StyleBorderUtility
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

interface StyleLayoutPatch {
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
  /** Flex growth weight; absent keeps the engine default of 0. */
  readonly flexGrow?: number;
  /** Flex shrink weight; 0 keeps the item at its base size, absent keeps the default of 1. */
  readonly flexShrink?: number;
  /** Flex basis along the parent's main axis; `auto` uses the item's own size, fractions are rejected. */
  readonly flexBasis?: LengthValue;
}

interface StylePaintPatch {
  readonly foreground?: string;
  readonly background?: string;
  readonly emphasis?: readonly StyleAttribute[];
  readonly border?: string;
  /** Uniform terminal-cell border width. */
  readonly borderWidth?: number;
  /** Physical terminal-cell border widths. */
  readonly borderTopWidth?: number;
  readonly borderRightWidth?: number;
  readonly borderBottomWidth?: number;
  readonly borderLeftWidth?: number;
  readonly truncate?: boolean;
  /** Uniform rounded-corner radius in logical pixels (a sixteenth of the cell height). */
  readonly radius?: number;
  /** Per-corner radius overrides in logical pixels; absent corners keep `radius`. */
  readonly cornerRadii?: StyleCornerRadii;
  /** Placement-independent linear gradient intent. */
  readonly gradient?: StyleGradient;
  /** Bounded drop-shadow intent. */
  readonly shadow?: StyleShadow;
  /** Normalized local opacity in the inclusive range 0..1. */
  readonly opacity?: number;
}

interface StyleInteractionPatch {
  readonly disabled?: boolean;
  readonly focusable?: boolean;
  readonly pointerEvents?: "auto" | "none";
}

export interface AuthorStyle {
  readonly layout?: StyleLayoutPatch;
  readonly paint?: StylePaintPatch;
  readonly interaction?: StyleInteractionPatch;
  /** `ascii` draws borders, corners and the truncation marker with ASCII; inherited by descendants. */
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

interface StyleCapabilities {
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
  /** Draw every engine glyph (borders, corners, truncation marker) with ASCII only. */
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

interface StylePredicate {
  readonly state?: Readonly<Partial<StyleState>>;
  readonly capabilities?: Readonly<Partial<StyleCapabilities>>;
  readonly conditions?: readonly string[];
}

interface StyleVariant {
  readonly name?: string;
  readonly when: StylePredicate;
  readonly style: AuthorStyle;
}

interface StyleCompoundVariant {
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

interface ThemeBranch {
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
