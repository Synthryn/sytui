import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import test from "node:test";

const PACKAGE_ROOT = resolve(import.meta.dirname, "..");
const REPOSITORY_ROOT = resolve(PACKAGE_ROOT, "../..");
const TYPESCRIPT_CLI = resolve(REPOSITORY_ROOT, "node_modules/typescript/bin/tsc");
const PRODUCT_FIXTURE = resolve(import.meta.dirname, "fixtures/product-recipes.ts");
const DOCUMENTS = Object.freeze([
  "README.md",
  "packages/sytui-ui/README.md",
  "packages/sytui-jsx/README.md",
  "packages/sytui-core/README.md",
  "packages/sytui-controllers/README.md",
  "packages/sytui-extension-sdk/README.md",
  "packages/sytui-extension-host/README.md",
  "packages/sytui-testing/README.md",
  "packages/sytui-spec/README.md",
]);

function compileFixture(path) {
  return spawnSync(
    process.execPath,
    [
      TYPESCRIPT_CLI,
      "--ignoreConfig",
      "--noEmit",
      "--strict",
      "--target",
      "ES2022",
      "--module",
      "ESNext",
      "--moduleResolution",
      "Bundler",
      "--skipLibCheck",
      "--allowImportingTsExtensions",
      "--exactOptionalPropertyTypes",
      "--noUncheckedIndexedAccess",
      "--verbatimModuleSyntax",
      "--isolatedModules",
      path,
    ],
    { cwd: PACKAGE_ROOT, encoding: "utf8" },
  );
}

test("compiles the public product recipes with strict TypeScript", () => {
  const result = compileFixture(PRODUCT_FIXTURE);
  assert.equal(
    result.status,
    0,
    [result.stdout, result.stderr].filter((output) => output.length > 0).join("\n"),
  );
});

test("keeps catalogue, accessibility, and extension recipes on public entrypoints", async () => {
  const [ui, jsx, core, sdk, host] = await Promise.all([
    import("@sytui/ui"),
    import("@sytui/jsx"),
    import("@sytui/core"),
    import("@sytui/extension-sdk"),
    import("@sytui/extension-host"),
  ]);

  for (const name of ["CATALOGUE", "CATALOGUE_MANIFEST", "verifyCatalogueHash", "AppShell"])
    assert.ok(name in ui, `missing public UI recipe export: ${name}`);
  for (const name of ["jsx", "renderElement", "View"])
    assert.equal(typeof jsx[name], "function", `missing public JSX recipe export: ${name}`);
  for (const name of ["createAccessibilitySnapshot", "openAccessibilityView"])
    assert.equal(typeof core[name], "function", `missing public accessibility export: ${name}`);
  for (const name of ["computeDeclarativePackageDigest", "loadDeclarativePackage"])
    assert.equal(typeof sdk[name], "function", `missing public extension SDK export: ${name}`);
  for (const name of ["admitComponentHost", "runnerBudget"])
    assert.equal(typeof host[name], "function", `missing public extension host export: ${name}`);
});

function frameLines(frame) {
  const lines = Array.from({ length: frame.rows }, () => ({ text: "", column: 0 }));
  const spans = [...frame.spans].toSorted(
    (left, right) =>
      left.row - right.row ||
      left.startColumn - right.startColumn ||
      left.id.localeCompare(right.id),
  );
  for (const span of spans) {
    const line = lines[span.row];
    if (line === undefined) continue;
    line.text += " ".repeat(Math.max(0, span.startColumn - line.column));
    line.text += span.text;
    line.column = Math.max(line.column, span.startColumn + span.width);
  }
  return lines.map(({ text }) => text.trimEnd());
}

function findBrokenLinks() {
  const markdownLink = /\[[^\]]+\]\(([^)]+)\)/gu;
  return DOCUMENTS.flatMap((document) => {
    const documentPath = resolve(REPOSITORY_ROOT, document);
    const source = readFileSync(documentPath, "utf8");
    return [...source.matchAll(markdownLink)].flatMap((match) => {
      const target = match[1]?.trim();
      if (target === undefined || target.length === 0) return [];
      if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/iu.test(target)) return [];
      const localTarget = target.split(/[?#]/u, 1)[0];
      if (localTarget.length === 0) return [];
      const targetPath = resolve(dirname(documentPath), localTarget);
      return existsSync(targetPath)
        ? []
        : [`${relative(REPOSITORY_ROOT, documentPath)} -> ${target}`];
    });
  });
}

test("keeps the catalogue chart snapshot useful at the 20-column boundary", async () => {
  const ui = await import("@sytui/ui");
  const jsx = await import("@sytui/jsx");
  const element = ui.Chart({
    id: "narrow-chart",
    columns: 20,
    label: "Builds",
    points: [
      { id: "compile", label: "compile", value: 3 },
      { id: "tests", label: "tests", value: 2 },
    ],
    valueSuffix: " jobs",
  });
  const rendered = jsx.renderElement(element, {
    baseRevision: null,
    revision: 1n,
    sessionGeneration: 1n,
    viewport: { columns: 20, rows: 4 },
  });
  assert.ok(rendered.ok);
  assert.deepEqual(
    {
      viewport: {
        columns: rendered.value.cellFrame.columns,
        rows: rendered.value.cellFrame.rows,
      },
      lines: frameLines(rendered.value.cellFrame),
      semantic: rendered.value.result.accessibility.nodes.map(({ role, name, value }) => ({
        role,
        name,
        value,
      })),
    },
    {
      viewport: { columns: 20, rows: 4 },
      lines: ["compile: 3 jobs", "tests: 2 jobs", "", ""],
      semantic: [
        { role: "chart", name: "Builds", value: "compile: 3 jobs, tests: 2 jobs" },
        { role: "listitem", name: "compile", value: "3 jobs" },
        { role: "listitem", name: "tests", value: "2 jobs" },
      ],
    },
  );
});

test("rejects broken relative links in product documentation", () => {
  assert.deepEqual(findBrokenLinks(), []);
});
