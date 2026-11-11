import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { workspaceSourceAliases } from "../../vitest.base.ts";
import { sytuiVitestTestDefaults } from "../sytui-vitest.ts";

export default defineConfig({
  oxc: {
    jsx: {
      runtime: "automatic",
      importSource: "sytui/legacy-native",
    },
  },
  test: {
    ...sytuiVitestTestDefaults(["test/**/*.test.ts", "test/**/*.test.tsx"]),
  },
  resolve: {
    alias: [
      {
        find: /^@sytui\/core\/_private\/interaction-admission$/u,
        replacement: fileURLToPath(
          new URL("../sytui-core/src/interaction-admission-private.ts", import.meta.url),
        ),
      },
      {
        find: /^@sytui\/core\/_private\/native-background-trace$/u,
        replacement: fileURLToPath(
          new URL("../sytui-core/src/native-background-trace-private.ts", import.meta.url),
        ),
      },
      {
        find: /^@sytui\/core$/u,
        replacement: fileURLToPath(new URL("../sytui-core/src/index.ts", import.meta.url)),
      },
      {
        find: /^@sytui\/spec$/u,
        replacement: fileURLToPath(new URL("../sytui-spec/src/index.ts", import.meta.url)),
      },
      {
        find: /^@sytui\/jsx$/u,
        replacement: fileURLToPath(new URL("../sytui-jsx/src/index.ts", import.meta.url)),
      },
      {
        find: /^sytui\/legacy-native$/u,
        replacement: fileURLToPath(new URL("./src/legacy-native/index.ts", import.meta.url)),
      },
      {
        find: /^sytui\/legacy-native\/jsx-runtime$/u,
        replacement: fileURLToPath(new URL("./src/legacy-native/jsx-runtime.ts", import.meta.url)),
      },
      {
        find: /^sytui\/legacy-native\/jsx-dev-runtime$/u,
        replacement: fileURLToPath(
          new URL("./src/legacy-native/jsx-dev-runtime.ts", import.meta.url),
        ),
      },
      {
        find: /^@sytui\/jsx\/_internal\/semantic-projection$/u,
        replacement: fileURLToPath(
          new URL("../sytui-jsx/src/semantic-projection-internal.ts", import.meta.url),
        ),
      },
      {
        find: /^@sytui\/host-node$/u,
        replacement: fileURLToPath(new URL("../sytui-host-node/src/index.ts", import.meta.url)),
      },
      {
        find: /^@sytui\/host-node\/_private\/native-cell-opacity-error$/u,
        replacement: fileURLToPath(
          new URL("../sytui-host-node/src/native-cell-opacity-error-private.ts", import.meta.url),
        ),
      },
      {
        find: /^@sytui\/host-node\/_private\/native-input-publication$/u,
        replacement: fileURLToPath(
          new URL("../sytui-host-node/src/native-input-publication-private.ts", import.meta.url),
        ),
      },
      ...workspaceSourceAliases(),
    ],
  },
});
