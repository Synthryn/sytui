import { defineConfig } from "vitest/config";
import { sytuiVitestTestDefaults } from "../sytui-vitest.ts";

type TestProfile = "all" | "fast" | "stress";

const profile = readProfile();
const include =
  profile === "stress"
    ? ["test/**/*.stress.test.ts"]
    : ["test/**/*.test.ts", "test/**/*.test.mjs"];

export default defineConfig({
  test: {
    ...sytuiVitestTestDefaults(include),
    exclude: profile === "fast" ? ["test/**/*.stress.test.ts"] : [],
    testTimeout: 30_000,
  },
});

function readProfile(): TestProfile {
  const configured = process.env.SYTUI_TEST_PROFILE;
  if (configured === "all" || configured === "fast" || configured === "stress") {
    return configured;
  }
  if (configured !== undefined) {
    throw new Error("SYTUI_TEST_PROFILE must be all, fast, or stress");
  }
  return process.env.SYTUI_TEST_STRESS === "1" ? "stress" : "fast";
}
