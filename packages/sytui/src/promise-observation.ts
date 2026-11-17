/**
 * Mark a promise's rejection as observed so nothing surfaces as an unhandled rejection.
 * Every other consumer of `operation` (an await, a `.then`) still receives the failure; use this
 * only when that consumer exists or the failure is reported through another channel.
 */
export function observeRejection(operation: PromiseLike<unknown>): void {
  Promise.resolve(operation).catch(() => undefined);
}

/** Start `operation` and route its rejection to `report`; for calls no caller will await. */
export function fireAndReport(
  operation: PromiseLike<unknown>,
  report: (cause: unknown) => void,
): void {
  Promise.resolve(operation).catch(report);
}
