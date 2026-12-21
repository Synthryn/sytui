import { fileURLToPath } from "node:url";
import type { OxcOptions } from "vite";
import { configuredWorkerBudget } from "./scripts/check/vitest-worker-budget.mjs";
// Forked test workers take their ICU default locale from the environment at start. Dependencies
// such as the date validation messages format in that locale, so pin it for every run.
process.env["LC_ALL"] = "en_US.UTF-8";

export function sytuiVitestTestDefaults(include = ["test/**/*.test.ts", "test/**/*.test.tsx"]): {
  include: string[];
  maxWorkers: number;
  restoreMocks: boolean;
  unstubEnvs: boolean;
  unstubGlobals: boolean;
} {
  return {
    include,
    maxWorkers: configuredWorkerBudget(),
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,
  };
}

const SOURCE = (file: string): string =>
  fileURLToPath(new URL(`./packages/sytui/src/${file}`, import.meta.url));

export function workspaceSourceAliases(): Array<{ find: RegExp; replacement: string }> {
  return [
    { find: /^@synthryn\/sytui$/u, replacement: SOURCE("index.ts") },
    { find: /^@synthryn\/sytui\/_internal\/host$/u, replacement: SOURCE("host-internal.ts") },
    { find: /^@synthryn\/sytui\/jsx-runtime$/u, replacement: SOURCE("jsx-runtime.ts") },
    { find: /^@synthryn\/sytui\/jsx-dev-runtime$/u, replacement: SOURCE("jsx-dev-runtime.ts") },
  ];
}

export function workspaceOxcJsxOptions(
  command: "serve" | "build",
  importSource = "@synthryn/sytui",
): OxcOptions {
  return {
    jsx: {
      runtime: "automatic",
      importSource,
      development: command === "serve",
    },
  };
}
