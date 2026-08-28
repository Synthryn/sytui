import { defineConfig } from "vitest/config";
import { sytuiVitestTestDefaults } from "../sytui-vitest.ts";

const suite = process.env.SYTUI_VITEST_SUITE;
const stressSuite = process.env.SYTUI_VITEST_STRESS === "1";
const fullSuite = suite === "all";

export default defineConfig({
  test: {
    ...sytuiVitestTestDefaults(
      stressSuite && !fullSuite ? ["test/**/*.stress.test.ts"] : ["test/**/*.test.ts"],
    ),
    exclude: stressSuite || fullSuite ? [] : ["test/**/*.stress.test.ts"],
  },
});
