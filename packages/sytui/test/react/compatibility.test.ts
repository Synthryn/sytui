import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { assertReactCompatibility } from "../../src/react/compatibility.ts";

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
          "Install react@19.3.0 and react-reconciler@0.34.0, remove incompatible overrides, and reinstall @sytui/react.",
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
      const facade = join(modules, "@sytui/react");
      const react = join(modules, "react");
      mkdirSync(facade, { recursive: true });
      mkdirSync(react, { recursive: true });
      cpSync(new URL("../dist", import.meta.url), join(facade, "dist"), { recursive: true });
      cpSync(new URL("../../package.json", import.meta.url), join(facade, "package.json"));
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
        'export const version = "17.0.2"; export function createContext() {}',
      );
      for (const name of ["@sytui/core", "@sytui/jsx", "react-reconciler"]) {
        symlinkSync(
          fileURLToPath(new URL(`../../../node_modules/${name}`, import.meta.url)),
          join(modules, name),
        );
      }
      const result = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `
        import assert from "node:assert/strict";
        await assert.rejects(import("../../src/react/index.ts"), (error) => {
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
