import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs, {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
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
import {
  dynamicModuleReferenceNames,
  lexicalLegacyModuleReferenceNames,
  lexicalModuleReferenceNames,
  pairedModuleReferenceNames,
} from "./check-removal-dynamic.mjs";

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

function runGit(root, args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function assertDynamicParity(source, rejected) {
  const packed = packedFixture(source);
  const assertion = rejected ? assert.throws : assert.doesNotThrow;
  assertion(
    () => assertPackedRemoval("fixture", packed.files, packed.contents),
    rejected ? /removed module/u : undefined,
  );

  const root = mkdtempSync(join(tmpdir(), "sytui-removal-dynamic-parity-"));
  try {
    const path = join(root, "packages", "sytui-jsx", "src", "fixture.ts");
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, `${source}\n`);
    assertion(() => assertRepositoryRemoval(root), rejected ? /removed module/u : undefined);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
}

void test("paired removal scan matches standalone references across syntax and bounds", () => {
  const moduleNames = ["layout", "render", "unicode"];
  let nestedTemplate = 'void import("./layout.js")';
  for (let depth = 0; depth < 17; depth += 1) {
    nestedTemplate = "`${" + nestedTemplate + "}`";
  }
  const sources = [
    'void import("./layout.js?raw#snapshot");',
    'void import(`./${"render"}.mjs`);',
    'function load(require) { require("./unicode.js"); }\nvoid import("./retained.js");',
    [
      'const matcher = /import\\("\\.\\/layout\\.js"\\)/u;',
      '// void require("./render.js");',
      "const text = \"import('./unicode.js')\";",
      'const template = `import("./layout.js")`;',
    ].join("\n"),
    'void import("./" + dynamicStem + "unicode.js?raw#fragment");',
    'void new URL("./layout.js#fragment", import.meta.url);',
    'void import("./%ZZrender.js");',
    boundedLoader("render", 4_097),
    Array.from(
      { length: 513 },
      (_, index) => `void import("./retained-${String(index)}.js");`,
    ).join("\n"),
    nestedTemplate,
  ];
  const contexts = [
    { options: {}, legacy: false, allowRelative: false },
    { options: { legacyOnly: true }, legacy: true, allowRelative: false },
    { options: { allowRelative: true, legacyOnly: true }, legacy: true, allowRelative: true },
  ];

  for (const source of sources) {
    for (const context of contexts) {
      const paired = pairedModuleReferenceNames(source, moduleNames, context.options);
      const dynamic = dynamicModuleReferenceNames(source, moduleNames, context.options);
      const lexical = context.legacy
        ? lexicalLegacyModuleReferenceNames(source, moduleNames, context.allowRelative)
        : lexicalModuleReferenceNames(source, moduleNames);
      assert.deepEqual(paired.dynamic, dynamic, source);
      assert.deepEqual(paired.lexical, lexical, source);
    }
  }

  const relativeSource = 'void import("./layout.js");';
  const relativeRefused = pairedModuleReferenceNames(relativeSource, moduleNames, {
    legacyOnly: true,
  });
  const relativeAllowed = pairedModuleReferenceNames(relativeSource, moduleNames, {
    allowRelative: true,
    legacyOnly: true,
  });
  assert.deepEqual([...relativeRefused.dynamic], []);
  assert.deepEqual([...relativeRefused.lexical], []);
  assert.deepEqual([...relativeAllowed.dynamic], ["layout"]);
  assert.deepEqual([...relativeAllowed.lexical], ["layout"]);
});

function boundedLoader(moduleName, argumentLength) {
  const prefix = `void import(${moduleName}Module + "`;
  const suffix = `");`;
  const fillerLength = Math.max(0, argumentLength - prefix.length - suffix.length);
  return `${prefix}${"x".repeat(fillerLength)}${suffix}`;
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

void test("keeps dynamic loader discovery syntax-aware across substitutions and regexes", () => {
  const projectionModule = TASK_157_REMOVAL_RULES.modules.find((value) => value === "render");
  assert.equal(projectionModule, "render");
  const source = [
    "const matcher = /[//]/;",
    `const retiredPath = "./" +\n  "${projectionModule}.js";`,
    "void import(retiredPath);",
    `void import(\`./\${"${projectionModule}"}.js\`);`,
  ].join("\n");
  assertDynamicParity(source, true);
});

void test("does not report loader-shaped text in comments, regexes, or templates", () => {
  const projectionModule = TASK_157_REMOVAL_RULES.modules.find((value) => value === "render");
  assert.equal(projectionModule, "render");
  const source = [
    `if (true) /import("./${projectionModule}.js")/u.test(text);`,
    `// void import("./${projectionModule}.js");`,
    `const matcher = /import\\("\\.\\/${projectionModule}\\.js"\\)/;`,
    `const text = "void require('./${projectionModule}.js')";`,
    'void import("./retained.js");',
  ].join("\n");
  assertDynamicParity(source, false);
});

void test("resolves optional, computed, escaped, and immediate createRequire loaders", () => {
  const projectionModule = TASK_157_REMOVAL_RULES.modules.find((value) => value === "render");
  assert.equal(projectionModule, "render");
  const source = [
    `void require?.["resolve"]?.("./${projectionModule}.js");`,
    `void import?.meta?.["resolve"]?.("./${projectionModule}.js");`,
    String.raw`void requi\u0072e("./${projectionModule}.js");`,
    String.raw`void impo\u0072t.meta.resol\u0076e("./${projectionModule}.js");`,
    `void createRequire(import.meta.url)?.("./${projectionModule}.js");`,
    `void module.require("./${projectionModule}.js");`,
  ].join("\n");
  assertDynamicParity(source, true);
});

void test("tracks multiline bindings in source order and lexical scope", () => {
  const projectionModule = TASK_157_REMOVAL_RULES.modules.find((value) => value === "render");
  assert.equal(projectionModule, "render");
  assertDynamicParity(
    `const retiredPath = "./" +\n  "${projectionModule}.js";\nvoid import(retiredPath);`,
    true,
  );
  assertDynamicParity(
    `const retiredPath: string = "./${projectionModule}.js"\nlog(retiredPath)\nvoid import(retiredPath);`,
    true,
  );
  assertDynamicParity(
    `void import(retiredPath);\nconst retiredPath = "./${projectionModule}.js";`,
    false,
  );
  assertDynamicParity(
    `{ const retiredPath = "./${projectionModule}.js"; void import(retiredPath); }\nvoid import(retiredPath);`,
    true,
  );
  assertDynamicParity(
    `let retiredPath = "./${projectionModule}.js";\nretiredPath = "./retained.js";\nvoid import(retiredPath);`,
    false,
  );
  assertDynamicParity(
    `let retiredPath = "";\nretiredPath ||= "./${projectionModule}.js";\nvoid import(retiredPath);`,
    true,
  );
  assertDynamicParity(`/* var require; */\nrequire("./${projectionModule}.js");`, true);
  assertDynamicParity(`const text = "var require;";\nrequire("./${projectionModule}.js");`, true);
  assertDynamicParity(
    `function load({ require: value }, fallback = "require") {\n  require("./${projectionModule}.js");\n}`,
    true,
  );
});

void test("tracks every multi-declarator alias in repository and packed scans", () => {
  const projectionModule = TASK_157_REMOVAL_RULES.modules.find((value) => value === "render");
  assert.equal(projectionModule, "render");
  for (const declaration of ["const", "let", "var"]) {
    for (const source of [
      `${declaration} p = "./${projectionModule}.js", load = require; load(p);`,
      `${declaration} load = require, p = "./${projectionModule}.js"; load(p);`,
    ]) {
      assertDynamicParity(source, true);
    }
  }
});

void test("continues lightweight discovery after loader and expression bounds", () => {
  const projectionModule = TASK_157_REMOVAL_RULES.modules.find((value) => value === "render");
  assert.equal(projectionModule, "render");
  const retained = Array.from(
    { length: 512 },
    (_, index) => `void import("./retained-${String(index)}.js");`,
  );
  assertDynamicParity([...retained, `void import("./${projectionModule}.js");`].join("\n"), true);
  assertDynamicParity(boundedLoader(projectionModule, 4_096), true);
  assertDynamicParity(boundedLoader(projectionModule, 4_097), true);
});

void test("normalizes escaped path separators and bounded URL escapes", () => {
  const projectionModule = TASK_157_REMOVAL_RULES.modules.find((value) => value === "render");
  assert.equal(projectionModule, "render");
  assertDynamicParity(`void import(".\\\\${projectionModule}.js");`, true);
  assertDynamicParity(`void import("./%72ender.js");`, true);
  assertDynamicParity(`void import("./%ZZ${projectionModule}.js");`, false);
});

void test("rejects bounded static dynamic loaders in repository source", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-removal-dynamic-source-"));
  try {
    const sourceDirectory = join(root, "packages", "sytui-jsx", "src");
    mkdirSync(sourceDirectory, { recursive: true });
    const projectionModule = TASK_157_REMOVAL_RULES.modules.find((value) => value === "render");
    const sceneModule = TASK_157_REMOVAL_RULES.modules.find((value) => value === "scene");
    assert.equal(projectionModule, "render");
    assert.equal(sceneModule, "scene");
    const rejected = [
      `void import("./" + "${projectionModule}.js");`,
      `void import(\`./\${"${projectionModule}"}.js\`);`,
      `void import("./${projectionModule}.js?raw#snapshot");`,
      `void require("./${projectionModule}.js?raw");`,
      `void new URL("./" + "${sceneModule}.js#snapshot", import.meta.url);`,
      `void import.meta.resolve(\`./\${"${sceneModule}"}.js?raw\`);`,
      `const retiredPath = "./${projectionModule}.js?raw"; void import(retiredPath);`,
      `void import("./" + ${projectionModule}Module + ".js");`,
    ];
    for (const [index, source] of rejected.entries()) {
      const path = join(sourceDirectory, `dynamic-${String(index)}.ts`);
      writeFileSync(path, `${source}\n`);
      assert.throws(() => assertRepositoryRemoval(root), /removed module/u, source);
      rmSync(path);
    }
    writeFileSync(
      join(sourceDirectory, "benign.ts"),
      [
        'void import("./" + "retained.js");',
        'void import(`./${"retained"}.js?raw`);',
        'void require("./retained.js#snapshot");',
        'void new URL("./retained.js?raw", import.meta.url);',
        "void import.meta.resolve(`./${dynamicStem}.js`);",
      ].join("\n"),
    );
    assert.doesNotThrow(() => assertRepositoryRemoval(root));
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("rejects bounded static dynamic loaders in packed archives", () => {
  const files = new Set(["package/dist/index.js"]);
  const projectionModule = TASK_157_REMOVAL_RULES.modules.find((value) => value === "render");
  const sceneModule = TASK_157_REMOVAL_RULES.modules.find((value) => value === "scene");
  assert.equal(projectionModule, "render");
  assert.equal(sceneModule, "scene");
  const rejected = [
    `void import("./" + "${projectionModule}.js");`,
    `void import(\`./\${"${projectionModule}"}.js\`);`,
    `void import("./${projectionModule}.js?raw#snapshot");`,
    `void require("./${projectionModule}.js?raw");`,
    `void new URL("./" + "${sceneModule}.js#snapshot", import.meta.url);`,
    `void import.meta.resolve(\`./\${"${sceneModule}"}.js?raw\`);`,
    `const retiredPath = "./${projectionModule}.js?raw"; void import(retiredPath);`,
  ];
  for (const [index, source] of rejected.entries()) {
    assert.throws(
      () =>
        assertPackedRemoval(
          "fixture",
          files,
          new Map([[`package/dist/${String(index)}.js`, source]]),
        ),
      /removed module/u,
      source,
    );
  }
  const benign = [
    'void import("./" + "retained.js");',
    'void import(`./${"retained"}.js?raw`);',
    'void require("./retained.js#snapshot");',
    'void new URL("./retained.js?raw", import.meta.url);',
    "void import.meta.resolve(`./${dynamicStem}.js`);",
  ].join("\n");
  assert.doesNotThrow(() =>
    assertPackedRemoval("fixture", files, new Map([["package/dist/index.js", benign]])),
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

void test("allows only known diagnostic capture test dimensions", () => {
  const widthName = ["cell", "Width"].join("");
  const root = mkdtempSync(join(tmpdir(), "sytui-removal-diagnostic-capture-"));
  const path = join(root, "packages", "sytui-testing", "test", "diagnostics-capture.test.ts");
  const source = [
    "const cases = [",
    `  { cellHeight: 1, ${widthName}: 1, columns: 20, rows: 4, truncated: false },`,
    "];",
    `captureDiagnosticPng(frame, {`,
    `  ${widthName}: dimensions.${widthName},`,
    "});",
  ].join("\n");
  try {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, `${source}\n`);
    assert.doesNotThrow(() => assertRepositoryRemoval(root));
    writeFileSync(path, `${source}\nconst leaked = ${widthName};\n`);
    assert.throws(() => assertRepositoryRemoval(root), /removed symbol/u);
    rmSync(path);
    const copiedPath = join(
      root,
      "fixtures",
      "packages",
      "sytui-testing",
      "test",
      "diagnostics-capture.test.ts",
    );
    mkdirSync(join(copiedPath, ".."), { recursive: true });
    writeFileSync(copiedPath, `${source}\n`);
    assert.throws(() => assertRepositoryRemoval(root), /removed symbol/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("allows pixel-surface cell geometry without allowing a retired export", () => {
  const widthName = ["cell", "Width"].join("");
  const coreFiles = [
    "pixel-surface-authority.ts",
    "pixel-surface-types.ts",
    "pixel-surface-validation.ts",
  ];
  const coreContents = new Map(
    coreFiles.map((fileName) => [
      `package/dist/${fileName.replace(/\.ts$/u, ".js")}`,
      readFileSync(join(ROOT, "packages/sytui-core/src", fileName), "utf8"),
    ]),
  );
  assert.doesNotThrow(() =>
    assertPackedRemoval("@sytui/core", new Set(coreContents.keys()), coreContents),
  );
  assert.throws(
    () => assertPackedRemoval("@sytui/testing", new Set(coreContents.keys()), coreContents),
    /removed symbol/u,
  );

  const hostFiles = ["native-pixel-surface-private.ts", "pixel-surface.ts"];
  const hostContents = new Map(
    hostFiles.map((fileName) => [
      `package/dist/${fileName.replace(/\.ts$/u, ".js")}`,
      readFileSync(join(ROOT, "packages/sytui-host-node/src", fileName), "utf8"),
    ]),
  );
  assert.doesNotThrow(() =>
    assertPackedRemoval("@sytui/host-node", new Set(hostContents.keys()), hostContents),
  );
  assert.throws(
    () => assertPackedRemoval("@sytui/core", new Set(hostContents.keys()), hostContents),
    /removed symbol/u,
  );

  coreContents.set("package/dist/pixel-surface-authority.js", `export const ${widthName} = 1;\n`);
  assert.throws(
    () => assertPackedRemoval("@sytui/core", new Set(coreContents.keys()), coreContents),
    /removed symbol/u,
  );

  for (const source of [
    `export {\n  ${widthName},\n};\n`,
    `import {\n  ${widthName},\n} from "./geometry.js";\n`,
    `export /* retained-name */ {\n  ${widthName},\n};\n`,
    `import /* retained-name */ {\n  ${widthName},\n} from "./geometry.js";\n`,
  ]) {
    const clause = new Map([["package/dist/pixel-surface-authority.js", source]]);
    assert.throws(
      () => assertPackedRemoval("@sytui/core", new Set(clause.keys()), clause),
      /removed symbol/u,
    );
  }
  const benign = [
    "/* export { */",
    'const text = "export {";',
    "const pattern = /export {/u;",
    "const template = `export {`;",
    `const ${widthName} = geometryDimension(value, "${widthName}");`,
  ].join("\n");
  const controls = new Map([["package/dist/pixel-surface-authority.js", benign]]);
  assert.doesNotThrow(() => assertPackedRemoval("@sytui/core", new Set(controls.keys()), controls));
});

void test("allows pixel-surface cell geometry only at exact repository paths", () => {
  const widthName = ["cell", "Width"].join("");
  const root = mkdtempSync(join(tmpdir(), "sytui-removal-pixel-surface-"));
  const source = `export interface Geometry {\n  readonly ${widthName}: number;\n}\n`;
  const path = join(root, "packages", "sytui-core", "src", "pixel-surface-types.ts");
  try {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, source);
    assert.doesNotThrow(() => assertRepositoryRemoval(root));
    writeFileSync(
      path,
      [
        "/* export { */",
        'const text = "export {";',
        "const pattern = /export {/u;",
        "const template = `export {`;",
        `const ${widthName} = geometryDimension(value, "${widthName}");`,
      ].join("\n"),
    );
    assert.doesNotThrow(() => assertRepositoryRemoval(root));
    for (const clause of [
      `export {\n  ${widthName},\n};\n`,
      `import {\n  ${widthName},\n} from "./geometry.js";\n`,
      `export /* retained-name */ {\n  ${widthName},\n};\n`,
      `import /* retained-name */ {\n  ${widthName},\n} from "./geometry.js";\n`,
    ]) {
      writeFileSync(path, clause);
      assert.throws(() => assertRepositoryRemoval(root), /removed symbol/u);
    }
    rmSync(path);
    const copiedPath = join(
      root,
      "fixtures",
      "packages",
      "sytui-core",
      "src",
      "pixel-surface-types.ts",
    );
    mkdirSync(join(copiedPath, ".."), { recursive: true });
    writeFileSync(copiedPath, source);
    assert.throws(() => assertRepositoryRemoval(root), /removed symbol/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("allows capture provenance cell geometry only at exact source and packed paths", () => {
  const widthName = ["cell", "Width"].join("");
  const sourcePath = join(ROOT, "packages", "sytui-testing", "src", "capture-provenance.ts");
  const source = readFileSync(sourcePath, "utf8");
  const root = mkdtempSync(join(tmpdir(), "sytui-removal-capture-provenance-"));
  const packedEntries = new Map([
    ["package/dist/capture-provenance.js", source],
    [
      "package/dist/capture-provenance.d.ts",
      `export declare function createSyntheticCaptureProvenance(base64: string, ${widthName}: number, cellHeight: number): SyntheticCaptureProvenance;\n`,
    ],
    [
      "package/dist/capture-provenance.js.map",
      JSON.stringify({
        file: "capture-provenance.js",
        names: [widthName],
        sources: ["../src/capture-provenance.ts"],
        version: 3,
      }),
    ],
    [
      "package/dist/capture-provenance.d.ts.map",
      JSON.stringify({
        file: "capture-provenance.d.ts",
        names: [widthName],
        sources: ["../src/capture-provenance.ts"],
        version: 3,
      }),
    ],
  ]);
  try {
    const exactPath = join(root, "packages", "sytui-testing", "src", "capture-provenance.ts");
    mkdirSync(join(exactPath, ".."), { recursive: true });
    writeFileSync(exactPath, source);
    assert.doesNotThrow(() => assertRepositoryRemoval(root));
    writeFileSync(exactPath, `${source}\nconst leaked = ${widthName};\n`);
    assert.throws(() => assertRepositoryRemoval(root), /removed symbol/u);
    rmSync(exactPath);

    const copiedPath = join(
      root,
      "fixtures",
      "packages",
      "sytui-testing",
      "src",
      "capture-provenance.ts",
    );
    mkdirSync(join(copiedPath, ".."), { recursive: true });
    writeFileSync(copiedPath, source);
    assert.throws(() => assertRepositoryRemoval(root), /removed symbol/u);

    assert.doesNotThrow(() =>
      assertPackedRemoval("@sytui/testing", new Set(packedEntries.keys()), packedEntries),
    );
    for (const path of [
      "package/dist/capture-provenance.json",
      "package/dist/other.js",
      "other/dist/capture-provenance.js",
    ]) {
      assert.throws(
        () => assertPackedRemoval("@sytui/testing", new Set([path]), new Map([[path, source]])),
        /removed symbol/u,
      );
    }
    const leakedPacked = new Map(packedEntries);
    leakedPacked.set(
      "package/dist/capture-provenance.js",
      `${source}\nconst leaked = ${widthName};\n`,
    );
    assert.throws(
      () => assertPackedRemoval("@sytui/testing", new Set(leakedPacked.keys()), leakedPacked),
      /removed symbol/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("ignores only repository-root worktree storage", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-removal-worktrees-"));
  const retiredSymbol = ["solve", "Layout"].join("");
  const source = `export const leaked = ${retiredSymbol};\n`;
  const ignored = join(root, ".worktrees", "SYTUI-old", "packages", "fixture", "src", "leak.ts");
  try {
    mkdirSync(join(ignored, ".."), { recursive: true });
    writeFileSync(ignored, source);
    assert.doesNotThrow(() => assertRepositoryRemoval(root));

    for (const scanned of [
      join(root, "fixtures", ".worktrees", "SYTUI-old", "leak.ts"),
      join(root, ".worktrees-copy", "SYTUI-old", "leak.ts"),
    ]) {
      mkdirSync(join(scanned, ".."), { recursive: true });
      writeFileSync(scanned, source);
      assert.throws(() => assertRepositoryRemoval(root), /removed symbol/u);
      rmSync(scanned);
    }

    const packed = packedFixture(source);
    assert.throws(
      () => assertPackedRemoval("fixture", packed.files, packed.contents),
      /removed symbol/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("uses Git ownership to ignore private state without hiding tracked references", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-removal-git-inventory-"));
  const ignoredPath = join(root, ".sytui-plan", "history.md");
  const retiredSymbol = ["cell", "Width"].join("");
  const trackedPaths = [
    "AGENTS.md",
    "PLAN.md",
    ".agents/tracked.md",
    ".cache/tracked.md",
    ".codegraph/tracked.md",
    ".sytui-plan/reference.md",
    ".worktrees/tracked.md",
    "coverage/tracked.md",
    "dist/tracked.md",
    "node_modules/tracked.md",
    "target/tracked.md",
  ];
  try {
    writeFileSync(
      join(root, ".gitignore"),
      [
        "AGENTS.md",
        "PLAN.md",
        ".agents/",
        ".cache/",
        ".codegraph/",
        ".sytui-plan/",
        ".worktrees/",
        "coverage/",
        "dist/",
        "node_modules/",
        "target/",
      ].join("\n") + "\n",
    );
    mkdirSync(join(ignoredPath, ".."), { recursive: true });
    writeFileSync(ignoredPath, `historical ${retiredSymbol} reference\n`);
    runGit(root, ["init", "--quiet"]);
    assert.doesNotThrow(() => assertRepositoryRemoval(root));

    for (const path of trackedPaths) {
      const absolutePath = join(root, path);
      mkdirSync(join(absolutePath, ".."), { recursive: true });
      writeFileSync(absolutePath, `tracked ${retiredSymbol} reference\n`);
      runGit(root, ["add", "-f", path]);
    }
    let failure;
    assert.throws(
      () => assertRepositoryRemoval(root),
      (error) => {
        failure = error;
        return /removed symbol/u.test(error.message);
      },
    );
    assert.ok(failure);
    for (const path of trackedPaths) assert.match(failure.message, new RegExp(path, "u"));
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("keeps Git inventory detection stable for whitespace and newline roots", () => {
  const temporaryRoot = mkdtempSync(join(tmpdir(), "sytui-removal-git-root-"));
  const root = `${temporaryRoot} \n`;
  renameSync(temporaryRoot, root);
  try {
    writeFileSync(join(root, ".gitignore"), ".sytui-plan/\n");
    runGit(root, ["init", "--quiet"]);
    const trackedPath = join(root, "tracked.md");
    writeFileSync(trackedPath, `tracked ${["cell", "Width"].join("")} reference\n`);
    runGit(root, ["add", "tracked.md"]);
    assert.throws(() => assertRepositoryRemoval(root), /removed symbol/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("distinguishes semantic UI layout modules from the retired core module", () => {
  const solveLayoutName = ["solve", "Layout"].join("");
  const files = new Set(["package/dist/layout.js", "package/dist/layout-primitives.js"]);
  const contents = new Map([
    ["package/dist/layout.js", 'export const column = () => ({ direction: "column" });\n'],
    ["package/dist/layout-primitives.js", "export const Stack = () => null;\n"],
  ]);
  assert.doesNotThrow(() => assertPackedRemoval("@sytui/ui", files, contents));
  assert.doesNotThrow(() =>
    assertPackedRemoval(
      "@sytui/ui",
      files,
      new Map([["package/dist/layout.js", 'void import("./layout.js");\n']]),
    ),
  );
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

for (const moduleName of ["render-publication-private", "render-publication-control"]) {
  void test(`allows only host ${moduleName} artifacts without exempting their contents`, () => {
    const source = readFileSync(
      join(ROOT, `packages/sytui-host-node/src/${moduleName}.ts`),
      "utf8",
    );
    const contents = new Map([
      [`package/dist/${moduleName}.js`, source],
      [
        `package/dist/${moduleName}.d.ts`,
        "export declare function getPreparingRenderPublication(host: object): object | null;\n",
      ],
      [
        `package/dist/${moduleName}.js.map`,
        JSON.stringify({ version: 3, sources: [`../src/${moduleName}.ts`] }),
      ],
      [
        `package/dist/${moduleName}.d.ts.map`,
        JSON.stringify({ version: 3, sources: [`../src/${moduleName}.ts`] }),
      ],
    ]);
    assert.doesNotThrow(() =>
      assertPackedRemoval("@sytui/host-node", new Set(contents.keys()), contents),
    );
    for (const retiredPath of [
      `packages/sytui-host-node/src/${moduleName}.ts`,
      "packages/sytui-host-node/src/render-publication.ts",
    ]) {
      for (const path of contents.keys()) {
        assert.throws(
          () =>
            assertPackedRemoval("@sytui/host-node", new Set([path]), new Map(), [
              { paths: [retiredPath] },
            ]),
          /removed engine module/u,
          `${retiredPath}: ${path}`,
        );
      }
    }
    for (const name of ["@sytui/core", "@sytui/ui", "sytui", "fixture"]) {
      assert.throws(
        () => assertPackedRemoval(name, new Set(contents.keys()), contents),
        /removed engine module/u,
        name,
      );
    }
    for (const path of [
      "package/dist/render.js",
      "package/dist/render-pipeline-cache.js",
      `package/dist/${moduleName}-extra.js`,
      `package/dist/${moduleName}.json`,
      `package/dist/${moduleName}.mjs`,
      `package/dist/${moduleName}.ts`,
      `package/dist/nested/${moduleName}.js`,
      `other/dist/${moduleName}.js`,
    ]) {
      assert.throws(
        () => assertPackedRemoval("@sytui/host-node", new Set([path])),
        /removed engine module/u,
        path,
      );
    }
    for (const [residue, expected] of [
      [`export function ${["solve", "Layout"].join("")}() {}`, /removed symbol/u],
      [`import "@sytui/core/${["render", "pipeline", "cache"].join("-")}.js";`, /removed module/u],
    ]) {
      const leaked = new Map(contents);
      leaked.set(`package/dist/${moduleName}.js`, `${source}\n${residue}\n`);
      assert.throws(
        () => assertPackedRemoval("@sytui/host-node", new Set(leaked.keys()), leaked),
        expected,
      );
    }
  });
}

void test("rejects references to retired source paths", () => {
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
    writeFileSync(path, `const retiredSource = ${JSON.stringify(framePath)};\n`);
    assert.throws(() => assertRepositoryRemoval(fixture), /removed path/u);
    writeFileSync(path, `${readFileSync(path, "utf8")}\nimport "./${frameModule}.js";\n`);
    assert.throws(() => assertRepositoryRemoval(fixture), /removed module/u);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("fails closed when a source inventory entry is a symlink", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-removal-symlink-"));
  const external = mkdtempSync(join(tmpdir(), "sytui-removal-external-"));
  try {
    mkdirSync(join(root, "packages", "fixture", "src"), { recursive: true });
    const retiredSymbol = ["solve", "Layout"].join("");
    writeFileSync(join(external, "hidden.ts"), `export const ${retiredSymbol} = 1;\n`);
    symlinkSync(join(external, "hidden.ts"), join(root, "packages/fixture/src/hidden.ts"));
    assert.throws(() => assertRepositoryRemoval(root), /removal inventory symlink/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
    rmSync(external, { force: true, recursive: true });
  }
});

void test("reuses one source inventory for legacy and current repository rules", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-removal-inventory-reuse-"));
  const sourcePath = join(root, "packages/fixture/src/a.ts");
  const cleanPath = join(root, "packages/fixture/src/b.ts");
  const readCounts = new Map([
    [sourcePath, 0],
    [cleanPath, 0],
  ]);
  const originalReadFileSync = fs.readFileSync;
  try {
    mkdirSync(join(sourcePath, ".."), { recursive: true });
    writeFileSync(sourcePath, 'import "./frame.js";\n');
    writeFileSync(cleanPath, "export const retained = true;\n");
    fs.readFileSync = function (path, ...options) {
      if (readCounts.has(path)) readCounts.set(path, readCounts.get(path) + 1);
      return Reflect.apply(originalReadFileSync, fs, [path, ...options]);
    };
    syncBuiltinESMExports();

    assert.throws(() => assertRepositoryRemoval(root), {
      message:
        "repository removal inventory contains task-owned TypeScript engine residue:\n- packages/fixture/src/a.ts: removed module frame",
    });
    assert.deepEqual(
      [...readCounts],
      [
        [sourcePath, 1],
        [cleanPath, 1],
      ],
    );
  } finally {
    fs.readFileSync = originalReadFileSync;
    syncBuiltinESMExports();
    rmSync(root, { force: true, recursive: true });
  }
});
