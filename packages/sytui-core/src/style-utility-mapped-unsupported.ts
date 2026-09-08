import type { ResolvedTheme } from "./style.ts";
import type { MutableStyle } from "./style-utilities.ts";
import { unsupportedProperty } from "./style-validation.ts";

/** Canonical static Tailwind roots with no retained StyleIR or PaintIR route. */
const MAPPED_UNSUPPORTED_UTILITY_ROOTS = new Set([
  "clearfix",
  "collapse",
  "container",
  "contents",
  "focus",
  "focus-within",
  "forced-color-adjust-auto",
  "forced-color-adjust-none",
  "group-hover",
  "hover",
  "mask-add",
  "mask-alpha",
  "mask-auto",
  "mask-bottom",
  "mask-bottom-left",
  "mask-bottom-right",
  "mask-center",
  "mask-circle",
  "mask-clip-border",
  "mask-clip-content",
  "mask-clip-fill",
  "mask-clip-padding",
  "mask-clip-stroke",
  "mask-clip-view",
  "mask-contain",
  "mask-cover",
  "mask-ellipse",
  "mask-exclude",
  "mask-intersect",
  "mask-left",
  "mask-luminance",
  "mask-match",
  "mask-no-clip",
  "mask-no-repeat",
  "mask-none",
  "mask-origin-border",
  "mask-origin-content",
  "mask-origin-fill",
  "mask-origin-padding",
  "mask-origin-stroke",
  "mask-origin-view",
  "mask-radial-at-bottom",
  "mask-radial-at-bottom-left",
  "mask-radial-at-bottom-right",
  "mask-radial-at-center",
  "mask-radial-at-left",
  "mask-radial-at-right",
  "mask-radial-at-top",
  "mask-radial-at-top-left",
  "mask-radial-at-top-right",
  "mask-radial-closest-corner",
  "mask-radial-closest-side",
  "mask-radial-farthest-corner",
  "mask-radial-farthest-side",
  "mask-repeat",
  "mask-repeat-round",
  "mask-repeat-space",
  "mask-repeat-x",
  "mask-repeat-y",
  "mask-right",
  "mask-subtract",
  "mask-top",
  "mask-top-left",
  "mask-top-right",
  "mask-type-alpha",
  "mask-type-luminance",
  "no-underline",
  "not-italic",
  "scheme-dark",
  "scheme-light",
  "scheme-light-dark",
  "scheme-normal",
  "scheme-only-dark",
  "scheme-only-light",
  "scrollbar-gutter-auto",
  "scrollbar-gutter-both",
  "scrollbar-gutter-stable",
]);

/** Canonical functional/spacing roots whose unsupported values stay diagnostic. */
const MAPPED_UNSUPPORTED_UTILITY_PREFIXES = [
  "-webkit-user-select",
  "0",
  "50",
  "angle",
  "auto",
  "backface-visibility",
  "dvh",
  "dvw",
  "fit",
  "full",
  "lvh",
  "lvw",
  "mask-conic",
  "mask-linear",
  "mask-position",
  "mask-radial",
  "mask-radial-at",
  "mask-size",
  "max",
  "max-block",
  "max-inline",
  "min",
  "min-block",
  "min-inline",
  "none",
  "scroll-snap-align",
  "scroll-snap-stop",
  "scroll-snap-type",
  "svh",
  "svw",
  "transform",
  "transform-box",
  "transform-style",
  "user-select",
  "var(--tw-rotate-x,)",
  "x",
  "y",
] as const;

/** Return whether the canonical mapping owns this unsupported utility root. */
export function isMappedUnsupportedUtility(utility: string): boolean {
  return (
    MAPPED_UNSUPPORTED_UTILITY_ROOTS.has(utility) ||
    MAPPED_UNSUPPORTED_UTILITY_PREFIXES.some(
      (prefix) => utility === prefix || utility.startsWith(`${prefix}-`),
    )
  );
}

/** Admit mapped unsupported roots only to preserve their explicit diagnostic. */
export function validateMappedUnsupportedUtility(utility: string, _theme: ResolvedTheme): boolean {
  if (!isMappedUnsupportedUtility(utility)) return false;
  unsupportedProperty("mapped Tailwind utility", utility);
}

/** Keep direct application callers on the same fail-closed boundary. */
export function applyMappedUnsupportedUtility(
  _target: MutableStyle,
  utility: string,
  _theme: ResolvedTheme,
): boolean {
  if (!isMappedUnsupportedUtility(utility)) return false;
  unsupportedProperty("mapped Tailwind utility", utility);
}
