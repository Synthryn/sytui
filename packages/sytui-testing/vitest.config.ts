import { defineConfig } from "vitest/config";

const maxWorkers = (() => {
  const raw = process.env.SYTUI_VITEST_MAX_WORKERS;
  if (raw === undefined) return 1;
  if (!/^[1-9]\d*$/u.test(raw)) {
    throw new Error("SYTUI_VITEST_MAX_WORKERS must be a positive integer");
  }
  return Math.min(Number(raw), 8);
})();

const stress = process.env.SYTUI_TEST_STRESS === "1";

export default defineConfig({
  test: {
    include: stress
      ? ["test/**/*.stress.test.ts"]
      : ["test/**/*.test.ts", "test/**/*.test.mjs"],
    exclude: stress ? [] : ["test/**/*.stress.test.ts"],
    maxWorkers,
    testTimeout: 30_000,
  },
});
