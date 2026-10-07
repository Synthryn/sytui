import type { ResolvedTheme } from "./style.ts";
import type { MutableStyle } from "./style-utilities.ts";
import { unsupportedProperty } from "./style-validation.ts";

const UNSUPPORTED_UTILITY_PATTERNS: readonly [RegExp, string][] = [
  [/^appearance-(?:auto|none)$/u, "appearance"],
  [/^cursor-(?:.+)$/u, "cursor"],
  [/^pointer-events-(?:auto|none)$/u, "pointer-events"],
  [/^touch-(?:.+)$/u, "touch-action"],
  [/^resize(?:-(?:none|x|y))?$/u, "resize"],
  [/^select-(?:auto|none|text|all)$/u, "user-select"],
  [/^caret-(?:.+)$/u, "caret-color"],
  [/^accent-(?:auto|.+)$/u, "accent-color"],
  [/^field-sizing-(?:.+)$/u, "field-sizing"],
  [/^will-change-(?:.+)$/u, "will-change"],
  [/^overflow-[xy]-auto$/u, "overflow-x/overflow-y"],
  [/^scroll-(?:auto|smooth)$/u, "scroll-behavior"],
  [/^scrolling-(?:auto|touch)$/u, "scroll-behavior"],
  [/^forced-color-adjust-(?:auto|none)$/u, "forced-color-adjust"],
  [/^scheme-(?:dark|light|light-dark|normal|only-dark|only-light)$/u, "color-scheme"],
  [
    /^scroll-(?:m|mx|my|ms|me|mbs|mbe|mt|mr|mb|ml|p|px|py|ps|pe|pbs|pbe|pt|pr|pb|pl)-.+$/u,
    "scroll-margin/scroll-padding",
  ],
  [/^scrollbar-(?:auto|thin|none|thumb-.+|track-.+)$/u, "scrollbar-color/scrollbar-width"],
  [/^scrollbar-gutter-(?:auto|both|stable)$/u, "scrollbar-gutter"],
  [
    /^overscroll-(?:auto|contain|none|x-(?:auto|contain|none)|y-(?:auto|contain|none))$/u,
    "overscroll-behavior",
  ],
  [/^snap-.+$/u, "scroll-snap-type/scroll-snap-align/scroll-snap-stop"],
];

/** Validate one utility owned by the interactivity family. */
export function validateInteractivityUtility(utility: string, _theme: ResolvedTheme): boolean {
  if (utility === "focusable" || isOverflowAxisUtility(utility)) {
    return true;
  }
  const property = unsupportedPropertyName(utility);
  if (property !== undefined) unsupportedProperty(property, utility);
  return false;
}

/** Apply one interactivity utility to the existing focus, pointer, and scroll model. */
export function applyInteractivityUtility(target: MutableStyle, utility: string): boolean {
  if (utility === "focusable") {
    target.interaction.focusable = true;
    return true;
  }

  const overflow = overflowAxisValue(utility);
  if (overflow !== undefined) {
    if (utility.startsWith("overflow-x-")) target.layout.overflowX = overflow;
    else target.layout.overflowY = overflow;
    return true;
  }

  const property = unsupportedPropertyName(utility);
  if (property !== undefined) unsupportedProperty(property, utility);
  return false;
}

function isOverflowAxisUtility(utility: string): boolean {
  return overflowAxisValue(utility) !== undefined || /^overflow-[xy]-(?:auto)$/u.test(utility);
}

function overflowAxisValue(utility: string): MutableStyle["layout"]["overflow"] | undefined {
  const value = utility.startsWith("overflow-x-")
    ? utility.slice("overflow-x-".length)
    : utility.startsWith("overflow-y-")
      ? utility.slice("overflow-y-".length)
      : undefined;
  return value !== undefined && isOverflowValue(value) ? value : undefined;
}

function isOverflowValue(value: string): value is MutableStyle["layout"]["overflow"] {
  return value === "clip" || value === "hidden" || value === "scroll" || value === "visible";
}

function unsupportedPropertyName(utility: string): string | undefined {
  for (const [pattern, property] of UNSUPPORTED_UTILITY_PATTERNS) {
    if (pattern.test(utility)) return property;
  }
  return undefined;
}
