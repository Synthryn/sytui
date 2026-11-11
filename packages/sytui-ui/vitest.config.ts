import { defineConfig } from "vitest/config";
import { sytuiVitestTestDefaults } from "../sytui-vitest.ts";
import { workspaceSourceAliases } from "../../vitest.base.ts";

export default defineConfig({
  // Only the facade JSX runtime: the root tsconfig selects it, and the package export is gone.
  resolve: {
    alias: workspaceSourceAliases().filter(({ find }) =>
      find.test("sytui/legacy-native/jsx-dev-runtime"),
    ),
  },
  test: {
    ...sytuiVitestTestDefaults(["test/**/*.test.ts", "test/**/*.test.tsx"]),
    // The accessibility matrices render every catalogue example per viewport
    // (seconds of real work), which exceeds the 5s default on a loaded runner.
    testTimeout: 30_000,
  },
});
