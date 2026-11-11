import { fileURLToPath } from "node:url";

import { transformWithOxc } from "vite";
import { describe, expect, it } from "vitest";
import buildConfig from "../tsconfig.build.json" with { type: "json" };
import vitestConfig from "../vitest.config.ts";

const VITEST_CONFIG_URL = new URL("../vitest.config.ts", import.meta.url);
const JSX_PROBE = `import { Button } from "sytui";
export const element = <><Button>agent console</Button></>;
`;
const builtOutput = (specifier: string): string =>
  fileURLToPath(new URL(specifier, VITEST_CONFIG_URL));

describe("agent-console JSX configuration", () => {
  it("keeps production JSX on the public built package runtime", () => {
    expect(buildConfig.compilerOptions).toMatchObject({
      jsx: "react-jsx",
      jsxImportSource: "sytui",
    });
    expect(buildConfig.compilerOptions.paths).toEqual({
      "@sytui/react": ["../../packages/sytui-react/dist/index.d.ts"],
      sytui: ["../../packages/sytui/dist/index.d.ts"],
      "sytui/jsx-runtime": ["../../packages/sytui/dist/jsx-runtime.d.ts"],
      "sytui/jsx-dev-runtime": ["../../packages/sytui/dist/jsx-dev-runtime.d.ts"],
      "sytui/testing": ["../../packages/sytui/dist/testing.d.ts"],
    });
  });

  it("emits exact Oxc runtimes for a focused public component", async () => {
    const oxc = vitestConfig.oxc;
    if (oxc === undefined || oxc === false) {
      throw new Error("Oxc configuration is required");
    }
    const jsx = oxc.jsx;
    if (typeof jsx !== "object" || jsx === null) {
      throw new Error("Automatic JSX configuration is required");
    }
    expect(jsx).toEqual({
      development: true,
      importSource: "sytui",
      runtime: "automatic",
    });

    expect(vitestConfig.resolve?.alias).toEqual([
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
      { find: /^sytui$/u, replacement: builtOutput("../../packages/sytui/dist/index.bundle.js") },
    ]);

    const filename = "agent-console-jsx-config-probe.tsx";
    const development = await transformWithOxc(JSX_PROBE, filename, { jsx });
    const production = await transformWithOxc(JSX_PROBE, filename, {
      jsx: { ...jsx, development: false },
    });
    expect(development.code).toMatch(/from ["']sytui\/jsx-dev-runtime["']/u);
    expect(development.code).not.toMatch(/from ["']sytui\/jsx-runtime["']/u);
    expect(production.code).toMatch(/from ["']sytui\/jsx-runtime["']/u);
    expect(production.code).not.toMatch(/from ["']sytui\/jsx-dev-runtime["']/u);
  });
});
