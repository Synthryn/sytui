import { defineConfig } from "vitest/config";
import {
  sytuiVitestTestDefaults,
  workspaceOxcJsxOptions,
  workspaceSourceAliases,
} from "./vitest.base.ts";

export function sytuiRootOxcOptions(
  command: "serve" | "build",
): ReturnType<typeof workspaceOxcJsxOptions> {
  return workspaceOxcJsxOptions(command, "sytui/legacy-native");
}

export default defineConfig(({ command }) => ({
  oxc: sytuiRootOxcOptions(command),
  resolve: {
    alias: workspaceSourceAliases(),
  },
  test: {
    ...sytuiVitestTestDefaults(["test/**/*.test.ts", "test/**/*.test.tsx"]),
    reporters: process.env.GITHUB_ACTIONS ? ["dot", "github-actions"] : ["dot"],
    silent: "passed-only",
  },
}));
