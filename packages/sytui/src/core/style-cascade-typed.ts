import { type LengthValue } from "../spec/index.ts";

import { cloneLength, invalid, validateBound, validateFlexBasis } from "./style-validation.ts";
import type { MutableStyle } from "./style-utilities.ts";
import { setStyleBackground } from "./native-background-trace-private.ts";

type TypedValueHandler = (target: MutableStyle, value: unknown) => void;

const TYPED_VALUE_HANDLERS: ReadonlyMap<string, TypedValueHandler> = new Map([
  ["color", (target, value) => applyTypedColorValue(target, "color", value)],
  ["background-color", (target, value) => applyTypedColorValue(target, "background-color", value)],
  ["border-color", (target, value) => applyTypedColorValue(target, "border-color", value)],
  ["border-width", (target, value) => applyTypedBorderWidthValue(target, "border-width", value)],
  [
    "border-top-width",
    (target, value) => applyTypedBorderWidthValue(target, "border-top-width", value),
  ],
  [
    "border-right-width",
    (target, value) => applyTypedBorderWidthValue(target, "border-right-width", value),
  ],
  [
    "border-bottom-width",
    (target, value) => applyTypedBorderWidthValue(target, "border-bottom-width", value),
  ],
  [
    "border-left-width",
    (target, value) => applyTypedBorderWidthValue(target, "border-left-width", value),
  ],
  ["direction", (target, value) => applyTypedDirectionValue(target, value)],
  ["justify-content", (target, value) => applyTypedJustifyValue(target, value)],
  ["align-items", (target, value) => applyTypedAlignmentValue(target, "align-items", value)],
  ["text-align", (target, value) => applyTypedAlignmentValue(target, "text-align", value)],
  ["width", (target, value) => applyTypedLengthValue(target, "width", value)],
  ["height", (target, value) => applyTypedLengthValue(target, "height", value)],
  ["gap", (target, value) => applyTypedIntegerValue(target, "gap", value)],
  ["padding", (target, value) => applyTypedIntegerValue(target, "padding", value)],
  ["padding-top", (target, value) => applyTypedIntegerValue(target, "padding-top", value)],
  ["padding-right", (target, value) => applyTypedIntegerValue(target, "padding-right", value)],
  ["padding-bottom", (target, value) => applyTypedIntegerValue(target, "padding-bottom", value)],
  ["padding-left", (target, value) => applyTypedIntegerValue(target, "padding-left", value)],
  ["padding-inline", (target, value) => applyTypedIntegerValue(target, "padding-inline", value)],
  ["padding-block", (target, value) => applyTypedIntegerValue(target, "padding-block", value)],
  [
    "padding-inline-start",
    (target, value) => applyTypedIntegerValue(target, "padding-inline-start", value),
  ],
  [
    "padding-inline-end",
    (target, value) => applyTypedIntegerValue(target, "padding-inline-end", value),
  ],
  [
    "padding-block-start",
    (target, value) => applyTypedIntegerValue(target, "padding-block-start", value),
  ],
  [
    "padding-block-end",
    (target, value) => applyTypedIntegerValue(target, "padding-block-end", value),
  ],
  ["min-width", (target, value) => applyTypedMinValue(target, "min-width", value)],
  ["min-height", (target, value) => applyTypedMinValue(target, "min-height", value)],
  ["flex-grow", (target, value) => applyTypedFlexWeightValue(target, "flex-grow", value)],
  ["flex-shrink", (target, value) => applyTypedFlexWeightValue(target, "flex-shrink", value)],
  ["flex-basis", (target, value) => applyTypedFlexBasisValue(target, value)],
  ["overflow", (target, value) => applyTypedOverflowValue(target, "overflow", value)],
  ["overflow-x", (target, value) => applyTypedOverflowValue(target, "overflow-x", value)],
  ["overflow-y", (target, value) => applyTypedOverflowValue(target, "overflow-y", value)],
  ["scrollbar-width", (target, value) => applyTypedScrollbarWidthValue(target, value)],
  ["border-radius", (target, value) => applyTypedNumericValue(target, "border-radius", value)],
  ["opacity", (target, value) => applyTypedNumericValue(target, "opacity", value)],
  ["pointer-events", (target, value) => applyTypedPointerValue(target, value)],
]);

