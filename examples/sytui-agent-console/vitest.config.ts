import { fileURLToPath } from "node:url";

import type { UserConfig } from "vite";
import { defineConfig } from "vitest/config";

const builtOutput = (specifier: string): string =>
  fileURLToPath(new URL(specifier, import.meta.url));

export default defineConfig({
  oxc: {
    jsx: {
      development: true,
      importSource: "sytui",
      runtime: "automatic",
    },
  },
  resolve: {
    alias: [
      {
        find: /^@sytui\/testing$/u,
        replacement: builtOutput("../../packages/sytui-testing/dist/index.js"),
      },
      {
        find: /^sytui\/ui$/u,
        replacement: builtOutput("../../packages/sytui/dist/ui.js"),
      },
      {
        find: /^sytui\/jsx-runtime$/u,
        replacement: builtOutput("../../packages/sytui/dist/jsx-runtime.js"),
      },
      {
        find: /^sytui\/jsx-dev-runtime$/u,
        replacement: builtOutput("../../packages/sytui/dist/jsx-dev-runtime.js"),
      },
      {
        find: /^sytui$/u,
        replacement: builtOutput("../../packages/sytui/dist/index.js"),
      },
    ],
  },
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
  },
} satisfies UserConfig);
