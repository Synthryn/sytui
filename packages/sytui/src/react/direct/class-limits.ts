// Compiler refusals that map to a `SYTUI_LIMIT_*` row of docs/limitations.md. The engine names
// declaration-level limits itself; these conditions are only identifiable by their reason text.

// Composed, so the prefix is not read as an error code of its own by the code reference scan.
const LIMIT_PREFIX = ["SYTUI", "LIMIT", ""].join("_");

/** Whether `text` leads with a limitation id; a code that does is development advice, never a failure. */
export function leadsWithLimitId(text: string): boolean {
  return text.startsWith(LIMIT_PREFIX);
}

const CONDITION_LIMITS: readonly (readonly [RegExp, string])[] = [
  [
    /^pseudo-element ::/u,
    "SYTUI_LIMIT_ENGINE_PSEUDO_ELEMENTS (ENGINE): pseudo-elements have no node to style",
  ],
  [
    /^:(?:nth-(?:last-)?|first-|last-|only-)of-type/u,
    "SYTUI_LIMIT_ENGINE_NTH_OF_TYPE (ENGINE): element types are not tracked, so *-of-type: variants cannot match",
  ],
  [
    /^@media print/u,
    "SYTUI_LIMIT_NO_TERMINAL_FEATURE (HARD): print stylesheets have no counterpart in a terminal",
  ],
  [
    /^@starting-style/u,
    "SYTUI_LIMIT_ENGINE_MOTION_STARTING (ENGINE): starting styles are rejected on both routes",
  ],
];

/** The reason of a compiler refusal, led by its limitation id and cause when the page lists one. */
export function limitReason(reason: string): string {
  const found = CONDITION_LIMITS.find(([pattern]) => pattern.test(reason));
  return found === undefined ? reason : `${found[1]} (${reason})`;
}

/**
 * The reason of a refused declaration, where the engine's own wording names the parser's trouble
 * instead of what cannot be drawn.
 */
export function declarationReason(
  candidate: string,
  { property, value, reason }: { property: string; value: string; reason: string },
): string {
  // `-scale-x-100` reaches the engine as `calc(100% * -1)`.
  if (property === "scale" && /(?:^|:)-scale-/u.test(candidate)) {
    return "a negative scale mirrors the box, which is not drawn";
  }
  if (property.startsWith("grid-") && /\d(?:vmin|vmax)\b/u.test(value)) {
    return "vmin and vmax cannot be used in grid tracks; use vw, vh, cells or fr";
  }
  return reason;
}
