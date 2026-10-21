import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { workspaceSourceAliases } from "../../vitest.base.ts";
import { sytuiVitestTestDefaults } from "../sytui-vitest.ts";

export default defineConfig({
  oxc: {
    jsx: {
      runtime: "automatic",
      importSource: "@sytui/react",
    },
  },
  test: {
    ...sytuiVitestTestDefaults(["test/**/*.test.ts", "test/**/*.test.tsx"]),
    testTimeout: 30_000,
  },
  resolve: {
    alias: [
      {
        find: /^@sytui\/jsx\/_internal\/semantic-projection$/u,
        replacement: fileURLToPath(
          new URL("../sytui-jsx/src/semantic-projection-internal.ts", import.meta.url),
        ),
      },
      {
        find: /^@sytui\/host-node\/_private\/native-input-publication$/u,
        replacement: fileURLToPath(
          new URL("../sytui-host-node/src/native-input-publication-private.ts", import.meta.url),
        ),
      },
      {
        find: /^@sytui\/host-node\/_private\/native-cell-opacity-error$/u,
        replacement: fileURLToPath(
          new URL("../sytui-host-node/src/native-cell-opacity-error-private.ts", import.meta.url),
        ),
      },
      {
        find: /^@sytui\/react\/jsx-dev-runtime$/u,
        replacement: fileURLToPath(new URL("./src/jsx-dev-runtime.ts", import.meta.url)),
      },
      {
        find: /^@sytui\/react\/jsx-runtime$/u,
        replacement: fileURLToPath(new URL("./src/jsx-runtime.ts", import.meta.url)),
      },
      {
        find: /^@sytui\/react$/u,
        replacement: fileURLToPath(new URL("./src/index.ts", import.meta.url)),
      },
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
