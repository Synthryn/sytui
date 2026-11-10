import { defineConfig } from "vitest/config";

const builtOutput = (specifier: string): string => new URL(specifier, import.meta.url).pathname;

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
        find: /^sytui\/_internal\/docs$/u,
        replacement: builtOutput("../../packages/sytui/dist/docs-internal.bundle.js"),
      },
      {
        find: /^sytui\/testing$/u,
        replacement: builtOutput("../../packages/sytui/dist/testing.bundle.js"),
      },
      { find: /^sytui$/u, replacement: builtOutput("../../packages/sytui/dist/index.bundle.js") },
    ],
  },
  test: {
    include: ["test/**/*.test.ts", "test/**/*.test.tsx"],
    testTimeout: 30_000,
  },
});
