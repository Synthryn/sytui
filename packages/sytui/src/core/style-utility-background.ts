import type { StyleGradient } from "../spec/index.ts";

import {
  setStyleBackground,
  setStyleCssInheritBackground,
} from "./native-background-trace-private.ts";
import { StyleInputError } from "./style-validation.ts";
import { isStyleGradientDirection } from "./style-gradient-direction.ts";
import type { MutableStyle } from "./style-utilities.ts";
import {
  composeTailwindBackgroundUtilities,
  isDrawableGradientStop,
  parseTailwindBackgroundUtility,
  paintForTailwindBackground,
  type TailwindBackgroundGradient,
  type TailwindBackgroundIntent,
} from "./tailwind-backgrounds.ts";

const BACKGROUND_REMEDY =
  "replace the background with an exact terminal color or handle the diagnostic explicitly";
const GRADIENT_REMEDY =
  "use bg-gradient-to-<side> or bg-linear-<whole degrees> with opaque from-/via-/to- colors in sRGB";

function unsupported(property: string, utility: string, remedy: string): never {
  throw new StyleInputError(
    "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
    `a retained StyleIR ${property} utility`,
    utility,
    remedy,
  );
}

function isTransparent(utility: string, intent: TailwindBackgroundIntent): boolean {
  return (
    utility === "bg-transparent" &&
    intent.kind === "color" &&
    intent.color.kind === "keyword" &&
    intent.color.value === "transparent"
  );
}

function isInherit(utility: string, intent: TailwindBackgroundIntent): boolean {
  return (
    utility === "bg-inherit" &&
    intent.kind === "color" &&
    intent.color.kind === "keyword" &&
    intent.color.value === "inherit"
  );
}

/** A gradient utility the renderer can draw: sRGB interpolation, whole-degree angle. */
function drawableGradient(utility: string, intent: TailwindBackgroundGradient): void {
  if (intent.interpolation !== null) unsupported("background-gradient", utility, GRADIENT_REMEDY);
  if (
    intent.gradientKind === "linear" &&
    intent.stops.length === 0 &&
    !isStyleGradientDirection(intent.direction)
  ) {
    unsupported("background-gradient", utility, GRADIENT_REMEDY);
  }
  if (!intent.stops.every(isDrawableGradientStop)) {
    unsupported("background-gradient", utility, GRADIENT_REMEDY);
  }
}

function parsedBackground(utility: string): TailwindBackgroundIntent | null {
  const parsed = parseTailwindBackgroundUtility(utility);
  if (!parsed.ok) {
    if (parsed.kind === "unrecognized") return null;
    unsupported(parsed.diagnostic.property, utility, parsed.diagnostic.remedy);
  }
  return parsed.value;
}

export function validateTailwindBackgroundUtility(utility: string): boolean {
  const intent = parsedBackground(utility);
  if (intent === null) return false;
  if (isTransparent(utility, intent) || isInherit(utility, intent)) return true;
  if (intent.kind === "gradient") {
    drawableGradient(utility, intent);
    return true;
  }
  if (paintForTailwindBackground(intent).cellFallback.kind === "solid") return true;
  unsupported("background-color", utility, BACKGROUND_REMEDY);
}

/**
 * Apply one background utility. Gradient utilities compose in source order,
 * as Tailwind's `--tw-gradient-*` variables do: a direction utility draws
 * the gradient, and from-/via-/to- utilities set its stops.
 */
export function applyTailwindBackgroundUtility(target: MutableStyle, utility: string): boolean {
  const intent = parsedBackground(utility);
  if (intent === null) return false;
  if (isTransparent(utility, intent)) {
    setStyleBackground(target, "transparent");
    return true;
  }
  if (isInherit(utility, intent)) {
    setStyleCssInheritBackground(target);
    return true;
  }
  if (intent.kind === "gradient") {
    drawableGradient(utility, intent);
    target.gradientUtilities.push(utility);
    target.paint.gradient = composedGradient(target.gradientUtilities);
    return true;
  }
  const fallback = paintForTailwindBackground(intent).cellFallback;
  if (fallback.kind === "solid" && fallback.color !== undefined) {
    setStyleBackground(target, fallback.color);
    return true;
  }
  unsupported("background-color", utility, BACKGROUND_REMEDY);
}

/** The gradient the composed utilities draw, or none until a shape is set. */
function composedGradient(utilities: readonly string[]): StyleGradient | null {
  const shape = utilities
    .map((utility) => parseTailwindBackgroundUtility(utility))
    .findLast(
      (parsed) => parsed.ok && parsed.value.kind === "gradient" && parsed.value.stops.length === 0,
    );
  if (shape === undefined || !shape.ok || shape.value.kind !== "gradient") return null;
  const composed = composeTailwindBackgroundUtilities(utilities);
  if (!composed.ok || composed.value.kind !== "gradient") return null;
  const gradient = paintForTailwindBackground(composed.value).styleGradient;
  if (gradient === null) return null;
  if (shape.value.gradientKind === "radial") return Object.freeze({ ...gradient, shape: "radial" });
  if (!isStyleGradientDirection(shape.value.direction)) return null;
  return Object.freeze({ ...gradient, direction: shape.value.direction });
}
