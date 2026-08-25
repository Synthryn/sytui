import { defineConfig } from "vitest/config";
import { sytuiVitestTestDefaults, workspaceSourceAliases } from "./vitest.base.ts";

export default defineConfig({
  resolve: {
    alias: workspaceSourceAliases(),
  },
  test: {
    ...sytuiVitestTestDefaults(["test/**/*.test.ts", "test/**/*.test.tsx"]),
    reporters: process.env.GITHUB_ACTIONS ? ["dot", "github-actions"] : ["dot"],
    silent: "passed-only",
  },
});
