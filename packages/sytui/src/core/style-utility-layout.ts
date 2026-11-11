import type { LengthValue } from "../spec/index.ts";

import type { ResolvedTheme } from "./style.ts";
import type { MutableStyle } from "./style-utilities.ts";
import { invalid } from "./style-validation.ts";
import { boundedUtilityNumber, utilityValue } from "./style-utility-values.ts";

export function validateLayoutUtility(utility: string, _theme: ResolvedTheme): boolean {
  if (
    utility === "row" ||
    utility === "col" ||
    utility === "flex-row" ||
    utility === "flex-col" ||
    utility === "grow"
  ) {
    return true;
  }
  if (parseAlignmentUtility(utility) !== undefined) return true;
  if (parseFlexItemUtility(utility) !== undefined) return true;
  const gap = utilityValue(utility, "gap");
  if (gap !== undefined) {
    boundedUtilityNumber(gap, "gap");
    return true;
  }
  const padding = utilityValue(utility, "p");
  if (padding !== undefined) {
    boundedUtilityNumber(padding, "padding");
    return true;
  }
  const width = utilityValue(utility, "w");
  if (width !== undefined) {
    boundedUtilityNumber(width, "width");
    return true;
  }
  const height = utilityValue(utility, "h");
  if (height !== undefined) {
    boundedUtilityNumber(height, "height");
    return true;
  }
  const minimumWidth = utilityValue(utility, "min-w");
  if (minimumWidth !== undefined) {
    boundedUtilityNumber(minimumWidth, "minimum width");
    return true;
  }
  const minimumHeight = utilityValue(utility, "min-h");
  if (minimumHeight !== undefined) {
    boundedUtilityNumber(minimumHeight, "minimum height");
    return true;
  }
  const overflow = utilityValue(utility, "overflow");
  if (overflow !== undefined) {
    if (
      overflow !== "clip" &&
      overflow !== "hidden" &&
      overflow !== "scroll" &&
      overflow !== "visible"
    ) {
      invalid("clip, hidden, scroll, or visible overflow", overflow);
    }
    return true;
  }
  return false;
}

export function applyLayoutUtility(target: MutableStyle, utility: string): boolean {
  if (utility === "row" || utility === "col" || utility === "flex-row" || utility === "flex-col") {
    target.layout.direction = utility === "row" || utility === "flex-row" ? "row" : "column";
    return true;
  }
  if (utility === "grow") {
    target.grow = true;
    target.layout.flexGrow = null;
    return true;
  }
  const flexItem = parseFlexItemUtility(utility);
  if (flexItem !== undefined) {
    if (flexItem.property === "grow") {
      target.grow = false;
      target.layout.flexGrow = flexItem.value;
    } else if (flexItem.property === "shrink") {
      target.layout.flexShrink = flexItem.value;
    } else {
      target.layout.flexBasis = flexItem.value;
    }
    return true;
  }
  const alignment = parseAlignmentUtility(utility);
  if (alignment !== undefined) {
    if (alignment.property === "justify") target.layout.justify = alignment.value;
    else target.layout.align = alignment.value;
    return true;
  }
  const gap = utilityValue(utility, "gap");
  if (gap !== undefined) {
    target.layout.gap = boundedUtilityNumber(gap, "gap");
    return true;
  }
  const padding = utilityValue(utility, "p");
  if (padding !== undefined) {
    target.layout.padding = boundedUtilityNumber(padding, "padding");
    return true;
  }
  const width = utilityValue(utility, "w");
  if (width !== undefined) {
    target.layout.width = Object.freeze({
      kind: "cells",
      value: boundedUtilityNumber(width, "width"),
    });
    return true;
  }
  const height = utilityValue(utility, "h");
  if (height !== undefined) {
    target.layout.height = Object.freeze({
      kind: "cells",
      value: boundedUtilityNumber(height, "height"),
    });
    return true;
  }
  const minimumWidth = utilityValue(utility, "min-w");
  if (minimumWidth !== undefined) {
    target.layout.minWidth = boundedUtilityNumber(minimumWidth, "minimum width");
    return true;
  }
  const minimumHeight = utilityValue(utility, "min-h");
  if (minimumHeight !== undefined) {
    target.layout.minHeight = boundedUtilityNumber(minimumHeight, "minimum height");
    return true;
  }
  const overflow = utilityValue(utility, "overflow");
  if (overflow !== undefined) {
    if (
      overflow !== "clip" &&
      overflow !== "hidden" &&
      overflow !== "scroll" &&
      overflow !== "visible"
    ) {
      invalid("clip, hidden, scroll, or visible overflow", overflow);
    }
    target.layout.overflow = overflow;
    target.layout.overflowX = undefined;
    target.layout.overflowY = undefined;
    return true;
  }
  return false;
}

type AlignmentUtility =
  | { readonly property: "justify"; readonly value: MutableStyle["layout"]["justify"] }
  | { readonly property: "align"; readonly value: MutableStyle["layout"]["align"] };

function parseAlignmentUtility(utility: string): AlignmentUtility | undefined {
  switch (utility) {
    case "justify-start":
      return { property: "justify", value: "start" };
    case "justify-center":
      return { property: "justify", value: "center" };
    case "justify-end":
      return { property: "justify", value: "end" };
    case "justify-between":
      return { property: "justify", value: "space-between" };
    case "justify-around":
      return { property: "justify", value: "space-around" };
    case "justify-evenly":
      return { property: "justify", value: "space-evenly" };
    case "items-start":
      return { property: "align", value: "start" };
    case "items-center":
      return { property: "align", value: "center" };
    case "items-end":
      return { property: "align", value: "end" };
    case "items-stretch":
      return { property: "align", value: "stretch" };
    default:
      return undefined;
  }
}

type FlexItemUtility =
  | { readonly property: "grow"; readonly value: number }
  | { readonly property: "shrink"; readonly value: number }
  | { readonly property: "basis"; readonly value: LengthValue };

/** `grow-<n>`, `shrink`, `shrink-<n>`, `basis-auto` and `basis-<cells>`; plain `grow` is separate. */
function parseFlexItemUtility(utility: string): FlexItemUtility | undefined {
  if (utility === "shrink") return { property: "shrink", value: 1 };
  const grow = utilityValue(utility, "grow");
  if (grow !== undefined) {
    return { property: "grow", value: boundedUtilityNumber(grow, "flex grow") };
  }
  const shrink = utilityValue(utility, "shrink");
  if (shrink !== undefined) {
    return { property: "shrink", value: boundedUtilityNumber(shrink, "flex shrink") };
  }
  const basis = utilityValue(utility, "basis");
  if (basis === undefined) return undefined;
  if (basis === "auto") return { property: "basis", value: Object.freeze({ kind: "auto" }) };
  return {
    property: "basis",
    value: Object.freeze({ kind: "cells", value: boundedUtilityNumber(basis, "flex basis") }),
  };
}