export function applyTypedValue(target: MutableStyle, property: string, value: unknown): void {
  const mapped = mapCssProperty(property);
  const handler = TYPED_VALUE_HANDLERS.get(mapped);
  if (handler === undefined) {
    throw new TypeError(`CSS property ${property} is not retained by StyleIR`);
  }
  handler(target, value);
}

export function isBoundedInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function mapCssProperty(property: string): string {
  if (property === "background") return "background-color";
  if (property === "border") return "border-color";
  if (property === "foreground") return "color";
  return property;
}

function applyTypedDirectionValue(target: MutableStyle, value: unknown): void {
  if (value !== "row" && value !== "column") {
    invalid("a row or column direction", valueText(value));
  }
  target.layout.direction = value;
}

function applyTypedJustifyValue(target: MutableStyle, value: unknown): void {
  if (
    value !== "start" &&
    value !== "center" &&
    value !== "end" &&
    value !== "space-between" &&
    value !== "space-around" &&
    value !== "space-evenly"
  ) {
    invalid("a terminal justify-content value", valueText(value));
  }
  target.layout.justify = value;
}

function applyTypedAlignmentValue(
  target: MutableStyle,
  property: "align-items" | "text-align",
  value: unknown,
): void {
  if (property === "text-align") {
    if (value !== "start" && value !== "center" && value !== "end") {
      invalid("a terminal text-align value", valueText(value));
    }
    target.layout.textAlign = value;
    return;
  }
  if (value !== "start" && value !== "center" && value !== "end" && value !== "stretch") {
    invalid("a terminal align-items value", valueText(value));
  }
  target.layout.align = value;
}

function applyTypedScrollbarWidthValue(target: MutableStyle, value: unknown): void {
  if (!isBoundedInteger(value)) invalid("a bounded scrollbar width", valueText(value));
  validateBound(value, "scrollbar width");
  target.layout.scrollbarWidth = value;
}

function applyTypedFlexWeightValue(
  target: MutableStyle,
  property: "flex-grow" | "flex-shrink",
  value: unknown,
): void {
  if (!isBoundedInteger(value)) invalid("a bounded flex weight", valueText(value));
  if (property === "flex-grow") target.layout.flexGrow = value;
  else target.layout.flexShrink = value;
}

function applyTypedFlexBasisValue(target: MutableStyle, value: unknown): void {
  if (!isLengthValue(value)) invalid("a style length", valueText(value));
  validateFlexBasis(value, "flex basis");
  target.layout.flexBasis = cloneLength(value);
}

function applyTypedLengthValue(
  target: MutableStyle,
  property: "width" | "height",
  value: unknown,
): void {
  if (!isLengthValue(value)) invalid("a style length", valueText(value));
  if (property === "width") target.layout.width = cloneLength(value);
  else target.layout.height = cloneLength(value);
}

function applyTypedIntegerValue(
  target: MutableStyle,
  property:
    | "gap"
    | "padding"
    | "padding-top"
    | "padding-right"
    | "padding-bottom"
    | "padding-left"
    | "padding-inline"
    | "padding-block"
    | "padding-inline-start"
    | "padding-inline-end"
    | "padding-block-start"
    | "padding-block-end",
  value: unknown,
): void {
  if (!isBoundedInteger(value)) invalid("a bounded style integer", valueText(value));
  if (property === "gap") target.layout.gap = value;
  else if (property === "padding") {
    target.layout.padding = value;
    target.layout.paddingTop = value;
    target.layout.paddingRight = value;
    target.layout.paddingBottom = value;
    target.layout.paddingLeft = value;
  } else if (property === "padding-top" || property === "padding-block-start") {
    target.layout.paddingTop = value;
  } else if (property === "padding-right" || property === "padding-inline-end") {
    target.layout.paddingRight = value;
  } else if (property === "padding-bottom" || property === "padding-block-end") {
    target.layout.paddingBottom = value;
  } else if (property === "padding-left" || property === "padding-inline-start") {
    target.layout.paddingLeft = value;
  } else if (property === "padding-inline") {
    target.layout.paddingLeft = value;
    target.layout.paddingRight = value;
  } else {
    target.layout.paddingTop = value;
    target.layout.paddingBottom = value;
  }
}

