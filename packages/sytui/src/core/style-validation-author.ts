import type {
  OverflowValue,
  StyleGradient,
  StyleGradientStop,
  StyleShadow,
} from "../spec/index.ts";
import { isStyleGradientDirection } from "./style-gradient-direction.ts";
import { STYLE_CORNERS, type AuthorStyle, type StyleRecipe } from "./style-types.ts";
import { MAX_STYLE_VALUE, MAX_VARIANT_TEXT_LENGTH } from "./style-validation-constants.ts";
import {
  invalid,
  limit,
  unsafe,
  validateAttributes,
  validateBound,
  validateColorReference,
  validateFlexBasis,
  validateLength,
} from "./style-validation-primitives.ts";

export function validateVariantText(value: unknown, label: string, allowWhitespace: boolean): void {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_VARIANT_TEXT_LENGTH) {
    invalid(`a bounded ${label}`, String(value));
  }
  const text = value;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if ((code <= 0x20 && (!allowWhitespace || code !== 0x20)) || (code >= 0x7f && code <= 0x9f)) {
      invalid(`a ${label} without controls`, text);
    }
  }
}

export function validatePlainVariantRecord(value: object, label: string): void {
  const prototype = Reflect.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) invalid(`a plain ${label}`, "invalid");
}

export function validateAuthorStyle(style: AuthorStyle, label: string): void {
  if (style === null || typeof style !== "object" || Array.isArray(style)) {
    invalid("an author style object", label);
  }
  if (style.layout !== undefined) validateLayout(style.layout, label);
  if (style.paint !== undefined) validatePaint(style.paint, label);
}

function validateLayout(layout: NonNullable<AuthorStyle["layout"]>, label: string): void {
  if (layout.gap !== undefined) validateBound(layout.gap, `${label} gap`);
  if (layout.padding !== undefined) validateBound(layout.padding, `${label} padding`);
  if (layout.paddingTop !== undefined) validateBound(layout.paddingTop, `${label} paddingTop`);
  if (layout.paddingRight !== undefined)
    validateBound(layout.paddingRight, `${label} paddingRight`);
  if (layout.paddingBottom !== undefined)
    validateBound(layout.paddingBottom, `${label} paddingBottom`);
  if (layout.paddingLeft !== undefined) validateBound(layout.paddingLeft, `${label} paddingLeft`);
  if (
    layout.justify !== undefined &&
    !["start", "center", "end", "space-between", "space-around", "space-evenly"].includes(
      layout.justify,
    )
  ) {
    invalid("a terminal justify value", layout.justify);
  }
  if (layout.align !== undefined && !["start", "center", "end", "stretch"].includes(layout.align)) {
    invalid("a terminal align value", layout.align);
  }
  if (layout.textAlign !== undefined && !["start", "center", "end"].includes(layout.textAlign)) {
    invalid("a terminal text alignment value", layout.textAlign);
  }
  if (layout.minWidth !== undefined) validateBound(layout.minWidth, `${label} minWidth`);
  if (layout.minHeight !== undefined) validateBound(layout.minHeight, `${label} minHeight`);
  if (layout.flexGrow !== undefined) validateBound(layout.flexGrow, `${label} flexGrow`);
  if (layout.flexShrink !== undefined) validateBound(layout.flexShrink, `${label} flexShrink`);
  if (layout.flexBasis !== undefined) validateFlexBasis(layout.flexBasis, `${label} flexBasis`);
  if (layout.width !== undefined) validateLength(layout.width, `${label} width`);
  if (layout.height !== undefined) validateLength(layout.height, `${label} height`);
  if (layout.scrollbarWidth !== undefined) {
    validateBound(layout.scrollbarWidth, `${label} scrollbarWidth`);
  }
  if (layout.overflow !== undefined) validateOverflow(layout.overflow, `${label} overflow`);
  if (layout.overflowX !== undefined) validateOverflow(layout.overflowX, `${label} overflowX`);
  if (layout.overflowY !== undefined) validateOverflow(layout.overflowY, `${label} overflowY`);
}

