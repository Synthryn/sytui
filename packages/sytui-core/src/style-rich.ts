import {
  type StyleGradient,
  type StyleOpacityCellFallback,
  type StylePaintCellFallback,
  type StyleShadow,
  type StyleShadowCellFallback,
} from "@sytui/spec";
import { resolveThemeColor, withRichAlpha } from "./style-theme.ts";

import { invalid } from "./style-validation.ts";
import type { StyleCornerRadii } from "./style-ir.ts";
import type {
  ResolvedTheme,
  StyleAttribute,
  StyleCapabilities,
  StyleEnvironment,
  StyleRichPaintIR,
} from "./style.ts";

export function richPaintForStyle(
  scalarPaint: Readonly<{
    readonly foreground: string;
    readonly background: string;
    readonly emphasis: readonly StyleAttribute[];
    readonly border: string | null;
    readonly truncate: boolean;
  }>,
  paint: Readonly<{
    readonly radius: number;
    readonly cornerRadii: StyleCornerRadii | null;
    readonly gradient: StyleGradient | null;
    readonly shadow: StyleShadow | null;
    readonly opacity: number;
    readonly fontFamily: string;
    readonly fontWeight: number;
    readonly fontSize: number;
    readonly borderWidth: number;
    readonly borderTopWidth: number;
    readonly borderRightWidth: number;
    readonly borderBottomWidth: number;
    readonly borderLeftWidth: number;
    readonly borderWidthsExplicit: boolean;
  }>,
  theme: ResolvedTheme,
  capabilities: StyleCapabilities,
  environment: StyleEnvironment,
): StyleRichPaintIR {
  const noColor = environment.noColor === true || capabilities.colorDepth === "monochrome";
  // Cell colors are opaque; rich paint keeps a literal's translucency.
  const richColor = (value: string): string =>
    noColor
      ? "default"
      : withRichAlpha(value, resolveThemeColor(value, theme, capabilities.colorDepth));
  const richPaint = Object.freeze({
    ...scalarPaint,
    borderWidth: paint.borderWidth,
    borderTopWidth: paint.borderTopWidth,
    borderRightWidth: paint.borderRightWidth,
    borderBottomWidth: paint.borderBottomWidth,
    borderLeftWidth: paint.borderLeftWidth,
    borderWidthsExplicit: paint.borderWidthsExplicit,
    radius: paint.radius,
    cornerRadii: paint.cornerRadii === null ? null : Object.freeze({ ...paint.cornerRadii }),
    gradient:
      paint.gradient === null
        ? null
        : Object.freeze({
            stops: Object.freeze(
              paint.gradient.stops.map((stop) =>
                Object.freeze({ position: stop.position, color: richColor(stop.color) }),
              ),
            ),
            ...gradientGeometry(paint.gradient),
          }),
    shadow:
      paint.shadow === null
        ? null
        : Object.freeze({
            offset: Object.freeze({ ...paint.shadow.offset }),
            blurRadius: paint.shadow.blurRadius,
            spread: paint.shadow.spread,
            color: richColor(paint.shadow.color),
            ...(paint.shadow.inset === true ? { inset: true } : {}),
          }),
    opacity: paint.opacity,
    typography: Object.freeze({
      family: paint.fontFamily,
      weight: paint.fontWeight,
      size: paint.fontSize,
    }),
  });
  return Object.freeze({ ...richPaint, cellFallback: cellFallbackForPaint(richPaint) });
}

export function cellFallbackForPaint(
  paint: Readonly<{
    readonly foreground: string;
    readonly background: string;
    readonly border: string | null;
    readonly borderWidth?: number;
    readonly borderTopWidth?: number;
    readonly borderRightWidth?: number;
    readonly borderBottomWidth?: number;
    readonly borderLeftWidth?: number;
    readonly radius: number;
    readonly gradient: StyleGradient | null;
    readonly shadow: StyleShadow | null;
    readonly opacity: number;
  }>,
): StylePaintCellFallback {
  const gradient =
    paint.gradient === null
      ? Object.freeze({ kind: "none" as const })
      : Object.freeze({ kind: "solid" as const, color: paint.background });
  const shadow: StyleShadowCellFallback =
    paint.shadow === null || paint.shadow.inset === true
      ? Object.freeze({ kind: "none" as const })
      : paint.shadow.blurRadius === 0 && paint.shadow.spread === 0
        ? Object.freeze({
            kind: "hard" as const,
            offset: Object.freeze({ ...paint.shadow.offset }),
            color: paint.shadow.color,
          })
        : Object.freeze({ kind: "none" as const });
  const alpha = Math.round(paint.opacity * 255);
  const opacity: StyleOpacityCellFallback =
    alpha === 255
      ? Object.freeze({ kind: "opaque" as const })
      : Object.freeze({ kind: "preblend" as const, value: alpha });
  return Object.freeze({
    foreground: paint.foreground,
    background: paint.background,
    border: paint.border,
    borderWidth: paint.borderWidth ?? 0,
    borderTopWidth: paint.borderTopWidth ?? paint.borderWidth ?? 0,
    borderRightWidth: paint.borderRightWidth ?? paint.borderWidth ?? 0,
    borderBottomWidth: paint.borderBottomWidth ?? paint.borderWidth ?? 0,
    borderLeftWidth: paint.borderLeftWidth ?? paint.borderWidth ?? 0,
    radius: paint.radius,
    gradient,
    shadow,
    opacity,
  });
}

/** Copy a gradient with every stop color mapped. */
export function mapGradientColors(
  value: StyleGradient | null,
  color: (value: string) => string,
): StyleGradient | null {
  if (value === null) return null;
  return Object.freeze({
    stops: Object.freeze(
      value.stops.map((stop) => Object.freeze({ ...stop, color: color(stop.color) })),
    ),
    ...gradientGeometry(value),
  });
}

export function cloneGradient(value: StyleGradient): StyleGradient {
  return Object.freeze({
    stops: Object.freeze(value.stops.map((stop) => Object.freeze({ ...stop }))),
    ...gradientGeometry(value),
  });
}

/** The gradient's direction and shape as spreadable fields, absent when unset. */
export function gradientGeometry(value: StyleGradient): Readonly<{
  direction?: NonNullable<StyleGradient["direction"]>;
  shape?: NonNullable<StyleGradient["shape"]>;
}> {
  return {
    ...(value.direction === undefined ? {} : { direction: value.direction }),
    ...(value.shape === undefined ? {} : { shape: value.shape }),
  };
}

export function cloneShadow(value: StyleShadow): StyleShadow {
  return Object.freeze({
    offset: Object.freeze({ ...value.offset }),
    blurRadius: value.blurRadius,
    spread: value.spread,
    color: value.color,
    ...(value.inset === true ? { inset: true } : {}),
  });
}

export function boundedOpacityPercent(value: string): number {
  if (!/^\d+$/u.test(value)) invalid("an opacity utility percentage from 0 through 100", value);
  const percent = Number(value);
  if (!Number.isSafeInteger(percent) || percent > 100) {
    invalid("an opacity utility percentage from 0 through 100", value);
  }
  return percent / 100;
}
