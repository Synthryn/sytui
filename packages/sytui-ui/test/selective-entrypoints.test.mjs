import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

const PACKAGE_ROOT = resolve(import.meta.dirname, "..");
const MANIFEST = JSON.parse(readFileSync(resolve(PACKAGE_ROOT, "package.json"), "utf8"));
const REQUIRE = createRequire(import.meta.url);
const ESBUILD = await import(REQUIRE.resolve("esbuild"));
const TYPESCRIPT_CLI = resolve(REQUIRE.resolve("typescript"), "..", "..", "bin", "tsc");
const SELECTIVE_ENTRIES = Object.freeze(["primitives", "collections", "catalogue"]);

test("publishes only the root and supported selective entrypoints", () => {
  for (const entry of SELECTIVE_ENTRIES) {
    const target = MANIFEST.exports[`./${entry}`];
    assert.deepEqual(target, {
      types: `./dist/${entry}.d.ts`,
      import: `./dist/${entry}.bundle.js`,
    });
  }
  assert.deepEqual(MANIFEST.sideEffects, ["./dist/catalogue/registrations.js"]);
  assert.equal(MANIFEST.exports["./package.json"], "./package.json");
});

test("selective entrypoints expose useful slices without catalogue bleed-through", async () => {
  const [primitives, collections, catalogue] = await Promise.all(
    SELECTIVE_ENTRIES.map((entry) => import(`@sytui/ui/${entry}`)),
  );

  for (const [name, module] of [
    ["primitives", primitives],
    ["collections", collections],
  ]) {
    assert.ok(Object.keys(module).length > 0, `empty ${name} entrypoint`);
    assert.equal("CATALOGUE" in module, false, `${name} imports catalogue metadata`);
  }
  for (const name of ["Button", "Stack", "Text", "cx"]) {
    assert.equal(typeof primitives[name], "function", `missing primitive export: ${name}`);
  }
  for (const name of ["DataGrid", "List", "Table", "Tabs", "createDataGridSource"]) {
    assert.equal(typeof collections[name], "function", `missing collection export: ${name}`);
  }
  assert.equal(typeof catalogue.CATALOGUE, "object");
  assert.equal(typeof catalogue.getCatalogueContract, "function");
});

test("catalogue entrypoint registers every deferred example before use", async () => {
  const catalogue = await import("@sytui/ui/catalogue");
  assert.ok(catalogue.CATALOGUE.length >= 79);
  for (const entry of catalogue.CATALOGUE) {
    assert.ok(entry.examples.length > 0, `missing examples: ${entry.name}`);
    for (const example of entry.examples) {
      assert.equal(typeof example.render().kind, "string", `example did not render: ${entry.name}`);
    }
  }
});

test("selective declarations preserve strict callable contracts", () => {
  const fixture = resolve(import.meta.dirname, "fixtures/selective-entrypoints.ts");
  const result = spawnSync(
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
      fixture,
    ],
    { cwd: PACKAGE_ROOT, encoding: "utf8" },
  );
  assert.equal(
    result.status,
    0,
    [result.stdout, result.stderr].filter((output) => output.length > 0).join("\n"),
  );
});

test("bundled primitive and collection slices stay materially smaller than root", async () => {
  const sizes = new Map();
  const inputs = new Map();
  for (const entry of ["index", ...SELECTIVE_ENTRIES]) {
    const result = await ESBUILD.build({
      bundle: true,
      entryPoints: [resolve(PACKAGE_ROOT, "dist", `${entry}.js`)],
      format: "esm",
      logLevel: "silent",
      metafile: true,
      platform: "node",
      write: false,
    });
    const output = result.outputFiles[0];
    assert.ok(output !== undefined, `missing bundle output for ${entry}`);
    sizes.set(entry, output.contents.byteLength);
    inputs.set(entry, Object.keys(result.metafile.inputs));
  }

  const rootSize = sizes.get("index");
  assert.ok(rootSize > 0);
  for (const entry of ["primitives", "collections"]) {
    const sliceSize = sizes.get(entry);
    assert.ok(sliceSize > 0);
    assert.ok(sliceSize < rootSize * 0.75, `${entry} is not materially smaller than root`);
    assert.equal(
      inputs.get(entry).some((input) => input.endsWith("/catalogue/definitions.js")),
      false,
      `${entry} unexpectedly imports the complete catalogue`,
    );
  }
});

test("unsupported implementation paths remain rejected", async () => {
  const prefixes = ["@sytui/ui", ...SELECTIVE_ENTRIES.map((entry) => `@sytui/ui/${entry}`)];
  for (const prefix of prefixes) {
    for (const suffix of ["src/index.js", "components", "catalogue/registry"]) {
      await assert.rejects(
        import(`${prefix}/${suffix}`),
        (error) => error?.code === "ERR_PACKAGE_PATH_NOT_EXPORTED",
        `${prefix}/${suffix} unexpectedly resolved`,
      );
    }
  }
});

test("selective entrypoint files are emitted and packed documentation is declared", () => {
  for (const entry of SELECTIVE_ENTRIES) {
    assert.equal(existsSync(resolve(PACKAGE_ROOT, "dist", `${entry}.js`)), true);
    assert.equal(existsSync(resolve(PACKAGE_ROOT, "dist", `${entry}.d.ts`)), true);
  }
  assert.equal(existsSync(resolve(PACKAGE_ROOT, "dist/catalogue/registrations.js")), true);
  assert.equal(MANIFEST.files.includes("docs/packaging.md"), true);
  assert.match(
    readFileSync(resolve(PACKAGE_ROOT, "docs/packaging.md"), "utf8"),
    /@sytui\/ui\/primitives/u,
  );
});