function applyTypedMinValue(
  target: MutableStyle,
  property: "min-width" | "min-height",
  value: unknown,
): void {
  if (!isBoundedInteger(value)) invalid("a bounded style integer", valueText(value));
  if (property === "min-width") target.layout.minWidth = value;
  else target.layout.minHeight = value;
}

function applyTypedNumericValue(
  target: MutableStyle,
  property: "border-radius" | "opacity",
  value: unknown,
): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    invalid("a bounded style number", valueText(value));
  }
  if (property === "border-radius") {
    if (!Number.isSafeInteger(value)) invalid("a bounded border radius", valueText(value));
    target.paint.radius = value;
  } else {
    if (value > 1) invalid("an opacity number from 0 through 1", valueText(value));
    target.paint.opacity = value;
  }
}

function applyTypedBorderWidthValue(
  target: MutableStyle,
  property:
    | "border-width"
    | "border-top-width"
    | "border-right-width"
    | "border-bottom-width"
    | "border-left-width",
  value: unknown,
): void {
  if (!isBoundedInteger(value)) invalid("a bounded border width", valueText(value));
  validateBound(value, "border width");
  target.paint.borderWidthsExplicit = true;
  if (property === "border-width") {
    target.paint.borderWidth = value;
    target.paint.borderTopWidth = value;
    target.paint.borderRightWidth = value;
    target.paint.borderBottomWidth = value;
    target.paint.borderLeftWidth = value;
  } else if (property === "border-top-width") target.paint.borderTopWidth = value;
  else if (property === "border-right-width") target.paint.borderRightWidth = value;
  else if (property === "border-bottom-width") target.paint.borderBottomWidth = value;
  else target.paint.borderLeftWidth = value;
}

function applyTypedPointerValue(target: MutableStyle, value: unknown): void {
  if (value !== "auto" && value !== "none") {
    invalid("auto or none pointer events", valueText(value));
  }
  target.interaction.pointerEvents = value;
}

function applyTypedColorValue(
  target: MutableStyle,
  property: "color" | "background-color" | "border-color",
  value: unknown,
): void {
  if (property === "border-color") {
    if (value !== null && typeof value !== "string") invalid("a border color", valueText(value));
    target.paint.border = value === null ? null : value;
  } else {
    if (typeof value !== "string") invalid("a string color", valueText(value));
    if (property === "color") target.paint.foreground = value;
    else setStyleBackground(target, value);
  }
}

function applyTypedOverflowValue(
  target: MutableStyle,
  property: "overflow" | "overflow-x" | "overflow-y",
  value: unknown,
): void {
  if (value !== "clip" && value !== "hidden" && value !== "scroll" && value !== "visible") {
    invalid("a terminal overflow value", valueText(value));
  }
  if (property === "overflow") target.layout.overflow = value;
  else if (property === "overflow-x") target.layout.overflowX = value;
  else target.layout.overflowY = value;
}

function isLengthValue(value: unknown): value is LengthValue {
  if (value === null || typeof value !== "object") return false;
  const kind = ownValue(value, "kind");
  if (kind === "auto") return true;
  if (kind === "cells" || kind === "fraction") {
    return typeof ownValue(value, kind === "cells" ? "value" : "weight") === "number";
  }
  return kind === "percent" && typeof ownValue(value, "basisPoints") === "number";
}

function valueText(value: unknown): string {
  if (value === null) return "null";
  return typeof value === "string" ? value : typeof value;
}

function ownValue(value: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}
