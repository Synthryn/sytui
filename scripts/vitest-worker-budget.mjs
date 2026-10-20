export const SYTUI_VITEST_MAX_WORKERS_ENV = "SYTUI_VITEST_MAX_WORKERS";
export const SYTUI_VITEST_MAX_WORKERS = 8;
export const SYTUI_VITEST_DEFAULT_WORKERS = 4;

export function configuredWorkerBudget() {
  const raw = process.env[SYTUI_VITEST_MAX_WORKERS_ENV];
  if (raw === undefined) return SYTUI_VITEST_DEFAULT_WORKERS;
  if (!/^[1-9]\d*$/u.test(raw)) {
    throw new Error(`vitest: ${SYTUI_VITEST_MAX_WORKERS_ENV} must be a positive integer`);
  }
  const requested = Number(raw);
  if (!Number.isSafeInteger(requested)) {
    throw new Error(`vitest: ${SYTUI_VITEST_MAX_WORKERS_ENV} is too large`);
  }
  return Math.min(requested, SYTUI_VITEST_MAX_WORKERS);
}
