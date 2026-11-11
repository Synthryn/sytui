import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { assertRetainedHostRemoval } from "../../../../scripts/check/check-retained-host-removal.mjs";

const PACKAGE_ROOT = new URL("../..", import.meta.url);
const RETIRED_MODULES = Object.freeze([
  "src/core/faulting-writer.ts",
  "src/core/lifecycle-state-support.ts",
  "src/core/lifecycle-state.ts",
  "src/core/lifecycle-types.ts",
  "src/core/lifecycle.ts",
  "src/core/memory-host-support.ts",
  "src/core/memory-host-types.ts",
  "src/core/memory-host.ts",
  "src/core/memory-terminal.ts",
]);
const RETIRED_ARTIFACTS = Object.freeze([
  "dist/core/faulting-writer.js",
  "dist/core/faulting-writer.d.ts",
  "dist/core/faulting-writer.js.map",
  "dist/core/lifecycle-state-support.js",
  "dist/core/lifecycle-state-support.d.ts",
  "dist/core/lifecycle-state-support.js.map",
  "dist/core/lifecycle-state.js",
  "dist/core/lifecycle-state.d.ts",
  "dist/core/lifecycle-state.js.map",
  "dist/core/lifecycle-types.js",
  "dist/core/lifecycle-types.d.ts",
  "dist/core/lifecycle-types.js.map",
  "dist/core/lifecycle.js",
  "dist/core/lifecycle.d.ts",
  "dist/core/lifecycle.js.map",
  "dist/core/memory-host-support.js",
  "dist/core/memory-host-support.d.ts",
  "dist/core/memory-host-support.js.map",
  "dist/core/memory-host-types.js",
  "dist/core/memory-host-types.d.ts",
  "dist/core/memory-host-types.js.map",
  "dist/core/memory-host.js",
  "dist/core/memory-host.d.ts",
  "dist/core/memory-host.js.map",
  "dist/core/memory-terminal.js",
  "dist/core/memory-terminal.d.ts",
  "dist/core/memory-terminal.js.map",
]);
const RETIRED_EXPORTS = Object.freeze([
  "FaultingWriter",
  "MemoryHost",
  "MemoryTerminal",
  "createFaultingWriter",
  "createMemoryHost",
  "createMemoryTerminal",
  "createRetainedHost",
  "createRetainedHostState",
  "reduceRetainedHostState",
]);

test("retained host source and compiled modules stay deleted", () => {
  for (const modulePath of [...RETIRED_MODULES, ...RETIRED_ARTIFACTS]) {
    assert.equal(
      existsSync(new URL(modulePath, PACKAGE_ROOT)),
      false,
      `retired core module still exists: ${modulePath}`,
    );
  }
});

test("compiled core entrypoint keeps retired host exports private", async () => {
  const core = await import("../../dist/core/index.js");
  for (const name of RETIRED_EXPORTS) {
    assert.equal(name in core, false, `retired core export is still public: ${name}`);
  }
});