function validatePaint(paint: NonNullable<AuthorStyle["paint"]>, label: string): void {
  if (paint.foreground !== undefined)
    validateColorReference(paint.foreground, `${label} foreground`);
  if (paint.background !== undefined)
    validateColorReference(paint.background, `${label} background`);
  if (paint.border !== undefined) validateColorReference(paint.border, `${label} border`);
  if (paint.borderWidth !== undefined) validateBound(paint.borderWidth, `${label} borderWidth`);
  if (paint.borderTopWidth !== undefined)
    validateBound(paint.borderTopWidth, `${label} borderTopWidth`);
  if (paint.borderRightWidth !== undefined)
    validateBound(paint.borderRightWidth, `${label} borderRightWidth`);
  if (paint.borderBottomWidth !== undefined)
    validateBound(paint.borderBottomWidth, `${label} borderBottomWidth`);
  if (paint.borderLeftWidth !== undefined)
    validateBound(paint.borderLeftWidth, `${label} borderLeftWidth`);
  if (paint.emphasis !== undefined) validateAttributes(paint.emphasis, label);
  if (paint.radius !== undefined) validateBound(paint.radius, `${label} radius`);
  if (paint.cornerRadii !== undefined) {
    for (const [corner, radius] of Object.entries(paint.cornerRadii)) {
      if (!(STYLE_CORNERS as readonly string[]).includes(corner)) {
        invalid("a corner radius key", `${label} cornerRadii.${corner}`);
      }
      if (radius !== undefined) validateBound(radius, `${label} cornerRadii.${corner}`);
    }
  }
  if (paint.gradient !== undefined) validateGradient(paint.gradient, `${label} gradient`);
  if (paint.shadow !== undefined) validateShadow(paint.shadow, `${label} shadow`);
  if (paint.opacity !== undefined) validateOpacity(paint.opacity, `${label} opacity`);
}

function validateGradient(value: StyleGradient, label: string): void {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    invalid("a gradient object", label);
  }
  validateObjectKeys(value, ["direction", "shape", "stops"], label);
  if (value.shape !== undefined && value.shape !== "linear" && value.shape !== "radial") {
    invalid("linear or radial", `${label}.shape`);
  }
  if (value.direction !== undefined && !isStyleGradientDirection(value.direction)) {
    invalid("`to <side>`, `to <corner>`, or whole degrees such as `45deg`", `${label}.direction`);
  }
  const stopsValue: unknown = value.stops;
  if (!isGradientStopArray(stopsValue)) invalid("a gradient stop array", `${label}.stops`);
  const stops = stopsValue;
  if (stops.length === 0) invalid("at least one gradient stop", `${label}.stops`);
  if (stops.length > 256) limit("gradient stop count", stops.length);
  let previous = 0;
  for (const [index, stop] of stops.entries()) {
    if (stop === null || typeof stop !== "object" || Array.isArray(stop)) {
      invalid("a gradient stop object", `${label}.stops[${index}]`);
    }
    validateObjectKeys(stop, ["color", "position"], `${label}.stops[${index}]`);
    if (!Number.isSafeInteger(stop.position) || stop.position < 0 || stop.position > 10_000) {
      invalid("a gradient stop position from 0 through 10000", `${label}.stops[${index}]`);
    }
    if (index > 0 && stop.position < previous) {
      invalid("gradient stops in non-decreasing position order", `${label}.stops[${index}]`);
    }
    validateColorReference(stop.color, `${label}.stops[${index}].color`);
    previous = stop.position;
  }
}

function isGradientStopArray(value: unknown): value is readonly StyleGradientStop[] {
  return Array.isArray(value);
}

function validateShadow(value: StyleShadow, label: string): void {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    invalid("a shadow object", label);
  }
  validateObjectKeys(value, ["blurRadius", "color", "inset", "offset", "spread"], label);
  if (value.inset !== undefined && typeof value.inset !== "boolean") {
    invalid("true or false", `${label}.inset`);
  }
  const offset = value.offset;
  if (offset === null || typeof offset !== "object" || Array.isArray(offset)) {
    invalid("a shadow offset object", `${label}.offset`);
  }
  validateObjectKeys(offset, ["x", "y"], `${label}.offset`);
  validateSignedBound(offset.x, `${label}.offset.x`);
  validateSignedBound(offset.y, `${label}.offset.y`);
  validateBound(value.blurRadius, `${label} blur radius`);
  validateBound(value.spread, `${label} spread`);
  validateColorReference(value.color, `${label} color`);
}

function validateSignedBound(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < -MAX_STYLE_VALUE || value > MAX_STYLE_VALUE) {
    unsafe(label, value);
  }
}

function validateOpacity(value: number, label: string): void {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 1 ||
    !Number.isSafeInteger(value * 1_000)
  ) {
    invalid("an opacity number from 0 through 1", `${label}=${String(value)}`);
  }
}

function validateObjectKeys(value: object, allowed: readonly string[], label: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) invalid(`supported keys for ${label}`, key);
  }
}

function validateOverflow(value: OverflowValue, label: string): void {
  if (value !== "clip" && value !== "hidden" && value !== "scroll" && value !== "visible") {
    invalid("clip, hidden, scroll, or visible overflow", `${label}=${String(value)}`);
  }
}

export function validateRecipe(recipe: StyleRecipe, label: string): void {
  if (recipe === null || typeof recipe !== "object" || Array.isArray(recipe)) {
    invalid("a style recipe object", label);
  }
  validateAuthorStyle(recipe.base ?? {}, `${label} base`);
  for (const [index, variant] of (recipe.variants ?? []).entries()) {
    validateAuthorStyle(variant.style, `${label} variant ${index}`);
  }
  for (const [index, variant] of (recipe.compoundVariants ?? []).entries()) {
    validateAuthorStyle(variant.style, `${label} compound variant ${index}`);
  }
}
