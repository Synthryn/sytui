import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import {
  cpSync,
  readFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { assertReactCompatibility } from "../../src/react/compatibility.ts";
import { packageRoot, repoRoot } from "../support/paths.ts";

const packageManifest: unknown = JSON.parse(
  readFileSync(join(packageRoot, "package.json"), "utf8"),
);
const dependencyNames =
  typeof packageManifest === "object" &&
  packageManifest !== null &&
  "dependencies" in packageManifest &&
  typeof packageManifest.dependencies === "object" &&
  packageManifest.dependencies !== null
    ? Object.keys(packageManifest.dependencies)
    : [];

const reactModule: unknown = createRequire(import.meta.url)(
  join(repoRoot, "node_modules", "react"),
);
const reactExports =
  typeof reactModule === "object" && reactModule !== null ? Object.keys(reactModule) : [];

describe("React runtime compatibility", () => {
  it("accepts the installed supported pair and stable React 19 updates", () => {
    expect(() => assertReactCompatibility()).not.toThrow();
    expect(() => assertReactCompatibility("19.3.0", "0.34.0")).not.toThrow();
    expect(() => assertReactCompatibility("19.4.2", "0.34.0")).not.toThrow();
  });

  it.each([
    ["18.3.0", "0.34.0"],
    ["19.2.0", "0.34.0"],
    ["20.0.0", "0.34.0"],
    ["19.3.0-canary", "0.34.0"],
    ["19.3.0", "0.33.0"],
    ["19.3.0", "0.34.1"],
    [null, null],
  ])("rejects react %s / reconciler %s with a stable remedy", (react, reconciler) => {
    expect(() => assertReactCompatibility(react, reconciler)).toThrowError(
      expect.objectContaining({
        code: "SYTUI_REACT_INCOMPATIBLE_VERSION",
        message:
          "SyTUI React compatibility error: requires react >=19.3.0 <20 and react-reconciler 0.34.0.",
        remedy:
          "Install react@19.3.0 and react-reconciler@0.34.0, remove incompatible overrides, and reinstall sytui.",
      }),
    );
  });

  it("rejects an installed React 17 without useSyncExternalStore from the public entrypoint", () => {
    const directory = mkdtempSync(fileURLToPath(new URL("./react17-", import.meta.url)));
    try {
      writeFileSync(
        join(directory, "package.json"),
        JSON.stringify({ name: "consumer", type: "module" }),
      );
      const modules = join(directory, "node_modules");
      const facade = join(modules, "@synthryn/sytui");
      const react = join(modules, "react");
      mkdirSync(facade, { recursive: true });
      mkdirSync(react, { recursive: true });
      cpSync(join(packageRoot, "dist"), join(facade, "dist"), { recursive: true });
      cpSync(join(packageRoot, "package.json"), join(facade, "package.json"));
      // The package root files an install ships next to `dist` (the provenance schema loads with the native addon).
      for (const file of ["native-artifacts.json", "native-provenance-schema.json"]) {
        cpSync(join(packageRoot, file), join(facade, file));
      }
      writeFileSync(
        join(react, "package.json"),
        JSON.stringify({
          name: "react",
          version: "17.0.2",
          type: "module",
          exports: "./index.js",
        }),
      );
      writeFileSync(
        join(react, "index.js"),
        [
          'import { createRequire } from "node:module";',
          `const real = createRequire(import.meta.url)(${JSON.stringify(join(repoRoot, "node_modules", "react"))});`,
          // React 17 lacks useSyncExternalStore; everything else keeps the named exports the dist links against.
          ...reactExports
            .filter((name) => name !== "version" && name !== "useSyncExternalStore")
            .map((name) => `export const ${name} = real.${name};`),
          'export const version = "17.0.2";',
        ].join("\n"),
      );
      // Every runtime dependency except the React under test resolves, so the guard (not a missing package) rejects.
      for (const name of dependencyNames) {
        const target = join(modules, name);
        mkdirSync(dirname(target), { recursive: true });
        symlinkSync(join(repoRoot, "node_modules", name), target);
      }
      const result = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `
        import assert from "node:assert/strict";
        await assert.rejects(import("@synthryn/sytui"), (error) => {
          assert.equal(error.code, "SYTUI_REACT_INCOMPATIBLE_VERSION");
          assert.match(error.remedy, /Install react@19\\.3\\.0 and react-reconciler@0\\.34\\.0/u);
          return true;
        });
      `,
        ],
        { cwd: directory, encoding: "utf8" },
      );
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
