import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import quarantine from "../../scripts/check/quarantine.json" with { type: "json" };
import {
  sytuiVitestTestDefaults,
  workspaceOxcJsxOptions,
  workspaceSourceAliases,
} from "../../vitest.base.ts";

const AREAS = ["spec", "core", "controllers", "jsx", "host", "react", "conformance"] as const;
const TEST_FILES = ["test/**/*.test.ts", "test/**/*.test.tsx"];

// Timing-sensitive tests listed in scripts/check/quarantine.json run only from `run-quarantine.mjs`.
const QUARANTINED: string[] =
  process.env.SYTUI_TEST_QUARANTINE === "include"
    ? []
    : quarantine.tests
        .filter(({ runner, path }) => runner === "vitest" && path.startsWith("packages/sytui/"))
        .map(({ path }) => path.slice("packages/sytui/".length));

const controllersSuite = process.env.SYTUI_TEST_CONTROLLERS_SUITE;
const controllersStress = process.env.SYTUI_TEST_CONTROLLERS_STRESS === "1";
const controllersFull = controllersSuite === "all";
const conformanceProfile = readConformanceProfile();

function area(name: (typeof AREAS)[number]): {
  include: string[];
  exclude?: string[];
} {
  if (name === "controllers") {
    return {
      include: [
        controllersStress && !controllersFull
          ? "test/controllers/**/*.stress.test.ts"
          : "test/controllers/**/*.test.ts",
      ],
      exclude: controllersStress || controllersFull ? [] : ["test/controllers/**/*.stress.test.ts"],
    };
  }
  if (name === "conformance") {
    return {
      include:
        conformanceProfile === "stress"
          ? ["test/conformance/**/*.stress.test.ts"]
          : ["test/conformance/**/*.test.ts", "test/conformance/**/*.test.mjs"],
      exclude: conformanceProfile === "fast" ? ["test/conformance/**/*.stress.test.ts"] : [],
    };
  }
  return {
    include: [`test/${name}/**/*.test.ts`, `test/${name}/**/*.test.tsx`],
  };
}

function withQuarantine(config: { include: string[]; exclude?: string[] }): {
  include: string[];
  exclude?: string[];
} {
  return QUARANTINED.length === 0
    ? config
    : { ...config, exclude: [...(config.exclude ?? []), ...QUARANTINED] };
}

const { include: _include, ...rootDefaults } = sytuiVitestTestDefaults(TEST_FILES);

export default defineConfig(({ command }) => ({
  oxc: workspaceOxcJsxOptions(command),
  resolve: {
    alias: [
      {
        find: /^@sytui-test\/native-jsx\/(.+)$/u,
        replacement: fileURLToPath(new URL("./test/support/native-jsx/$1.ts", import.meta.url)),
      },
      ...workspaceSourceAliases(),
    ],
  },
  test: {
    // Each project owns its `include`: a root-level list would merge into every project.
    ...rootDefaults,
    projects: [
      {
        extends: true,
        test: {
          name: "facade",
          include: TEST_FILES,
          exclude: [
            ...AREAS.map((name) => `test/${name}/**`),
            "test/support/**",
            "test/fixtures/**",
            "**/node_modules/**",
            ...QUARANTINED,
          ],
        },
      },
      {
        extends: true,
        test: {
          name: "types",
          include: [],
          typecheck: {
            enabled: true,
            only: true,
            include: ["test/**/*.test-d.ts"],
            tsconfig: "./tsconfig.json",
          },
        },
      },
      ...AREAS.map((name) => ({
        extends: true as const,
        test: {
          name,
          ...withQuarantine(area(name)),
          ...(name === "host" ? { fileParallelism: false } : {}),
          ...(name === "host" || name === "react" || name === "conformance"
            ? { testTimeout: 30_000 }
            : {}),
        },
      })),
    ],
  },
}));

function readConformanceProfile(): "all" | "fast" | "stress" {
  const configured = process.env.SYTUI_TEST_PROFILE;
  if (configured === "all" || configured === "fast" || configured === "stress") return configured;
  if (configured !== undefined) {
    throw new Error("SYTUI_TEST_PROFILE must be all, fast, or stress");
  }
  return process.env.SYTUI_TEST_STRESS === "1" ? "stress" : "fast";
}
