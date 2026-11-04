import {
  resolveThemeColor,
  resolveThemePaint,
  type CompiledDeclaredStyle,
  type StyleCompilation,
  type StylePaintIR,
} from "@sytui/core";
import {
  CSS_INHERIT_BACKGROUND,
  nativeBackgroundTraceFor,
} from "@sytui/core/_private/native-background-trace";
import type { DeclaredStyle } from "@sytui/spec";

import { borderWidthsForNative } from "./style-rich.ts";
import { recordValue } from "./semantic-values.ts";
import type { SemanticNativePresentation } from "./semantic-native-source.ts";
import { UIStyleInputError } from "./types-style.ts";
import type { UIPropValue } from "./types.ts";

/**
 * `inherit` and `transparent` are the legacy low-level markers; `css-inherit` is CSS
 * `background-color: inherit`, resolved against the parent's computed background at paint.
 */
export type NativeBackgroundIntent = "default" | "inherit" | "transparent" | "css-inherit";
export type NativeBackgroundIntentResolver = (
  sourceStyle: UIPropValue | undefined,
  compilation: StyleCompilation,
) => NativeBackgroundIntent | undefined;

/** Preserve the compiler's effective background write before profile defaults materialize. */
export function createNativeBackgroundIntentResolver(): NativeBackgroundIntentResolver {
  return (sourceStyle, compilation) => {
    const style = recordValue(sourceStyle);
    const paint = recordValue(style?.paint);
    const inlineBackground = typeof paint?.background === "string" ? paint.background : null;
    const resolvedBackground = compilation.style.paint.background;
    const trace = nativeBackgroundTraceFor(compilation);
    if (trace === undefined) {
      if (inlineBackground !== null) return authorValueIntent(inlineBackground, resolvedBackground);
      if (resolvedBackground !== "default") return undefined;
      throw new UIStyleInputError({
        code: "style-compilation-failed",
        path: "style background",
        expected: "background provenance from the bundled core StyleCompiler",
        received: "a foreign or cloned style compilation",
        remedy:
          "compile through the bundled core StyleCompiler or provide explicit style.paint.background",
      });
    }
    if (trace === null) return undefined;
    return authorValueIntent(trace, resolvedBackground);
  };
}

function authorValueIntent(
  value: string,
  resolvedBackground: string,
): NativeBackgroundIntent | undefined {
  if (value === "inherit" || value === "transparent" || value === CSS_INHERIT_BACKGROUND) {
    return value;
  }
  return resolvedBackground === "default" ? "default" : undefined;
}

export function lowerNativeStyle(
  value: UIPropValue | undefined,
  presentation: SemanticNativePresentation,
): UIPropValue | undefined {
  const source = recordValue(value);
  const paint = recordValue(source?.paint);
  if (source === null || paint === null) return value;
  const foreground = typeof paint.foreground === "string" ? paint.foreground : null;
  const background = typeof paint.background === "string" ? paint.background : null;
  const border = typeof paint.border === "string" ? paint.border : null;
  const backgroundIntent =
    background === "inherit" ||
    background === "transparent" ||
    background === CSS_INHERIT_BACKGROUND
      ? background
      : null;
  if (foreground === null && background === null && border === null) return value;
  const emphasis = emphasisValues(paint.emphasis);
  const resolvedPaint = resolveThemePaint(
    {
      foreground: foreground ?? "default",
      background: backgroundIntent === null ? (background ?? "default") : "default",
      emphasis,
    },
    presentation.styleEnvironment,
    presentation.theme,
  );
  // Border colors are theme tokens too; leaving them unresolved makes the
  // native renderer reject them.
  const resolvedBorder =
    border === null || border === "inherit" || border === "transparent"
      ? border
      : presentation.styleEnvironment.noColor
        ? "default"
        : resolveThemeColor(border, presentation.theme, presentation.styleEnvironment.colorDepth);
  const nextPaint = Object.freeze({
    ...paint,
    ...(foreground === null ? {} : { foreground: resolvedPaint.foreground }),
    ...(background === null ? {} : { background: backgroundIntent ?? resolvedPaint.background }),
    ...(resolvedBorder === null ? {} : { border: resolvedBorder }),
  });
  return Object.freeze({ ...source, paint: nextPaint });
}

