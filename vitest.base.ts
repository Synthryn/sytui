import { fileURLToPath } from "node:url";
import type { OxcOptions } from "vite";
import { defineConfig } from "vitest/config";
import { configuredWorkerBudget } from "./scripts/check/vitest-worker-budget.mjs";

export {
  SYTUI_VITEST_DEFAULT_WORKERS,
  SYTUI_VITEST_MAX_WORKERS,
  SYTUI_VITEST_MAX_WORKERS_ENV,
} from "./scripts/check/vitest-worker-budget.mjs";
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

const packagePaths = {
  facade: fileURLToPath(new URL("./packages/sytui/src/index.ts", import.meta.url)),
  facadeHost: fileURLToPath(new URL("./packages/sytui/src/host-internal.ts", import.meta.url)),
  facadeUi: fileURLToPath(new URL("./packages/sytui/src/ui.ts", import.meta.url)),
  facadeJsxRuntime: fileURLToPath(new URL("./packages/sytui/src/jsx-runtime.ts", import.meta.url)),
  facadeJsxDevRuntime: fileURLToPath(
    new URL("./packages/sytui/src/jsx-dev-runtime.ts", import.meta.url),
  ),
  legacyNative: fileURLToPath(
    new URL("./packages/sytui/src/legacy-native/index.ts", import.meta.url),
  ),
  legacyNativeJsxRuntime: fileURLToPath(
    new URL("./packages/sytui/src/legacy-native/jsx-runtime.ts", import.meta.url),
  ),
  legacyNativeJsxDevRuntime: fileURLToPath(
    new URL("./packages/sytui/src/legacy-native/jsx-dev-runtime.ts", import.meta.url),
  ),
  spec: fileURLToPath(new URL("./packages/sytui-spec/src/index.ts", import.meta.url)),
  core: fileURLToPath(new URL("./packages/sytui-core/src/index.ts", import.meta.url)),
  coreInteractionAdmission: fileURLToPath(
    new URL("./packages/sytui-core/src/interaction-admission-private.ts", import.meta.url),
  ),
  coreNativeBackgroundTrace: fileURLToPath(
    new URL("./packages/sytui-core/src/native-background-trace-private.ts", import.meta.url),
  ),
  controllers: fileURLToPath(new URL("./packages/sytui-controllers/src/index.ts", import.meta.url)),
  jsx: fileURLToPath(new URL("./packages/sytui-jsx/src/index.ts", import.meta.url)),
  jsxRuntime: fileURLToPath(new URL("./packages/sytui-jsx/src/jsx-runtime.ts", import.meta.url)),
  jsxDevRuntime: fileURLToPath(
    new URL("./packages/sytui-jsx/src/jsx-dev-runtime.ts", import.meta.url),
  ),
  ui: fileURLToPath(new URL("./packages/sytui-ui/src/index.ts", import.meta.url)),
  hostNode: fileURLToPath(new URL("./packages/sytui-host-node/src/index.ts", import.meta.url)),
  testing: fileURLToPath(new URL("./packages/sytui-testing/src/index.ts", import.meta.url)),
} as const;

export function workspaceSourceAliases(): Array<{ find: RegExp; replacement: string }> {
  return [
    { find: /^sytui$/u, replacement: packagePaths.facade },
    { find: /^sytui\/_internal\/host$/u, replacement: packagePaths.facadeHost },
    { find: /^sytui\/ui$/u, replacement: packagePaths.facadeUi },
    { find: /^sytui\/jsx-runtime$/u, replacement: packagePaths.facadeJsxRuntime },
    { find: /^sytui\/jsx-dev-runtime$/u, replacement: packagePaths.facadeJsxDevRuntime },
    { find: /^sytui\/legacy-native$/u, replacement: packagePaths.legacyNative },
    {
      find: /^sytui\/legacy-native\/jsx-runtime$/u,
      replacement: packagePaths.legacyNativeJsxRuntime,
    },
    {
      find: /^sytui\/legacy-native\/jsx-dev-runtime$/u,
      replacement: packagePaths.legacyNativeJsxDevRuntime,
    },
    { find: /^@sytui\/spec$/u, replacement: packagePaths.spec },
    {
      find: /^@sytui\/core\/_private\/native-background-trace$/u,
      replacement: packagePaths.coreNativeBackgroundTrace,
    },
    {
      find: /^@sytui\/core\/_private\/interaction-admission$/u,
      replacement: packagePaths.coreInteractionAdmission,
    },
    { find: /^@sytui\/core$/u, replacement: packagePaths.core },
    { find: /^@sytui\/controllers$/u, replacement: packagePaths.controllers },
    { find: /^@sytui\/jsx$/u, replacement: packagePaths.jsx },
    { find: /^@sytui\/jsx\/jsx-runtime$/u, replacement: packagePaths.jsxRuntime },
    { find: /^@sytui\/jsx\/jsx-dev-runtime$/u, replacement: packagePaths.jsxDevRuntime },
    { find: /^@sytui\/ui$/u, replacement: packagePaths.ui },
    {
      find: /^@sytui\/host-node\/_private\/render-publication$/u,
      replacement: fileURLToPath(
        new URL("./packages/sytui-host-node/src/render-publication-private.ts", import.meta.url),
      ),
    },
    { find: /^@sytui\/host-node$/u, replacement: packagePaths.hostNode },
    { find: /^@sytui\/testing$/u, replacement: packagePaths.testing },
  ];
}

export function workspaceOxcJsxOptions(
  command: "serve" | "build",
  importSource = "@sytui/jsx",
): OxcOptions {
  return {
    jsx: {
      runtime: "automatic",
      importSource,
      development: command === "serve",
    },
  };
}

export default defineConfig(({ command }) => ({
  oxc: workspaceOxcJsxOptions(command),
  test: {
    environment: "node",
    testTimeout: 30_000,
    hookTimeout: 30_000,
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,
  },
  resolve: {
    alias: workspaceSourceAliases(),
  },
}));
