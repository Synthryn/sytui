import {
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

import { cloneLength } from "./style-validation.ts";
import type { MotionAuthoringNativeAdapter, MotionCompilation } from "./motion-authoring.ts";
import type { StyleTheme } from "./style.ts";

export type StyleGlyphProfile = "unicode" | "ascii";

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

/**
 * Per-corner radius overrides in logical pixels; an absent corner keeps the
 * uniform `radius`.
 */
export type StyleCornerRadii = Readonly<{
  topLeft?: number;
  topRight?: number;
  bottomRight?: number;
  bottomLeft?: number;
}>;

/** Corner keys in clockwise order from the top-left. */
export const STYLE_CORNERS = ["topLeft", "topRight", "bottomRight", "bottomLeft"] as const;

/**
 * Authored typography. Weight is the CSS 100-900 scale; size is an integral
 * multiple of the terminal cell. Cells degrade weight >= 600 to bold and render
 * family and size at 1x in the reserved box.
 */
export interface StyleTypographyIR {
  readonly family: string;
  readonly weight: number;
  readonly size: number;
}

/** Initial typography: sans family, normal weight, 1x cell size. */
export const STYLE_DEFAULT_TYPOGRAPHY: StyleTypographyIR = Object.freeze({
  family: "sans",
  weight: 400,
  size: 1,
});

/** Rich paint extension kept beside, not inside, the versioned scalar IR. */
export interface StyleRichPaintIR extends StylePaintIR {
  /** Uniform terminal-cell border width. */
  readonly borderWidth: number;
  /** Physical terminal-cell border widths after utility cascade. */
  readonly borderTopWidth: number;
  readonly borderRightWidth: number;
  readonly borderBottomWidth: number;
  readonly borderLeftWidth: number;
  readonly borderWidthsExplicit: boolean;
  readonly radius: number;
  readonly cornerRadii: StyleCornerRadii | null;
  readonly gradient: StyleGradient | null;
  readonly shadow: StyleShadow | null;
  readonly opacity: number;
  readonly typography: StyleTypographyIR;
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
  /** Rust-owned motion artifact, when a native motion adapter was supplied. */
  readonly motion: MotionCompilation | null;
}

export interface StyleCompilerOptions {
  readonly maxCacheEntries?: number;
  readonly theme?: StyleTheme;
  /** Rust-owned motion admission for transition and bounded animation classes. */
  readonly motionAuthoring?: MotionAuthoringNativeAdapter;
}
