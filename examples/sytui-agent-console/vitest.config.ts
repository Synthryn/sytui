import { fileURLToPath } from "node:url";

import type { UserConfig } from "vite";
import { defineConfig } from "vitest/config";

const builtOutput = (specifier: string): string =>
  fileURLToPath(new URL(specifier, import.meta.url));

export default defineConfig({
  oxc: {
    jsx: {
      development: true,
      importSource: "@sytui/react",
      runtime: "automatic",
    },
  },
  resolve: {
    alias: [
      {
        find: /^@sytui\/testing$/u,
        replacement: builtOutput("../../packages/sytui-testing/dist/index.bundle.js"),
      },
      {
        find: /^sytui\/ui$/u,
        replacement: builtOutput("../../packages/sytui/dist/ui.bundle.js"),
      },
      {
        find: /^@sytui\/react\/jsx-runtime$/u,
        replacement: builtOutput("../../packages/sytui-react/dist/jsx-runtime.bundle.js"),
      },
      {
        find: /^@sytui\/react\/jsx-dev-runtime$/u,
        replacement: builtOutput("../../packages/sytui-react/dist/jsx-dev-runtime.bundle.js"),
      },
      {
        find: /^@sytui\/react$/u,
        replacement: builtOutput("../../packages/sytui-react/dist/index.bundle.js"),
      },
      {
        find: /^sytui$/u,
        replacement: builtOutput("../../packages/sytui/dist/index.bundle.js"),
      },
    ],
  },
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
  },
} satisfies UserConfig);
