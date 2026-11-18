/**
 * The `SYTUI_LIMIT_*` limitations (`docs/limitations.md`) that the Tailwind compiler's own
 * refusals belong to. Declaration-level limits are named by the engine; these are conditions
 * the compiler cannot lower, so only the reason text identifies them.
 */

/** Prefix of every limitation id; such a code is development advice, never a failure. */
export const LIMIT_CODE_PREFIX = "SYTUI_LIMIT_";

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
    /^@starting-style/u,
    "SYTUI_LIMIT_ENGINE_MOTION_STARTING (ENGINE): starting styles are rejected on the cell route",
  ],
];

/** The reason of a compiler refusal, led by its limitation id and cause when the page lists one. */
export function limitReason(reason: string): string {
  const found = CONDITION_LIMITS.find(([pattern]) => pattern.test(reason));
  return found === undefined ? reason : `${found[1]} (${reason})`;
}
