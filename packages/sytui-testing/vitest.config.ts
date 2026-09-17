import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { workspaceSourceAliases } from "../../vitest.base.ts";
import { sytuiVitestTestDefaults } from "../sytui-vitest.ts";

type TestProfile = "all" | "fast" | "stress";

const profile = readProfile();
const include =
  profile === "stress" ? ["test/**/*.stress.test.ts"] : ["test/**/*.test.ts", "test/**/*.test.mjs"];

export default defineConfig({
  test: {
    ...sytuiVitestTestDefaults(include),
    exclude: profile === "fast" ? ["test/**/*.stress.test.ts"] : [],
    testTimeout: 30_000,
  },
  resolve: {
    alias: [
      {
        find: /^@sytui\/core\/_private\/custom-surface$/u,
        replacement: fileURLToPath(
          new URL("../sytui-core/src/custom-surface-private.ts", import.meta.url),
        ),
      },
      {
        find: /^@sytui\/core\/_private\/pixel-surface$/u,
        replacement: fileURLToPath(
          new URL("../sytui-core/src/pixel-surface-private.ts", import.meta.url),
        ),
      },
      {
        find: /^@sytui\/jsx\/_internal\/semantic-projection$/u,
        replacement: fileURLToPath(
          new URL("../sytui-jsx/src/semantic-projection-internal.ts", import.meta.url),
        ),
      },
      {
        find: /^@sytui\/host-node\/_private\/custom-surface$/u,
        replacement: fileURLToPath(
          new URL("../sytui-host-node/src/custom-surface.ts", import.meta.url),
        ),
      },
      ...workspaceSourceAliases(),
    ],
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
