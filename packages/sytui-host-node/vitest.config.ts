import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { sytuiVitestTestDefaults } from "../sytui-vitest.ts";

export default defineConfig({
  test: {
    ...sytuiVitestTestDefaults(),
    testTimeout: 30_000,
  },
  resolve: {
    alias: [
      {
        find: /^@sytui\/core\/internal$/u,
        replacement: fileURLToPath(new URL("../sytui-core/src/internal.ts", import.meta.url)),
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
