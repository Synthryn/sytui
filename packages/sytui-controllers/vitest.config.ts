import { defineConfig } from "vitest/config";
import { sytuiVitestTestDefaults } from "../sytui-vitest.ts";

const stressSuite = process.env.SYTUI_VITEST_STRESS === "1";

export default defineConfig({
  test: {
    ...sytuiVitestTestDefaults(
      stressSuite ? ["test/**/*.stress.test.ts"] : ["test/**/*.test.ts"],
    ),
    exclude: stressSuite ? [] : ["test/**/*.stress.test.ts"],
  },
});
