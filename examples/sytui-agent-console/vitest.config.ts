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
        find: /^sytui\/testing$/u,
        replacement: builtOutput("../../packages/sytui/dist/testing.bundle.js"),
      },
      {
        find: /^sytui\/jsx-runtime$/u,
        replacement: builtOutput("../../packages/sytui/dist/jsx-runtime.bundle.js"),
      },
      {
        find: /^sytui\/jsx-dev-runtime$/u,
        replacement: builtOutput("../../packages/sytui/dist/jsx-dev-runtime.bundle.js"),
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
    include: ["test/**/*.test.ts", "test/**/*.test.tsx"],
    testTimeout: 30_000,
  },
} satisfies UserConfig);
