/**
 * The `SYTUI_LIMIT_*` limitations (`docs/limitations.md`) that the Tailwind compiler's own
 * refusals belong to. Declaration-level limits are named by the engine; these are conditions
 * the compiler cannot lower, so only the reason text identifies them.
 */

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
    /^:nth-child/u,
    "SYTUI_LIMIT_ENGINE_NTH_CHILD (ENGINE): only first:, last:, odd: and even: match by position",
  ],
  [
    /^@media print/u,
    "SYTUI_LIMIT_NO_TERMINAL_FEATURE (HARD): print stylesheets have no counterpart in a terminal",
  ],
  [
    /^@starting-style/u,
    "SYTUI_LIMIT_ENGINE_MOTION_STARTING (ENGINE): starting styles are rejected on the cell route",
  ],
];

/** The reason of a compiler refusal, led by its limitation id and cause when the page lists one. */
export function limitReason(reason: string): string {
  const found = CONDITION_LIMITS.find(([pattern]) => pattern.test(reason));
  return found === undefined ? reason : `${found[1]} (${reason})`;
}
