import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import {
  assertPackedRemoval,
  assertRepositoryRemoval,
  REMOVAL_RULES,
  TASK_156_REMOVAL_RULES,
  TASK_157_REMOVAL_RULES,
} from "./check-removal.mjs";

const ROOT = join(import.meta.dirname, "..");

function moduleStem(path) {
  return basename(path).replace(/\.tsx?$/u, "");
}

function packedFixture(contents = "export {};") {
  return {
    files: new Set(["package/dist/index.js"]),
    contents: new Map([["package/dist/index.js", contents]]),
  };
}

const MODULE_SUFFIXES = Object.freeze([
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".mts",
  ".cts",
  ".jsx",
  ".tsx",
  ".d.ts",
  ".d.mts",
  ".d.cts",
  ".js.map",
  ".mjs.map",
  ".cjs.map",
  ".d.ts.map",
  ".d.mts.map",
  ".d.cts.map",
]);

void test("rejects every retired archive stem with JavaScript, declaration, and map suffixes", () => {
  for (const path of REMOVAL_RULES.paths.filter((value) => value.includes("/src/"))) {
    const stem = moduleStem(path);
    for (const extension of MODULE_SUFFIXES) {
      assert.throws(
        () => assertPackedRemoval("fixture", new Set([`package/dist/${stem}${extension}`])),
        /removed engine module/u,
        `${stem}${extension}`,
      );
    }
  }
});

void test("rejects cell, output, and projection archive stems with every module suffix", () => {
  for (const rules of [TASK_156_REMOVAL_RULES, TASK_157_REMOVAL_RULES]) {
    for (const path of rules.paths.filter((value) => value.includes("/src/"))) {
      const stem = moduleStem(path);
      for (const extension of MODULE_SUFFIXES) {
        assert.throws(
          () => assertPackedRemoval("fixture", new Set([`package/dist/${stem}${extension}`])),
          /removed engine module/u,
          `${stem}${extension}`,
        );
      }
    }
  }
});

void test("rejects adversarial retired symbols and module imports in packed text", () => {
  for (const symbol of REMOVAL_RULES.symbols) {
    const fixture = packedFixture(`export const ${symbol} = 1;`);
    assert.throws(
      () => assertPackedRemoval("fixture", fixture.files, fixture.contents),
      /removed symbol/u,
      symbol,
    );
  }
  for (const symbol of TASK_156_REMOVAL_RULES.symbols) {
    const fixture = packedFixture(`export const ${symbol} = 1;`);
    assert.throws(
      () => assertPackedRemoval("fixture", fixture.files, fixture.contents),
      /removed symbol/u,
      symbol,
    );
  }
  for (const moduleName of REMOVAL_RULES.modules) {
    const fixture = packedFixture(`import ${JSON.stringify(`@sytui/core/${moduleName}.js`)};`);
    assert.throws(
      () => assertPackedRemoval("fixture", fixture.files, fixture.contents),
      /removed module/u,
      moduleName,
    );
  }
  for (const moduleName of TASK_156_REMOVAL_RULES.modules) {
    const fixture = packedFixture(`import ${JSON.stringify(`./${moduleName}.js`)};`);
    assert.throws(
      () => assertPackedRemoval("fixture", fixture.files, fixture.contents),
      /removed module/u,
      moduleName,
    );
  }
});

void test("rejects URL-based module loaders with relative paths", () => {
  const moduleName = TASK_157_REMOVAL_RULES.modules.find((value) => value === "render");
  assert.equal(moduleName, "render");
  for (const source of [
    `new URL("./${moduleName}.js", import.meta.url);`,
    `import.meta.resolve("../${moduleName}.mts");`,
    `import.meta.resolve("../${moduleName}.d.ts.map");`,
  ]) {
    assert.throws(
      () =>
        assertPackedRemoval(
          "fixture",
          new Set(["package/dist/index.js"]),
          new Map([["package/dist/index.js", source]]),
        ),
      /removed module/u,
      source,
    );
  }
});

void test("rejects URL-based loaders for legacy core modules in packed output", () => {
  const moduleName = REMOVAL_RULES.modules.find((value) => value === "layout");
  assert.equal(moduleName, "layout");
  assert.throws(
    () =>
      assertPackedRemoval(
        "@sytui/core",
        new Set(["package/dist/index.js"]),
        new Map([["package/dist/index.js", `new URL("./${moduleName}.js", import.meta.url);`]]),
      ),
    /removed module/u,
  );
});

