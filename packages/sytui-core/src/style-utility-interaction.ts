import type { ResolvedTheme, StyleAttribute } from "./style.ts";
import type { MutableStyle } from "./style-utilities.ts";

const EMPHASIS_ATTRIBUTES: readonly StyleAttribute[] = [
  "bold",
  "dim",
  "inverse",
  "italic",
  "underline",
];

export function validateInteractionUtility(utility: string, _theme: ResolvedTheme): boolean {
  return utility === "truncate" || utility === "disabled" || isEmphasisAttribute(utility);
}

export function applyInteractionUtility(target: MutableStyle, utility: string): boolean {
  if (isEmphasisAttribute(utility)) {
    addAttribute(target.paint.emphasis, utility);
    return true;
  }
  if (utility === "truncate") {
    target.paint.truncate = true;
    target.layout.overflow = "clip";
    target.layout.overflowX = undefined;
    target.layout.overflowY = undefined;
    return true;
  }
  if (utility === "disabled") {
    target.interaction.disabled = true;
    return true;
  }
  return false;
}

function isEmphasisAttribute(value: string): value is StyleAttribute {
  return EMPHASIS_ATTRIBUTES.some((attribute) => attribute === value);
}

function addAttribute(attributes: StyleAttribute[], attribute: StyleAttribute): void {
  if (!attributes.includes(attribute)) attributes.push(attribute);
}
