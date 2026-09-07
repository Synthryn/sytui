import type { ResolvedTheme } from "./style.ts";
import type { MutableStyle } from "./style-utilities.ts";
import { unavailable } from "./style-validation.ts";

const UNSUPPORTED_UTILITY_PATTERNS: readonly [RegExp, string][] = [
  [/^appearance-(?:auto|none)$/u, "terminal appearance semantics"],
  [/^cursor-(?:.+)$/u, "browser pointer cursor semantics"],
  [/^touch-(?:.+)$/u, "browser touch-action semantics"],
  [/^resize(?:-(?:none|x|y))?$/u, "browser resize semantics"],
  [/^select-(?:auto|none|text|all)$/u, "browser user-selection semantics"],
  [/^overflow-[xy]-auto$/u, "automatic terminal overflow semantics"],
  [/^scroll-(?:auto|smooth)$/u, "browser scroll behavior"],
  [/^scrolling-(?:auto|touch)$/u, "browser scroll behavior"],
  [
    /^scroll-(?:m|mx|my|ms|me|mbs|mbe|mt|mr|mb|ml|p|px|py|ps|pe|pbs|pbe|pt|pr|pb|pl)-.+$/u,
    "browser scroll offsets",
  ],
  [/^scrollbar-(?:auto|thin|none|thumb-.+|track-.+)$/u, "browser scrollbar styling"],
  [
    /^overscroll-(?:auto|contain|none|x-(?:auto|contain|none)|y-(?:auto|contain|none))$/u,
    "browser overscroll behavior",
  ],
  [/^snap-.+$/u, "browser scroll snapping"],
];

/** Validate one utility owned by the interactivity family. */
export function validateInteractivityUtility(utility: string, _theme: ResolvedTheme): boolean {
  if (
    utility === "focusable" ||
    utility === "pointer-events-auto" ||
    utility === "pointer-events-none" ||
    isOverflowAxisUtility(utility) ||
    utility === "scrollbar-auto" ||
    utility === "scrollbar-thin" ||
    utility === "scrollbar-none"
  ) {
    return true;
  }
  return unsupportedReason(utility) !== undefined;
}

/** Apply one interactivity utility to the existing focus, pointer, and scroll model. */
export function applyInteractivityUtility(target: MutableStyle, utility: string): boolean {
  if (utility === "focusable") {
    target.interaction.focusable = true;
    return true;
  }
  if (utility === "pointer-events-auto" || utility === "pointer-events-none") {
    target.interaction.pointerEvents = utility.endsWith("none") ? "none" : "auto";
    return true;
  }

  const overflow = overflowAxisValue(utility);
  if (overflow !== undefined) {
    if (utility.startsWith("overflow-x-")) target.layout.overflowX = overflow;
    else target.layout.overflowY = overflow;
    return true;
  }

  if (utility === "scrollbar-auto" || utility === "scrollbar-none") {
    target.layout.scrollbarWidth = 0;
    return true;
  }
  if (utility === "scrollbar-thin") {
    target.layout.scrollbarWidth = 1;
    return true;
  }

  const reason = unsupportedReason(utility);
  if (reason !== undefined) unavailable(reason);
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

function unsupportedReason(utility: string): string | undefined {
  for (const [pattern, reason] of UNSUPPORTED_UTILITY_PATTERNS) {
    if (pattern.test(utility)) return reason;
  }
  return undefined;
}
