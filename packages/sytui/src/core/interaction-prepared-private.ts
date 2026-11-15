/**
 * Plain data verified to be frozen all the way down, so nothing can change it any more. A
 * replacement a registry validated from such data stays valid for it: a registry with the same
 * limits adopts the validated result by the identity of the data instead of validating it again.
 * Only code that has made or verified the freeze may add to this set; all other data is validated
 * on every replacement.
 */
export const DEEP_FROZEN = new WeakSet<object>();

/**
 * Full validations run so far (hit regions count one per region). Adopting a prepared replacement
 * runs none.
 */
export const replacementValidations = { commands: 0, hitRegions: 0, targets: 0 };
