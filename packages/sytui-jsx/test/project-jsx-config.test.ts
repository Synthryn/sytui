import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { transformWithOxc } from "vite";
import { describe, expect, it } from "vitest";
import { sytuiRootOxcOptions } from "../../../vitest.config.ts";
import { workspaceOxcJsxOptions, workspaceSourceAliases } from "../../../vitest.base.ts";

const projectRoot = fileURLToPath(new URL("../../../", import.meta.url));
const require = createRequire(import.meta.url);
const typescriptRoot = dirname(dirname(require.resolve("typescript")));
const typescriptCli = join(typescriptRoot, "bin/tsc");
const source = "export const view = <View />;\nfunction View() { return null; }\n";

type ProjectConfig = "tsconfig.sytui.json" | "tsconfig.json";

function emitWithTypeScript(projectConfig: ProjectConfig): string {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-jsx-config-"));

  try {
    const sourcePath = join(temporaryDirectory, "source.tsx");
    const configPath = join(temporaryDirectory, "tsconfig.json");
    const outputDirectory = join(temporaryDirectory, "dist");
    writeFileSync(join(temporaryDirectory, "package.json"), '{"type":"module"}\n');
    writeFileSync(sourcePath, source);
    writeFileSync(
      configPath,
      JSON.stringify({
        extends: join(projectRoot, projectConfig),
        compilerOptions: {
          noEmit: false,
          noCheck: true,
          noResolve: true,
          noEmitOnError: true,
          types: [],
          rootDir: temporaryDirectory,
          outDir: outputDirectory,
        },
        include: [sourcePath],
      }),
    );

    const result = spawnSync(
      process.execPath,
      [typescriptCli, "--project", configPath, "--pretty", "false", "--listEmittedFiles"],
      { encoding: "utf8", timeout: 15_000 },
    );
    if (result.error !== undefined) throw result.error;
    if (result.status !== 0) {
      throw new Error(
        `TypeScript JSX emission failed (${String(result.status)}): ${result.stderr}${result.stdout}`,
      );
    }
    const emittedFiles = result.stdout
      .split("\n")
      .filter((line) => line.startsWith("TSFILE: "))
      .map((line) => line.slice("TSFILE: ".length).trim());
    expect(emittedFiles.length).toBeGreaterThan(0);
    for (const emittedFile of emittedFiles) {
      const outputPath = relative(realpathSync(outputDirectory), realpathSync(emittedFile));
      expect(isAbsolute(outputPath)).toBe(false);
      expect(outputPath === ".." || outputPath.startsWith(`..${sep}`)).toBe(false);
    }
    return readFileSync(join(outputDirectory, "source.js"), "utf8");
  } finally {
    rmSync(temporaryDirectory, { recursive: true });
  }
}

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJsonRecord(path: string): Record<string, unknown> {
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isJsonRecord(value)) {
    throw new Error(`${path} must contain a JSON object`);
  }
  return value;
}

function aliasTarget(specifier: string): string | undefined {
  return workspaceSourceAliases().find(({ find }) => find.test(specifier))?.replacement;
}

describe("project JSX configuration", () => {
  it.each([
    ["tsconfig.sytui.json", "@sytui/jsx/jsx-runtime"],
    ["tsconfig.json", "sytui/legacy-native/jsx-runtime"],
  ] as const)("TypeScript emits the configured %s JSX runtime", (config, runtime) => {
    expect(emitWithTypeScript(config)).toContain(`from "${runtime}"`);
  });

  it("keeps public and internal source aliases exact", () => {
    expect(aliasTarget("sytui")).toBe(join(projectRoot, "packages/sytui/src/index.ts"));
    expect(aliasTarget("sytui/jsx-runtime")).toBe(
      join(projectRoot, "packages/sytui/src/jsx-runtime.ts"),
    );
    expect(aliasTarget("sytui/jsx-dev-runtime")).toBe(
      join(projectRoot, "packages/sytui/src/jsx-dev-runtime.ts"),
    );
    expect(aliasTarget("sytui/legacy-native/jsx-runtime")).toBe(
      join(projectRoot, "packages/sytui/src/legacy-native/jsx-runtime.ts"),
    );
    expect(aliasTarget("sytui/legacy-native/jsx-dev-runtime")).toBe(
      join(projectRoot, "packages/sytui/src/legacy-native/jsx-dev-runtime.ts"),
    );
    expect(aliasTarget("@sytui/jsx")).toBe(join(projectRoot, "packages/sytui-jsx/src/index.ts"));
    expect(aliasTarget("@sytui/jsx/jsx-runtime")).toBe(
      join(projectRoot, "packages/sytui-jsx/src/jsx-runtime.ts"),
    );
    expect(aliasTarget("@sytui/jsx/jsx-dev-runtime")).toBe(
      join(projectRoot, "packages/sytui-jsx/src/jsx-dev-runtime.ts"),
    );
    expect(aliasTarget("sytui-extra")).toBeUndefined();
    expect(aliasTarget("@sytui/jsx-extra")).toBeUndefined();
  });

  it.each([
    ["public serve", sytuiRootOxcOptions("serve"), "sytui/legacy-native/jsx-dev-runtime"],
    ["public build", sytuiRootOxcOptions("build"), "sytui/legacy-native/jsx-runtime"],
    ["internal serve", workspaceOxcJsxOptions("serve"), "@sytui/jsx/jsx-dev-runtime"],
    ["internal build", workspaceOxcJsxOptions("build"), "@sytui/jsx/jsx-runtime"],
  ] as const)("Vite Oxc emits %s runtime imports", async (_mode, options, expectedRuntime) => {
    const transformed = await transformWithOxc(source, "project-jsx-config.tsx", options);
    expect(transformed.code).toMatch(new RegExp(`from\\s+["']${expectedRuntime}["']`, "u"));
  });

  it("keeps React TSX in the separate canonical checker", () => {
    const workspaceConfig = readJsonRecord(join(projectRoot, "tsconfig.sytui.json"));
    expect(workspaceConfig["compilerOptions"]).toMatchObject({
      paths: {
        "@sytui/react/jsx-runtime": ["./packages/sytui-react/src/jsx-runtime.ts"],
        "@sytui/react/jsx-dev-runtime": ["./packages/sytui-react/src/jsx-dev-runtime.ts"],
      },
    });
    const rootConfig = readJsonRecord(join(projectRoot, "tsconfig.json"));
    const rootExclude = rootConfig["exclude"];
    expect(rootExclude).toEqual(
      expect.arrayContaining([
        "**/dist/**",
        "**/node_modules/**",
        "packages/sytui-testing/fixtures/**/*.tsx",
        "packages/sytui-react/**",
      ]),
    );

    const reactConfig = readJsonRecord(join(projectRoot, "packages/sytui-react/tsconfig.json"));
    expect(reactConfig["include"]).toEqual(
      expect.arrayContaining(["src/**/*.tsx", "test/**/*.ts", "test/**/*.tsx"]),
    );

    const rootManifest = readJsonRecord(join(projectRoot, "package.json"));
    const scripts = rootManifest["scripts"];
    expect(scripts).toMatchObject({
      typecheck:
        "tsc -p tsconfig.json --noEmit && tsc -p packages/sytui-react/tsconfig.json --noEmit && tsc -p examples/tsconfig.json --noEmit",
    });
  });
});
