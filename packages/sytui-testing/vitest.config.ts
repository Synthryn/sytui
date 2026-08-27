import { defineConfig } from "vitest/config";

const maxWorkers = (() => {
  const raw = process.env.SYTUI_VITEST_MAX_WORKERS;
  if (raw === undefined) return 1;
  if (!/^[1-9]\d*$/u.test(raw)) {
    throw new Error("SYTUI_VITEST_MAX_WORKERS must be a positive integer");
  }
  return Math.min(Number(raw), 8);
})();

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts", "test/**/*.test.mjs"],
    maxWorkers,
    testTimeout: 30_000,
  },
});
