import type { MutableStyle } from "./style-utilities.ts";
import {
  cellLength,
  opacityValue,
  overflowValue,
  styleLength,
  terminalColor,
} from "./style-utility-arbitrary-css.ts";
import {
  ARBITRARY_UNSUPPORTED_PROPERTY_CODE,
  type ArbitraryUtilityDiagnostic,
  type ParsedArbitraryUtility,
} from "./style-utility-arbitrary-types.ts";
import { StyleInputError, invalid } from "./style-validation.ts";

export function applySupported(target: MutableStyle, parsed: ParsedArbitraryUtility): void {
  const { property, value } = parsed;
  if (property === "color" || property === "background-color" || property === "border-color") {
    const color = terminalColor(value, parsed.rawValue, property);
    if (property === "color") target.paint.foreground = color;
    else if (property === "background-color") target.paint.background = color;
    else target.paint.border = color;
    return;
  }
  if (property === "width" || property === "height") {
    const length = styleLength(value, property);
    if (property === "width") target.layout.width = length;
    else target.layout.height = length;
    return;
  }
  if (property === "min-width" || property === "min-height") {
    const cells = cellLength(value, property);
    if (property === "min-width") target.layout.minWidth = cells;
    else target.layout.minHeight = cells;
    return;
  }
  if (property === "gap" || property.startsWith("padding")) {
    const cells = cellLength(value, property);
    if (property === "gap") target.layout.gap = cells;
    else applyPaddingCells(target, property, cells);
    return;
  }
  if (property === "border-radius") {
    target.paint.radius = cellLength(value, property);
    return;
  }
  if (property === "opacity") {
    target.paint.opacity = opacityValue(value, property);
    return;
  }
  if (property === "direction") {
    if (value.kind !== "keyword" || (value.value !== "row" && value.value !== "column")) {
      invalid("a row or column direction", value.raw);
    }
    target.layout.direction = value.value;
    return;
  }
  if (property === "justify-content") {
    if (
      value.kind !== "keyword" ||
      (value.value !== "start" &&
        value.value !== "center" &&
        value.value !== "end" &&
        value.value !== "space-between" &&
        value.value !== "space-around" &&
        value.value !== "space-evenly")
    ) {
      invalid("a terminal justify-content value", parsed.rawValue);
    }
    target.layout.justify = value.value;
    return;
  }
  if (property === "align-items") {
    if (
      value.kind !== "keyword" ||
      (value.value !== "start" &&
        value.value !== "center" &&
        value.value !== "end" &&
        value.value !== "stretch")
    ) {
      invalid("a terminal align-items value", parsed.rawValue);
    }
    target.layout.align = value.value;
    return;
  }
  if (property === "overflow" || property === "overflow-x" || property === "overflow-y") {
    const overflow = overflowValue(value, property);
    if (property === "overflow") target.layout.overflow = overflow;
    else if (property === "overflow-x") target.layout.overflowX = overflow;
    else target.layout.overflowY = overflow;
    return;
  }
  if (property === "pointer-events") {
    if (value.kind !== "keyword" || (value.value !== "auto" && value.value !== "none")) {
      invalid("auto or none pointer events", value.raw);
    }
    target.interaction.pointerEvents = value.value;
    return;
  }
  throw unsupportedError(unsupportedDiagnostic(parsed));
}

function applyPaddingCells(target: MutableStyle, property: string, cells: number): void {
  if (property === "padding") {
    target.layout.padding = cells;
    target.layout.paddingTop =
      target.layout.paddingRight =
      target.layout.paddingBottom =
      target.layout.paddingLeft =
        cells;
    return;
  }
  if (property === "padding-inline") {
    target.layout.paddingLeft = target.layout.paddingRight = cells;
    return;
  }
  if (property === "padding-block") {
    target.layout.paddingTop = target.layout.paddingBottom = cells;
    return;
  }
  const edge =
    property === "padding-top"
      ? "paddingTop"
      : property === "padding-right"
        ? "paddingRight"
        : property === "padding-bottom"
          ? "paddingBottom"
          : "paddingLeft";
  target.layout[edge] = cells;
}

export function unsupportedDiagnostic(parsed: ParsedArbitraryUtility): ArbitraryUtilityDiagnostic {
  return Object.freeze({
    code: ARBITRARY_UNSUPPORTED_PROPERTY_CODE,
    kind: "unsupported" as const,
    property: parsed.property,
    utility: parsed.raw,
    reason: parsed.customProperty
      ? "CSS custom properties have no mutable StyleIR storage"
      : `the ${parsed.property} property has no typed StyleIR route`,
    remedy: "replace the arbitrary property with a typed terminal StyleIR utility",
  });
}

export function unsupportedError(diagnostic: ArbitraryUtilityDiagnostic): StyleInputError {
  return new StyleInputError(
    ARBITRARY_UNSUPPORTED_PROPERTY_CODE,
    `a typed StyleIR ${diagnostic.property} property`,
    `${diagnostic.property}: ${diagnostic.utility}; ${diagnostic.reason}`,
    diagnostic.remedy,
  );
}
