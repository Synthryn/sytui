import { defineConfig } from "vitest/config";
import { configuredWorkerBudget } from "../scripts/check/vitest-worker-budget.mjs";

const builtOutput = (specifier: string): string => new URL(specifier, import.meta.url).pathname;

export default defineConfig({
  oxc: {
    jsx: {
      development: true,
      importSource: "@synthryn/sytui",
      runtime: "automatic",
    },
  },
  resolve: {
    alias: [
      {
        find: /^@synthryn\/sytui\/testing$/u,
        replacement: builtOutput("../packages/sytui/dist/testing.bundle.js"),
      },
      {
        find: /^@synthryn\/sytui$/u,
        replacement: builtOutput("../packages/sytui/dist/index.bundle.js"),
      },
    ],
  },
  test: {
    include: ["test/**/*.test.ts", "test/**/*.test.tsx"],
    maxWorkers: configuredWorkerBudget(),
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
