import type { MutableStyle } from "./style-utilities.ts";
import { setStyleBackground } from "./native-background-trace-private.ts";
import {
  cellLength,
  opacityValue,
  overflowValue,
  styleLength,
  terminalColor,
} from "./style-utility-arbitrary-css.ts";
import {
  ARBITRARY_UNSUPPORTED_PROPERTY_CODE,
  type ArbitraryStyleProperty,
  type ArbitraryUtilityDiagnostic,
  type ParsedArbitraryUtility,
  isSupportedProperty,
} from "./style-utility-arbitrary-types.ts";
import { StyleInputError, invalid } from "./style-validation.ts";

type ArbitraryPropertyApplier = (target: MutableStyle, parsed: ParsedArbitraryUtility) => void;

const PROPERTY_APPLIERS = Object.freeze({
  color: (target, parsed) => applyColor(target, parsed, "foreground"),
  "background-color": (target, parsed) => applyColor(target, parsed, "background"),
  "border-color": (target, parsed) => applyColor(target, parsed, "border"),
  width: (target, parsed) => applyLength(target, parsed, "width"),
  height: (target, parsed) => applyLength(target, parsed, "height"),
  "min-width": (target, parsed) => applyCells(target, parsed, "minWidth"),
  "min-height": (target, parsed) => applyCells(target, parsed, "minHeight"),
  gap: (target, parsed) => {
    target.layout.gap = cellLength(parsed.value, parsed.property);
  },
  padding: (target, parsed) => applyPadding(target, parsed),
  "padding-top": (target, parsed) => applyPadding(target, parsed),
  "padding-right": (target, parsed) => applyPadding(target, parsed),
  "padding-bottom": (target, parsed) => applyPadding(target, parsed),
  "padding-left": (target, parsed) => applyPadding(target, parsed),
  "padding-inline": (target, parsed) => applyPadding(target, parsed),
  "padding-block": (target, parsed) => applyPadding(target, parsed),
  "border-radius": (target, parsed) => {
    target.paint.radius = cellLength(parsed.value, parsed.property);
  },
  opacity: (target, parsed) => {
    target.paint.opacity = opacityValue(parsed.value, parsed.property);
  },
  direction: (target, parsed) => applyDirection(target, parsed),
  "justify-content": (target, parsed) => applyJustify(target, parsed),
  "align-items": (target, parsed) => applyAlign(target, parsed),
  overflow: (target, parsed) => applyOverflow(target, parsed, "overflow"),
  "overflow-x": (target, parsed) => applyOverflow(target, parsed, "overflowX"),
  "overflow-y": (target, parsed) => applyOverflow(target, parsed, "overflowY"),
  "pointer-events": (target, parsed) => applyPointerEvents(target, parsed),
} satisfies Readonly<Record<ArbitraryStyleProperty, ArbitraryPropertyApplier>>);

export function applySupported(target: MutableStyle, parsed: ParsedArbitraryUtility): void {
  const apply = isSupportedProperty(parsed.property)
    ? PROPERTY_APPLIERS[parsed.property]
    : undefined;
  if (apply === undefined) throw unsupportedError(unsupportedDiagnostic(parsed));
  apply(target, parsed);
}

function applyColor(
  target: MutableStyle,
  parsed: ParsedArbitraryUtility,
  destination: "foreground" | "background" | "border",
): void {
  const color = terminalColor(parsed.value, parsed.rawValue, parsed.property);
  if (destination === "background") setStyleBackground(target, color);
  else target.paint[destination] = color;
}

function applyLength(
  target: MutableStyle,
  parsed: ParsedArbitraryUtility,
  destination: "width" | "height",
): void {
  target.layout[destination] = styleLength(parsed.value, parsed.property);
}

function applyCells(
  target: MutableStyle,
  parsed: ParsedArbitraryUtility,
  destination: "minWidth" | "minHeight",
): void {
  target.layout[destination] = cellLength(parsed.value, parsed.property);
}

function applyPadding(target: MutableStyle, parsed: ParsedArbitraryUtility): void {
  applyPaddingCells(target, parsed.property, cellLength(parsed.value, parsed.property));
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

function applyDirection(target: MutableStyle, parsed: ParsedArbitraryUtility): void {
  const { value } = parsed;
  if (value.kind !== "keyword" || (value.value !== "row" && value.value !== "column")) {
    invalid("a row or column direction", value.raw);
  }
  target.layout.direction = value.value;
}

function applyJustify(target: MutableStyle, parsed: ParsedArbitraryUtility): void {
  const { value } = parsed;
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
}

function applyAlign(target: MutableStyle, parsed: ParsedArbitraryUtility): void {
  const { value } = parsed;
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
}

function applyOverflow(
  target: MutableStyle,
  parsed: ParsedArbitraryUtility,
  destination: "overflow" | "overflowX" | "overflowY",
): void {
  target.layout[destination] = overflowValue(parsed.value, parsed.property);
}

function applyPointerEvents(target: MutableStyle, parsed: ParsedArbitraryUtility): void {
  const { value } = parsed;
  if (value.kind !== "keyword" || (value.value !== "auto" && value.value !== "none")) {
    invalid("auto or none pointer events", value.raw);
  }
  target.interaction.pointerEvents = value.value;
}

export function unsupportedDiagnostic(parsed: ParsedArbitraryUtility): ArbitraryUtilityDiagnostic {
  if (parsed.important && !parsed.customProperty && isSupportedProperty(parsed.property)) {
    return unsupportedImportantDiagnostic(parsed.property, parsed.raw);
  }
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

export function unsupportedImportantDiagnostic(
  property: string,
  utility: string,
): ArbitraryUtilityDiagnostic {
  return Object.freeze({
    code: ARBITRARY_UNSUPPORTED_PROPERTY_CODE,
    kind: "unsupported" as const,
    property,
    utility,
    reason: "arbitrary important modifiers have no retained StyleIR cascade priority",
    remedy:
      "remove the important modifier or express priority through a supported CSS cascade declaration",
  });
}

export function unsupportedError(diagnostic: ArbitraryUtilityDiagnostic): StyleInputError {
  return new StyleInputError(
    ARBITRARY_UNSUPPORTED_PROPERTY_CODE,
    diagnostic.reason.startsWith("arbitrary important modifiers")
      ? "an arbitrary utility without an important modifier"
      : `a typed StyleIR ${diagnostic.property} property`,
    `${diagnostic.property}: ${diagnostic.utility}; ${diagnostic.reason}`,
    diagnostic.remedy,
  );
}
