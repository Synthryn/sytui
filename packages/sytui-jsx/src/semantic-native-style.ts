import {
  resolveThemePaint,
  type CompiledDeclaredStyle,
  type StyleCompilation,
  type StyleRichPaintIR,
  type StyleTheme,
  parseStyleUtilityToken,
} from "@sytui/core";
import type { DeclaredStyle } from "@sytui/spec";

import { borderWidthsForNative } from "./style-rich.ts";
import { recordValue } from "./semantic-values.ts";
import type { SemanticNativePresentation } from "./semantic-native-source.ts";
import { UIStyleInputError } from "./types-style.ts";
import type { UIPropValue } from "./types.ts";

export type NativeBackgroundIntent = "default" | "inherit" | "transparent";
export type NativeBackgroundIntentResolver = (
  sourceStyle: UIPropValue | undefined,
  compilation: StyleCompilation,
) => NativeBackgroundIntent | undefined;

export interface NativeBackgroundIntentResolverOptions {
  readonly rejectUnresolvedConditionalBackgrounds?: boolean;
}

/** Preserve authored fill intent before semantic lowering materializes defaults. */
export function createNativeBackgroundIntentResolver(
  theme: StyleTheme,
  options: NativeBackgroundIntentResolverOptions = {},
): NativeBackgroundIntentResolver {
  const recipeBackgrounds = new Map(
    Object.entries(theme.recipes ?? {}).map(([name, recipe]) => [
      name,
      recipeBackgroundMetadata(recipe),
    ]),
  );
  const backgroundUtilities = new Set([
    "bg-default",
    "bg-inherit",
    "bg-transparent",
    ...Object.keys(theme.tokens).map((token) => `bg-${token}`),
    ...Object.keys(theme.tokenAliases ?? {}).map((token) => `bg-${token}`),
  ]);

  return (sourceStyle, compilation) => {
    const style = recordValue(sourceStyle);
    const paint = recordValue(style?.paint);
    const inlineBackground = typeof paint?.background === "string" ? paint.background : null;
    const resolvedBackground = compilation.style.paint.background;
    if (inlineBackground !== null) {
      return authorValueIntent(inlineBackground, resolvedBackground);
    }

    if (compilation.utilities.some((utility) => backgroundUtilities.has(utility))) {
      return authorValueIntent(resolvedBackground, resolvedBackground);
    }

    const variantPaint = recordValue(recordValue(style?.variant)?.paint);
    const componentVariantBackground =
      typeof variantPaint?.background === "string" ? variantPaint.background : null;
    if (componentVariantBackground !== null) {
      return authorValueIntent(componentVariantBackground, resolvedBackground);
    }

    const recipeName = typeof style?.recipe === "string" ? style.recipe : null;
    let intent: NativeBackgroundIntent | undefined;
    if (recipeName !== null) {
      const recipe = recipeBackgrounds.get(recipeName);
      if (recipe !== undefined) {
        intent =
          recipe.baseBackground === undefined
            ? undefined
            : authorValueIntent(recipe.baseBackground, resolvedBackground);
        for (const identity of compilation.appliedVariants) {
          if (recipe.ambiguousBackgrounds.has(identity)) {
            throw new UIStyleInputError({
              code: "style-compilation-failed",
              path: "style.recipe",
              expected: "unambiguous applied recipe background metadata",
              received: `${recipeName} variant identity ${identity}`,
              remedy:
                "assign unique names to every recipe variant and compound variant, or set an explicit inline style.paint.background",
            });
          }
          const background = recipe.variantBackgrounds.get(identity);
          if (background !== undefined) {
            intent = authorValueIntent(background, resolvedBackground) ?? intent;
          }
        }
      }
    }
    if (intent !== undefined) return intent;

    if (
      options.rejectUnresolvedConditionalBackgrounds === true &&
      resolvedBackground === "default"
    ) {
      const conditionalBackground = compilation.utilities.find(isConditionalBackgroundUtility);
      if (conditionalBackground !== undefined) {
        throw new UIStyleInputError({
          code: "style-compilation-failed",
          path: "style background",
          expected:
            "an unconditional background utility or compiler-resolved active background provenance",
          received: conditionalBackground,
          remedy:
            "replace the conditional background utility with an unprefixed bg-* utility or explicit style.paint.background",
        });
      }
    }
    return intent;
  };
}