void test("allows diagnostic cell dimensions without allowing a retired export", () => {
  const widthName = ["cell", "Width"].join("");
  const contents = new Map(
    ["diagnostics-capture.ts", "diagnostics-visual-types.ts", "diagnostics-visual.ts"].map(
      (fileName) => [
        `package/dist/${fileName.replace(/\.ts$/u, ".js")}`,
        readFileSync(join(ROOT, "packages/sytui-testing/src", fileName), "utf8"),
      ],
    ),
  );
  assert.doesNotThrow(() =>
    assertPackedRemoval("@sytui/testing", new Set(contents.keys()), contents),
  );

  const fixture = packedFixture(`export const leaked = ${widthName};`);
  assert.throws(
    () => assertPackedRemoval("@sytui/testing", fixture.files, fixture.contents),
    /removed symbol/u,
  );

  const emittedCapture = new Map([
    [
      "package/dist/diagnostics-capture.js",
      [
        `const requestedCellWidth = checkedCellSize(options.${widthName} ?? 1);`,
        `function paintSpans(frame, options, pixels, pixelWidth, pixelHeight, ${widthName}, cellHeight, budget) {`,
        `  const x = cell * ${widthName};`,
        "}",
      ].join("\n"),
    ],
  ]);
  assert.doesNotThrow(() =>
    assertPackedRemoval("@sytui/testing", new Set(emittedCapture.keys()), emittedCapture),
  );
  emittedCapture.set("package/dist/diagnostics-capture.js", `const leaked = ${widthName};\n`);
  assert.throws(
    () => assertPackedRemoval("@sytui/testing", new Set(emittedCapture.keys()), emittedCapture),
    /removed symbol/u,
  );
});

void test("distinguishes semantic UI layout modules from the retired core module", () => {
  const solveLayoutName = ["solve", "Layout"].join("");
  const files = new Set(["package/dist/layout.js", "package/dist/layout-primitives.js"]);
  const contents = new Map([
    ["package/dist/layout.js", 'export const column = () => ({ direction: "column" });\n'],
    ["package/dist/layout-primitives.js", "export const Stack = () => null;\n"],
  ]);
  assert.doesNotThrow(() => assertPackedRemoval("@sytui/ui", files, contents));
  assert.throws(
    () =>
      assertPackedRemoval(
        "@sytui/ui",
        files,
        new Map([["package/dist/layout.js", `export function ${solveLayoutName}() {}\n`]]),
      ),
    /removed symbol/u,
  );
  assert.throws(
    () => assertPackedRemoval("@sytui/core", new Set(["package/dist/layout.js"])),
    /removed engine module/u,
  );
  const coreSemanticFiles = new Set([
    "package/dist/render-artifacts.js",
    "package/dist/render-state.js",
    "package/dist/scene-admission.js",
  ]);
  assert.doesNotThrow(() => assertPackedRemoval("@sytui/core", coreSemanticFiles));
  assert.throws(
    () => assertPackedRemoval("@sytui/core", new Set(["package/dist/render.js"])),
    /removed engine module/u,
  );
});

void test("keeps source allowances narrow instead of exempting a whole file", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-removal-source-"));
  try {
    const path = join(fixture, "packages/sytui-testing/test/dirty-equivalence.test.ts");
    const frameModule = TASK_156_REMOVAL_RULES.modules.find((value) => value.length === 5);
    const framePath = TASK_156_REMOVAL_RULES.paths.find((value) =>
      value.endsWith(`/${frameModule}.ts`),
    );
    assert.equal(typeof frameModule, "string");
    assert.equal(typeof framePath, "string");
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(
      path,
      [
        "const TEST_IMPLEMENTATION = Object.freeze({",
        `  sourcePaths: Object.freeze([${JSON.stringify(framePath)}]),`,
        "});",
      ].join("\n"),
    );
    assert.doesNotThrow(() => assertRepositoryRemoval(fixture));
    writeFileSync(path, `${readFileSync(path, "utf8")}\nimport "./${frameModule}.js";\n`);
    assert.throws(() => assertRepositoryRemoval(fixture), /removed module/u);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});
