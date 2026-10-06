import { fileURLToPath } from "node:url";

import type { OxcOptions, UserConfig } from "vite";
import { defineConfig } from "vitest/config";

const builtOutput = (specifier: string): string =>
  fileURLToPath(new URL(specifier, import.meta.url));

export const AGENT_CONSOLE_OXC_JSX: NonNullable<OxcOptions["jsx"]> = {
  development: true,
  importSource: "sytui",
  runtime: "automatic",
};

export const AGENT_CONSOLE_VITEST_CONFIG = {
  oxc: {
    jsx: AGENT_CONSOLE_OXC_JSX,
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
} satisfies UserConfig;

export default defineConfig(AGENT_CONSOLE_VITEST_CONFIG);
