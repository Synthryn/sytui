import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { sytuiVitestTestDefaults } from "../sytui-vitest.ts";
import { workspaceSourceAliases } from "../../vitest.base.ts";

export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@sytui\/spec$/u,
        replacement: fileURLToPath(new URL("../sytui-spec/src/index.ts", import.meta.url)),
      },
      ...workspaceSourceAliases(),
    ],
  },
  test: {
    ...sytuiVitestTestDefaults(),
  },
});
