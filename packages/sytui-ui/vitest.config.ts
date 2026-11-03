import { defineConfig } from "vitest/config";
import { sytuiVitestTestDefaults } from "../sytui-vitest.ts";

export default defineConfig({
  test: {
    ...sytuiVitestTestDefaults(["test/**/*.test.ts", "test/**/*.test.tsx"]),
    // The accessibility matrices render every catalogue example per viewport
    // (seconds of real work), which exceeds the 5s default on a loaded runner.
    testTimeout: 30_000,
  },
});
