import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as React from "react";
import { describe, expect, it } from "vitest";
import packageManifest from "../../package.json" with { type: "json" };
import { assertReactCompatibility } from "../../src/react/compatibility.ts";
import { packageRoot, repoRoot } from "../support/paths.ts";

const dependencyNames = Object.keys(packageManifest.dependencies);

const reactExports = Object.keys(React).filter((name) => name !== "default");

describe("React runtime compatibility", () => {
  it("accepts the installed supported pair and stable React 19 updates", () => {
    expect(() => assertReactCompatibility()).not.toThrow();
    expect(() => assertReactCompatibility("19.3.0", "0.34.0")).not.toThrow();
    expect(() => assertReactCompatibility("19.4.2", "0.34.0")).not.toThrow();
  });

  it.each([
    ["18.3.0", "0.34.0", "SyTUI needs React 19.3.0 or newer (below 20), found 18.3.0."],
    ["19.2.0", "0.34.0", "SyTUI needs React 19.3.0 or newer (below 20), found 19.2.0."],
    ["20.0.0", "0.34.0", "SyTUI needs React 19.3.0 or newer (below 20), found 20.0.0."],
    [
      "19.3.0-canary",
      "0.34.0",
      "SyTUI needs React 19.3.0 or newer (below 20), found 19.3.0-canary.",
    ],
    ["19.3.0", "0.33.0", "SyTUI needs react-reconciler 0.34.0, found 0.33.0."],
    ["19.3.0", "0.34.1", "SyTUI needs react-reconciler 0.34.0, found 0.34.1."],
    [null, null, "SyTUI needs React 19.3.0 or newer (below 20), found null."],
  ])("rejects react %s / reconciler %s and says what it found", (react, reconciler, message) => {
    const wanted = message.includes("react-reconciler")
      ? "react-reconciler@0.34.0"
      : "react@19.3.0";
    expect(() => assertReactCompatibility(react, reconciler)).toThrowError(
      expect.objectContaining({
        code: "SYTUI_REACT_INCOMPATIBLE_VERSION",
        message,
        remedy: `Install ${wanted}, remove incompatible overrides, and reinstall @synthryn/sytui.`,
      }),
    );
  });

  it("rejects an installed React 17 without useSyncExternalStore from the public entrypoint", () => {
    const directory = mkdtempSync(join(tmpdir(), "sytui-react17-"));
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
        symlinkSync(join(packageRoot, "node_modules", name), target);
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
          assert.match(error.remedy, /Install react@19\\.3\\.0/u);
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