interface NativeBackgroundRecipeMetadata {
  readonly baseBackground: string | undefined;
  readonly variantBackgrounds: ReadonlyMap<string, string>;
  readonly ambiguousBackgrounds: ReadonlySet<string>;
}

function recipeBackgroundMetadata(
  recipe: NonNullable<StyleTheme["recipes"]>[string],
): NativeBackgroundRecipeMetadata {
  const candidates = [
    ...(recipe.variants ?? []).map((variant, index) => ({
      identity: variant.name ?? String(index),
      background: variant.style.paint?.background,
    })),
    ...(recipe.compoundVariants ?? []).map((variant, index) => ({
      identity: variant.name ?? String(index),
      background: variant.style.paint?.background,
    })),
  ];
  const counts = new Map<string, number>();
  for (const candidate of candidates) {
    counts.set(candidate.identity, (counts.get(candidate.identity) ?? 0) + 1);
  }
  const variantBackgrounds = new Map<string, string>();
  const ambiguousBackgrounds = new Set<string>();
  for (const candidate of candidates) {
    if (typeof candidate.background !== "string") continue;
    if (counts.get(candidate.identity) === 1) {
      variantBackgrounds.set(candidate.identity, candidate.background);
    } else {
      ambiguousBackgrounds.add(candidate.identity);
    }
  }
  const baseBackground = recipe.base?.paint?.background;
  return Object.freeze({
    baseBackground: typeof baseBackground === "string" ? baseBackground : undefined,
    variantBackgrounds,
    ambiguousBackgrounds,
  });
}

function authorValueIntent(
  value: string,
  resolvedBackground: string,
): NativeBackgroundIntent | undefined {
  if (value === "inherit" || value === "transparent") return value;
  return resolvedBackground === "default" ? "default" : undefined;
}

function isConditionalBackgroundUtility(utility: string): boolean {
  if (!utility.includes(":")) return false;
  const parsed = parseStyleUtilityToken(utility);
  return parsed.variants.length > 0 && parsed.utility.startsWith("bg-");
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
  if (foreground === null || background === null) return value;
  const emphasis = emphasisValues(paint.emphasis);
  const resolvedPaint = resolveThemePaint(
    { foreground, background, emphasis },
    presentation.styleEnvironment,
    presentation.theme,
  );
  const nextPaint = Object.freeze({
    ...paint,
    foreground: resolvedPaint.foreground,
    background: resolvedPaint.background,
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
  richPaint?: StyleRichPaintIR,
  backgroundIntent?: NativeBackgroundIntent,
): UIPropValue {
  const background =
    backgroundIntent === "inherit" || backgroundIntent === "transparent"
      ? backgroundIntent
      : style.paint.background;
  const paint = {
    foreground: style.paint.foreground,
    ...(backgroundIntent !== undefined || style.paint.background !== "default"
      ? { background }
      : {}),
    emphasis: Object.freeze([...style.paint.emphasis]),
    ...(richPaint === undefined
      ? {}
      : {
          ...(richPaint.border === null ? {} : { border: richPaint.border }),
          ...borderWidthsForNative(richPaint),
          truncate: richPaint.truncate,
          radius: richPaint.radius,
          opacity: richPaint.opacity,
          ...(richPaint.gradient === null
            ? {}
            : { gradient: gradientForNative(richPaint.gradient) }),
          ...(richPaint.shadow === null ? {} : { shadow: shadowForNative(richPaint.shadow) }),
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

function gradientForNative(value: StyleRichPaintIR["gradient"]): UIPropValue {
  if (value === null) return null;
  return Object.freeze({
    stops: Object.freeze(
      value.stops.map((stop) => Object.freeze({ color: stop.color, position: stop.position })),
    ),
  });
}

function shadowForNative(value: NonNullable<StyleRichPaintIR["shadow"]>): UIPropValue {
  return Object.freeze({
    blurRadius: value.blurRadius,
    color: value.color,
    offset: Object.freeze({ x: value.offset.x, y: value.offset.y }),
    spread: value.spread,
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
