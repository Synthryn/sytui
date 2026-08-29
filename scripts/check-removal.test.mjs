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

void test("rejects every retired archive stem with JavaScript, declaration, and map suffixes", () => {
  for (const path of REMOVAL_RULES.paths.filter((value) => value.includes("/src/"))) {
    const stem = moduleStem(path);
    for (const extension of [".js", ".d.ts", ".map"]) {
      assert.throws(
        () => assertPackedRemoval("fixture", new Set([`package/dist/${stem}${extension}`])),
        /removed engine module/u,
        `${stem}${extension}`,
      );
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

void test("allows diagnostic cell dimensions without allowing a retired export", () => {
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

  const widthName = ["cell", "Width"].join("");
  const fixture = packedFixture(`export const leaked = ${widthName};`);
  assert.throws(
    () => assertPackedRemoval("@sytui/testing", fixture.files, fixture.contents),
    /removed symbol/u,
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
