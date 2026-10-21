import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { sytuiVitestTestDefaults } from "../sytui-vitest.ts";

export default defineConfig({
  test: {
    ...sytuiVitestTestDefaults(),
    fileParallelism: false,
    testTimeout: 30_000,
  },
  resolve: {
    alias: [
      {
        find: /^@sytui\/host-node$/u,
        replacement: fileURLToPath(new URL("./src/index.ts", import.meta.url)),
      },
      {
        find: /^@sytui\/host-node\/_private\/render-publication$/u,
        replacement: fileURLToPath(new URL("./src/render-publication-private.ts", import.meta.url)),
      },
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
        find: /^@sytui\/core$/u,
        replacement: fileURLToPath(new URL("../sytui-core/src/index.ts", import.meta.url)),
      },
      {
        find: /^@sytui\/spec$/u,
        replacement: fileURLToPath(new URL("../sytui-spec/src/index.ts", import.meta.url)),
      },
    ],
  },
});
