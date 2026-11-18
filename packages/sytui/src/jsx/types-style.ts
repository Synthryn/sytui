import type { ContractError, OverflowValue } from "../spec/index.ts";
import type { StyleGradient, StyleShadow } from "../spec/values.ts";
import type {
  StyleUtilityLeaf,
  StyleUtilityVariantPrefix,
  StyleTheme,
} from "../core/style-types.ts";

export type UIStyleTokenName =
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

/** A compiler-checked class list returned by the public `cx` helper. */
export type ComposedClassName = string & {
  /** Stable structural brand shared by source and packed declaration graphs. */
  readonly __sytuiComposedClassName: true;
};

/** Keep the optional strict utility-token contract finite. */
type StyleStateVariantPrefix =
  | "focus"
  | "focus-within"
  | "hover"
  | "selected"
  | "active"
  | "disabled";
type StyleCapabilityVariantPrefix =
  | "mono"
  | "ansi16"
  | "ansi256"
  | "truecolor"
  | "mouse"
  | "reduced-motion";
type StyleNamedVariantPrefix = `@${string}`;
type StyleUtilityVariantPair =
  | `${StyleStateVariantPrefix}:${StyleStateVariantPrefix}`
  | `${StyleStateVariantPrefix}:${StyleCapabilityVariantPrefix}`
  | `${StyleCapabilityVariantPrefix}:${StyleStateVariantPrefix}`;

export type StyleUtilityToken<TokenName extends string = UIStyleTokenName> =
  | StyleUtilityLeaf<TokenName>
  | `${StyleUtilityVariantPrefix}:${StyleUtilityLeaf<TokenName>}`
  | `${StyleUtilityVariantPair}:${StyleUtilityLeaf<TokenName>}`
  | `${StyleNamedVariantPrefix}:${StyleUtilityLeaf<TokenName>}`;

/** Compatibility alias for complete class-name strings. */
export type StyleClassName<
  _TokenName extends string = UIStyleTokenName,
  _AliasName extends string = never,
> = string;

type ThemeRecipeNames<Theme extends StyleTheme> = keyof NonNullable<Theme["recipes"]> & string;

/**
 * Compatibility alias for class-name strings on a literal theme.
 * Runtime compilation remains authoritative for utility and alias validation.
 */
export type StyleClassNameForTheme<_Theme extends StyleTheme> = string;

/**
 * Style metadata specialized to a literal theme's vocabulary.
 *
 * Recipe names remain checked at the authoring boundary while utility values
 * stay open for dynamic callers. Runtime compilation remains authoritative for
 * values assembled at runtime.
 */
export type UIStyleForTheme<Theme extends StyleTheme> = Omit<UIStyle, "recipe" | "utilities"> & {
  readonly recipe?: ThemeRecipeNames<Theme>;
  readonly utilities?: StyleClassNameForTheme<Theme> | readonly StyleClassNameForTheme<Theme>[];
};

export type { StyleEnvironment } from "../core/style-types.ts";
export type { StyleGradient, StyleShadow } from "../spec/values.ts";
export type { StyleTheme, ThemeGlyph } from "../core/style-types.ts";
export type UILength =
  | Readonly<{ readonly kind: "auto" }>
  | Readonly<{ readonly kind: "cells"; readonly value: number }>
  | Readonly<{ readonly kind: "percent"; readonly basisPoints: number }>
  | Readonly<{ readonly kind: "fraction"; readonly weight: number }>;

export interface UILayoutStyle {
  readonly direction?: "column" | "row";
  readonly width?: UILength;
  readonly height?: UILength;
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
  /** Flex growth weight along the parent's main axis; the default is 0. */
  readonly flexGrow?: number;
  /** Flex shrink weight; 0 keeps the item at its base size, the default is 1. */
  readonly flexShrink?: number;
  /** Flex basis along the parent's main axis; a fraction token is rejected when compiled. */
  readonly flexBasis?: UILength;
}

export interface UIPaintStyle {
  readonly foreground?: string;
  readonly background?: string;
  readonly emphasis?: readonly ("bold" | "dim" | "inverse" | "italic" | "underline")[];
  readonly border?: string;
  readonly truncate?: boolean;
  readonly radius?: number;
  readonly gradient?: StyleGradient;
  readonly shadow?: StyleShadow;
  readonly opacity?: number;
}

export interface UIInteractionStyle {
  readonly disabled?: boolean;
  readonly focusable?: boolean;
  /**
   * False keeps a focusable control out of pointer focus: a click activates it but leaves
   * focus where it was (for example on an editor), while Tab can still reach it.
   */
  readonly pointerFocus?: boolean;
  readonly pointerEvents?: "auto" | "none";
}

/** A closed typed patch consumed by the canonical core style compiler. */
export interface UIStylePatch {
  readonly layout?: UILayoutStyle;
  readonly paint?: UIPaintStyle;
  readonly interaction?: UIInteractionStyle;
  readonly glyphProfile?: "unicode" | "ascii";
}

export type UIStyleErrorCode =
  | "style-compilation-failed"
  | "style-invalid-value"
  | "style-unknown-key"
  | "style-unknown-utility";

/**
 * Identifies a rejected style authoring value without widening the style
 * contract.  The fields are safe to show in a development error boundary and
 * retain the core compiler code when the failure came from a utility.
 */
export class UIStyleInputError extends Error {
  readonly code: UIStyleErrorCode;
  readonly path: string;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;
  readonly coreCode: ContractError["code"] | null;

  constructor(input: {
    readonly code: UIStyleErrorCode;
    readonly path: string;
    readonly expected: string;
    readonly received: string;
    readonly remedy: string;
    readonly coreCode?: ContractError["code"];
  }) {
    super(
      `style ${input.path} received ${input.received}; expected ${input.expected}; ${input.remedy}`,
    );
    this.name = "UIStyleInputError";
    this.code = input.code;
    this.path = input.path;
    this.expected = input.expected;
    this.received = input.received;
    this.remedy = input.remedy;
    this.coreCode = input.coreCode ?? null;
  }
}

/**
 * Per-node style authoring. Utility strings are deliberately bounded at the
 * element boundary and are lowered with recipes, variants, and conditions by
 * the core compiler; arbitrary style keys are not part of this contract.
 */
export interface UIStyle extends UIStylePatch {
  readonly utilities?: string | readonly string[];
  readonly recipe?: string;
  readonly variant?: UIStylePatch;
  readonly conditions?: readonly string[];
}

/** Optional native-backed styles used while an element enters or exits. */
export type UILifecycleMotionPhase =
  | UIStyle
  | Readonly<{
      /** Optional wrapper for callers that keep lifecycle phase styles nested. */
      readonly style: UIStyle;
    }>;

export interface UILifecycleMotion {
  /** Style values sampled before the element's authored style on mount. */
  readonly enter?: UILifecycleMotionPhase;
  /** Style values sampled before the element is removed from the host tree. */
  readonly exit?: UILifecycleMotionPhase;
}
