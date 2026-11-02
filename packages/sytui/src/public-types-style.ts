/** A bounded pair of Unicode and ASCII terminal representations for one glyph. */
export interface SytuiThemeGlyph {
  readonly unicode: string;
  readonly ascii: string;
}

export type SytuiStyleAttribute = "bold" | "dim" | "inverse" | "italic" | "underline";
export type SytuiColorDepth = "monochrome" | "ansi16" | "ansi256" | "truecolor";
export type SytuiThemeMode = "adaptive" | "dark" | "light";
export type SytuiStyleLength =
  | Readonly<{ readonly kind: "auto" }>
  | Readonly<{ readonly kind: "cells"; readonly value: number }>
  | Readonly<{ readonly kind: "percent"; readonly basisPoints: number }>
  | Readonly<{ readonly kind: "fraction"; readonly weight: number }>;

export interface SytuiAuthorStyle {
  readonly layout?: Readonly<{
    readonly direction?: "column" | "row";
    readonly width?: SytuiStyleLength;
    readonly height?: SytuiStyleLength;
    readonly gap?: number;
    readonly padding?: number;
    readonly overflow?: "clip" | "hidden" | "scroll" | "visible";
    readonly overflowX?: "clip" | "hidden" | "scroll" | "visible";
    readonly overflowY?: "clip" | "hidden" | "scroll" | "visible";
    readonly scrollbarWidth?: number;
    readonly minWidth?: number;
    readonly minHeight?: number;
  }>;
  readonly paint?: Readonly<{
    readonly foreground?: string;
    readonly background?: string;
    readonly emphasis?: readonly SytuiStyleAttribute[];
    readonly border?: string;
    readonly truncate?: boolean;
  }>;
  readonly interaction?: Readonly<{
    readonly disabled?: boolean;
    readonly focusable?: boolean;
    /**
     * False keeps a focusable control out of pointer focus: a click activates it but leaves
     * focus where it was (for example on an editor), while Tab can still reach it.
     */
    readonly pointerFocus?: boolean;
    readonly pointerEvents?: "auto" | "none";
  }>;
  readonly glyphProfile?: "unicode" | "ascii";
}

export interface SytuiStylePredicate {
  readonly state?: Readonly<{
    readonly focus?: boolean;
    readonly focusWithin?: boolean;
    readonly hover?: boolean;
    readonly selected?: boolean;
    readonly active?: boolean;
    readonly disabled?: boolean;
  }>;
  readonly capabilities?: Readonly<{
    readonly colorDepth?: SytuiColorDepth;
    readonly mouse?: boolean;
    readonly reducedMotion?: boolean;
  }>;
  readonly conditions?: readonly string[];
}

export interface SytuiStyleVariant {
  readonly name?: string;
  readonly when: SytuiStylePredicate;
  readonly style: SytuiAuthorStyle;
}

export interface SytuiStyleRecipe {
  readonly base?: SytuiAuthorStyle;
  readonly variants?: readonly SytuiStyleVariant[];
  readonly compoundVariants?: readonly SytuiStyleVariant[];
}

export interface SytuiThemeBranch {
  readonly tokens?: Readonly<Record<string, string>>;
  readonly glyphs?: Readonly<Record<string, SytuiThemeGlyph>>;
}

/** Declarative theme data accepted by the public facade. */
export interface SytuiTheme {
  readonly id: string;
  readonly mode: SytuiThemeMode;
  readonly colorDepth: SytuiColorDepth;
  readonly tokens: Readonly<Record<string, string>>;
  readonly tokenAliases?: Readonly<Record<string, string>>;
  readonly utilityAliases?: Readonly<Record<string, string>>;
  readonly glyphs: Readonly<Record<string, SytuiThemeGlyph>>;
  readonly branches?: Readonly<{
    readonly dark?: SytuiThemeBranch;
    readonly light?: SytuiThemeBranch;
  }>;
  readonly recipes?: Readonly<Record<string, SytuiStyleRecipe>>;
}

/** Built-in semantic token names used by the Tailwind-like utility vocabulary. */
export type SytuiStyleTokenName =
  | "default"
  | "canvas"
  | "surface"
  | "raised"
  | "text"
  | "muted"
  | "heading"
  | "accent"
  | "focus"
  | "selection"
  | "border"
  | "success"
  | "warning"
  | "danger";
/** Style capabilities and terminal preferences applied to rendered frames. */
export interface StyleEnvironment {
  readonly colorScheme?: "dark" | "light";
  readonly colorDepth?: SytuiColorDepth;
  readonly mouse?: boolean;
  readonly reducedMotion?: boolean;
  readonly noColor?: boolean;
  readonly ascii?: boolean;
}