/** Keep renderer-only padding edges out of the public scene contract. */
export function sceneStyleFor(style: CompiledDeclaredStyle): DeclaredStyle {
  return Object.freeze({
    layout: Object.freeze({
      direction: style.layout.direction,
      width: style.layout.width,
      height: style.layout.height,
      gap: style.layout.gap,
      padding: style.layout.padding,
      overflow: style.layout.overflow,
      overflowX: style.layout.overflowX,
      overflowY: style.layout.overflowY,
      scrollbarWidth: style.layout.scrollbarWidth,
    }),
    paint: style.paint,
    interaction: style.interaction,
  });
}

export function styleForNative(
  style: CompiledDeclaredStyle,
  paintIr?: StylePaintIR,
  backgroundIntent?: NativeBackgroundIntent,
): UIPropValue {
  const background =
    backgroundIntent === "inherit" ||
    backgroundIntent === "transparent" ||
    backgroundIntent === "css-inherit"
      ? backgroundIntent
      : style.paint.background;
  const paint = {
    foreground: style.paint.foreground,
    ...(backgroundIntent !== undefined || style.paint.background !== "default"
      ? { background }
      : {}),
    emphasis: Object.freeze([...style.paint.emphasis]),
    ...(paintIr === undefined
      ? {}
      : {
          ...(paintIr.border === null ? {} : { border: paintIr.border }),
          ...borderWidthsForNative(paintIr),
          truncate: paintIr.truncate,
          radius: paintIr.radius,
          ...(paintIr.cornerRadii === null ? {} : { cornerRadii: paintIr.cornerRadii }),
          opacity: paintIr.opacity,
          ...(paintIr.gradient === null ? {} : { gradient: gradientForNative(paintIr.gradient) }),
          ...(paintIr.shadow === null ? {} : { shadow: shadowForNative(paintIr.shadow) }),
        }),
  };
  return Object.freeze({
    layout: Object.freeze({
      direction: style.layout.direction,
      width: lengthForNative(style.layout.width),
      height: lengthForNative(style.layout.height),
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
      ...(style.layout.minWidth === null ? {} : { minWidth: style.layout.minWidth }),
      ...(style.layout.minHeight === null ? {} : { minHeight: style.layout.minHeight }),
      ...(style.layout.flexGrow === null ? {} : { flexGrow: style.layout.flexGrow }),
      ...(style.layout.flexShrink === null ? {} : { flexShrink: style.layout.flexShrink }),
      ...(style.layout.flexBasis === null
        ? {}
        : { flexBasis: lengthForNative(style.layout.flexBasis) }),
    }),
    paint: Object.freeze(paint),
    interaction: Object.freeze({
      disabled: style.interaction.disabled,
      focusable: style.interaction.focusable,
      pointerEvents: style.interaction.pointerEvents,
    }),
  });
}

function emphasisValues(value: UIPropValue | undefined): DeclaredStyle["paint"]["emphasis"] {
  if (!Array.isArray(value)) return Object.freeze([]);
  const emphasis: DeclaredStyle["paint"]["emphasis"][number][] = [];
  for (const item of value) {
    if (
      typeof item === "string" &&
      (item === "bold" ||
        item === "dim" ||
        item === "inverse" ||
        item === "italic" ||
        item === "underline")
    ) {
      emphasis.push(item);
    }
  }
  return Object.freeze(emphasis);
}

function gradientForNative(value: StylePaintIR["gradient"]): UIPropValue {
  if (value === null) return null;
  return Object.freeze({
    stops: Object.freeze(
      value.stops.map((stop) => Object.freeze({ color: stop.color, position: stop.position })),
    ),
    ...(value.direction === undefined ? {} : { direction: value.direction }),
    ...(value.shape === undefined ? {} : { shape: value.shape }),
  });
}

function shadowForNative(value: NonNullable<StylePaintIR["shadow"]>): UIPropValue {
  return Object.freeze({
    blurRadius: value.blurRadius,
    color: value.color,
    offset: Object.freeze({ x: value.offset.x, y: value.offset.y }),
    spread: value.spread,
    ...(value.inset === true ? { inset: true } : {}),
  });
}

function lengthForNative(value: DeclaredStyle["layout"]["width"]): UIPropValue {
  switch (value.kind) {
    case "auto":
      return Object.freeze({ kind: "auto" });
    case "cells":
      return Object.freeze({ kind: "cells", value: value.value });
    case "percent":
      return Object.freeze({ kind: "percent", basisPoints: value.basisPoints });
    case "fraction":
      return Object.freeze({ kind: "fraction", weight: value.weight });
  }
}
