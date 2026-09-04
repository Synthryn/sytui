import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { sytuiVitestTestDefaults } from "../sytui-vitest.ts";

export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@sytui\/spec$/u,
        replacement: fileURLToPath(new URL("./src/index.ts", import.meta.url)),
      },
    ],
  },
  test: {
    ...sytuiVitestTestDefaults(),
  },
});
