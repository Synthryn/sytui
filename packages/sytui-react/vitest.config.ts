import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { workspaceSourceAliases } from "../../vitest.base.ts";
import { sytuiVitestTestDefaults } from "../sytui-vitest.ts";

export default defineConfig({
  test: {
    ...sytuiVitestTestDefaults(["test/**/*.test.ts", "test/**/*.test.tsx"]),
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
      ...workspaceSourceAliases(),
    ],
  },
});