test("retained host guard scans live identifiers inside template interpolations", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-retained-host-"));
  try {
    const sourceDirectory = join(root, "packages", "sytui", "src", "core");
    mkdirSync(sourceDirectory, { recursive: true });
    writeFileSync(
      join(sourceDirectory, "template-interpolation.ts"),
      ["const removed = `${", "RetainedHost", "}`;\n"].join(""),
    );
    assert.throws(() => assertRetainedHostRemoval(root), new RegExp(["Retained", "Host"].join("")));
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("retained host guard reports parser errors instead of scanning partial trees", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-retained-host-"));
  try {
    const sourceDirectory = join(root, "packages", "sytui", "src", "core");
    mkdirSync(sourceDirectory, { recursive: true });
    writeFileSync(join(sourceDirectory, "invalid.ts"), "const =;\n");
    assert.throws(
      () => assertRetainedHostRemoval(root),
      /could not parse source file.*invalid\.ts.*Unexpected token/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("retained host guard parses module forms and generated declarations without string false positives", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-retained-host-"));
  try {
    const sourceDirectory = join(root, "packages", "sytui", "src", "core");
    const artifactDirectory = join(root, "packages", "sytui", "dist", "core");
    mkdirSync(sourceDirectory, { recursive: true });
    mkdirSync(artifactDirectory, { recursive: true });
    writeFileSync(
      join(sourceDirectory, "negative.ts"),
      [
        "/* RetainedHost */",
        "const text = 'RetainedHost';",
        "const importText = \"import './memory-host';\";",
        "const moduleRecord = { from: './memory-host' };",
        "// require('./memory-host');",
        "const template = `RetainedHost`;",
        "const expression = `${'RetainedHost'}`;",
        "const pattern = /RetainedHost/;",
        "if (true) /RetainedHost/.test('');",
        "const property = object.require('./memory-host');\n",
      ].join("\n"),
    );
    const staticImports = [
      'import named from "./memory-host";',
      'import { named } from "./memory-host";',
      'import * as named from "./memory-host";',
      'import type { named } from "./memory-host";',
    ];
    for (const [index, statement] of staticImports.entries()) {
      const path = join(sourceDirectory, `static-${index}.ts`);
      writeFileSync(path, `${statement}\n`);
      assert.throws(() => assertRetainedHostRemoval(root), /module import remains/u);
      rmSync(path);
    }
    writeFileSync(join(sourceDirectory, "side-effect.ts"), 'import "./memory-host";\n');
    assert.throws(() => assertRetainedHostRemoval(root), /module import remains/u);
    rmSync(join(sourceDirectory, "side-effect.ts"));
    writeFileSync(join(sourceDirectory, "dynamic.ts"), 'void import("./memory-host");\n');
    assert.throws(() => assertRetainedHostRemoval(root), /module import remains/u);
    rmSync(join(sourceDirectory, "dynamic.ts"));
    writeFileSync(join(sourceDirectory, "exports.ts"), 'export * from "./memory-host";\n');
    assert.throws(() => assertRetainedHostRemoval(root), /module import remains/u);
    rmSync(join(sourceDirectory, "exports.ts"));
    writeFileSync(join(sourceDirectory, "require.ts"), 'const value = require("./memory-host");\n');
    assert.throws(() => assertRetainedHostRemoval(root), /module import remains/u);
    rmSync(join(sourceDirectory, "require.ts"));
    writeFileSync(
      join(sourceDirectory, "require-resolve.ts"),
      'const value = require.resolve("./memory-host");\n',
    );
    assert.throws(() => assertRetainedHostRemoval(root), /module import remains/u);
    rmSync(join(sourceDirectory, "require-resolve.ts"));
    writeFileSync(
      join(sourceDirectory, "module-require.ts"),
      'const value = module.require("./memory-host");\n',
    );
    assert.throws(() => assertRetainedHostRemoval(root), /module import remains/u);
    rmSync(join(sourceDirectory, "module-require.ts"));
    writeFileSync(join(artifactDirectory, "live.js"), "export const RetainedHost = true;\n");
    assert.throws(() => assertRetainedHostRemoval(root), /identifier remains/u);
    rmSync(join(artifactDirectory, "live.js"));
    writeFileSync(join(artifactDirectory, "live-import.js"), 'import "./memory-host";\n');
    assert.throws(() => assertRetainedHostRemoval(root), /module import remains/u);
    rmSync(join(artifactDirectory, "live-import.js"));
    writeFileSync(
      join(artifactDirectory, "live-import-type.d.ts"),
      'export type Host = import("./memory-host").MemoryHost;\n',
    );
    assert.throws(() => assertRetainedHostRemoval(root), /module import remains/u);
    rmSync(join(artifactDirectory, "live-import-type.d.ts"));
    writeFileSync(
      join(artifactDirectory, "live.d.ts"),
      "export declare const RetainedHost: string;\n",
    );
    assert.throws(() => assertRetainedHostRemoval(root), /identifier remains/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("retained host guard scans root scripts and configuration source", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-retained-host-"));
  try {
    const scriptsDirectory = join(root, "scripts");
    mkdirSync(scriptsDirectory, { recursive: true });
    writeFileSync(join(scriptsDirectory, "live.mjs"), 'import "@sytui/core/memory-host";\n');
    assert.throws(() => assertRetainedHostRemoval(root), /module import remains/u);
    rmSync(join(scriptsDirectory, "live.mjs"));

    writeFileSync(
      join(scriptsDirectory, "live-relative.mjs"),
      'import "../packages/sytui/src/core/memory-host";\n',
    );
    assert.throws(() => assertRetainedHostRemoval(root), /module import remains/u);
    rmSync(join(scriptsDirectory, "live-relative.mjs"));

    writeFileSync(
      join(root, "vitest.config.ts"),
      'void import("./packages/sytui/src/core/memory-host");\n',
    );
    assert.throws(() => assertRetainedHostRemoval(root), /module import remains/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("retained host guard preserves template imports and postfix division tokens", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-retained-host-"));
  try {
    const sourceDirectory = join(root, "packages", "sytui", "src", "core");
    mkdirSync(sourceDirectory, { recursive: true });
    const livePath = join(sourceDirectory, "live.ts");
    writeFileSync(livePath, "void import(`./memory-host`);\n");
    assert.throws(() => assertRetainedHostRemoval(root), /module import remains/u);

    writeFileSync(livePath, "const value = x++ / RetainedHost / 2;\n");
    assert.throws(() => assertRetainedHostRemoval(root), /identifier remains/u);

    writeFileSync(livePath, "const value = 1 as const / RetainedHost / 2;\n");
    assert.throws(() => assertRetainedHostRemoval(root), /identifier remains/u);

    writeFileSync(livePath, "if (true) { const value = 1; }\n/RetainedHost/.test('');\n");
    assert.doesNotThrow(() => assertRetainedHostRemoval(root));

    const jsxPath = join(sourceDirectory, "live.tsx");
    writeFileSync(jsxPath, "const element = <RetainedHost />;\n");
    assert.throws(() => assertRetainedHostRemoval(root), /identifier remains/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("retained host guard scans every packed artifact code file", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-retained-host-"));
  try {
    const packageDirectory = join(root, "packages", "fixture");
    mkdirSync(join(packageDirectory, "dist"), { recursive: true });
    writeFileSync(
      join(packageDirectory, "package.json"),
      JSON.stringify({
        name: "fixture",
        version: "0.0.0",
        private: true,
        files: ["dist"],
        type: "module",
      }),
    );
    for (const [directoryName, fileName] of [
      [".cache", "cached.js"],
      ["coverage", "covered.d.ts"],
      ["results", "result.tsx"],
    ]) {
      const directory = join(packageDirectory, "dist", directoryName);
      mkdirSync(directory, { recursive: true });
      const path = join(directory, fileName);
      writeFileSync(path, "export const RetainedHost = true;\n");
      assert.throws(() => assertRetainedHostRemoval(root), /identifier remains/u);
      rmSync(path);
    }
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("retained host guard ignores unrelated package and local same-name modules", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-retained-host-"));
  try {
    const sourceDirectory = join(root, "packages", "other", "src");
    mkdirSync(sourceDirectory, { recursive: true });
    writeFileSync(join(sourceDirectory, "lifecycle.ts"), 'export const lifecycle = "other";\n');
    writeFileSync(
      join(sourceDirectory, "use.ts"),
      ['import "./lifecycle";', 'import "@other/lifecycle";\n'].join("\n"),
    );
    assert.doesNotThrow(() => assertRetainedHostRemoval(root));
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
