import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { generate, sourceOverridesFromArgs, validate } from "./tailwind-compat.mjs";

const manifest = JSON.parse(
  readFileSync(new URL("../../spec/tailwind-compat.json", import.meta.url), "utf8"),
);
const schema = JSON.parse(
  readFileSync(new URL("../../spec/tailwind-compat.schema.json", import.meta.url), "utf8"),
);
const utilitiesSource = readFileSync(
  new URL("../../spec/tailwind-compat-tailwind-utilities.ts", import.meta.url),
  "utf8",
);

void test("the committed inventory passes the offline coverage gate", () => {
  const result = validate(manifest);
  assert.equal(result.entries, 1567);
  assert.equal(result.listings, 1583);
  assert.equal(result.namespaces, 597);
  assert.equal(result.variants, 137);
  assert.equal(manifest.coverage.listedCoverage, 1);
  assert.ok(manifest.entries.some(({ label }) => label === ".divide-doubble"));
  assert.ok(manifest.entries.some(({ label }) => label === ".ring-inding-100"));
  assert.equal(manifest.sources.length, 7);
  assert.ok(manifest.sources.some(({ id }) => id === "tailwindcss.utilities"));
  assert.ok(manifest.sources.some(({ id }) => id === "tailwindcss.variants"));
});

void test("the schema describes the committed manifest envelope", () => {
  assert.deepEqual(schema.properties.schemaVersion.const, manifest.schemaVersion);
  assert.deepEqual(schema.properties.name.const, manifest.name);
  assert.equal(schema.properties.sources.minItems, manifest.sources.length);
  assert.equal(schema.properties.sources.maxItems, manifest.sources.length);
  assert.deepEqual(schema.properties.coverage.properties.missing.const, 0);
  assert.deepEqual(schema.properties.coverage.properties.uncategorized.const, 0);
  assert.deepEqual(schema.properties.coverage.properties.duplicateEntries.const, 0);
});

void test("rejects an extra source at both the schema and validator cardinality boundary", () => {
  const broken = structuredClone(manifest);
  broken.sources.push(structuredClone(broken.sources[0]));
  assert.equal(broken.sources.length, schema.properties.sources.maxItems + 1);
  assert.throws(() => validate(broken), /all pinned sources are required/u);
});

void test("the pinned v4.3 source-derived surface includes current additions", () => {
  const namespaces = new Set(manifest.utilityNamespaces.map(({ namespace }) => namespace));
  for (const namespace of [
    "m",
    "mx",
    "my",
    "ms",
    "me",
    "mbs",
    "mbe",
    "w",
    "h",
    "p",
    "px",
    "py",
    "ps",
    "pe",
    "pbs",
    "pbe",
    "font-features",
    "opacity",
    "border-spacing",
    "gap-x",
    "space-x",
  ]) {
    assert.ok(namespaces.has(namespace), `missing v4.3 namespace ${namespace}`);
  }
  for (const namespace of ["width", "height", "user-select"])
    assert.ok(!namespaces.has(namespace), `false namespace ${namespace}`);
  const variants = new Set(manifest.variants.map(({ name }) => name));
  for (const variant of ["@container-size", "@sm", "@max-md", "@min-[475px]"])
    assert.ok(variants.has(variant), `missing v4.3 variant ${variant}`);
  assert.deepEqual(manifest.entries.find(({ label }) => label === ".opacity-10").flags, []);
});

void test("literal functional registrations map to actual utility roots", () => {
  const namespaces = new Set(manifest.utilityNamespaces.map(({ namespace }) => namespace));
  const functionalRoots = new Set(
    [...utilitiesSource.matchAll(/\butilities\.functional\(\s*['"]([^'"]+)['"]/gu)].map(
      ([, root]) => root,
    ),
  );

  for (const root of [
    "-scale",
    "scale",
    "-rotate",
    "rotate",
    "transform",
    "bg",
    "fill",
    "stroke",
    "font",
    "filter",
    "ring",
    "@container",
  ]) {
    assert.ok(functionalRoots.has(root), `missing source registration ${root}`);
  }
  for (const root of functionalRoots) assert.ok(namespaces.has(root), `missing root ${root}`);
  for (const root of ["scale-x", "scale-y", "scale-z", "rotate-x", "rotate-y", "rotate-z"])
    assert.ok(namespaces.has(root), `missing bounded root ${root}`);
});

void test("the generator exposes every pinned source override", () => {
  const overrides = sourceOverridesFromArgs([
    "node",
    "generator",
    "--build-source",
    "build.html",
    "--utilities-source",
    "utilities.ts",
    "--variants-source",
    "variants.ts",
  ]);
  assert.deepEqual(overrides, {
    "tailwind.build": "build.html",
    "tailwindcss.utilities": "utilities.ts",
    "tailwindcss.variants": "variants.ts",
  });
});

void test("generation preserves duplicate source occurrences without duplicate entries", () => {
  const html = [
    "<h5>One</h5>",
    '<a href="/classes/one/.one">.one</a>',
    '<a href="/classes/one/.one">.one</a>',
    "<h5>Two</h5>",
    '<a href="/classes/two/.typo">.typo</a>',
  ].join("\n");
  const rows = generateFromHtmlForTest(html);
  assert.equal(rows.coverage.scrapedListings, 3);
  assert.equal(rows.coverage.uniqueListings, 2);
  assert.equal(rows.coverage.duplicateListings, 1);
  assert.equal(rows.entries[0].occurrences.length, 2);
});

void test("generation preserves slash-containing utility tokens", () => {
  const rows = generateFromHtmlForTest(
    [
      "<h5>Fractions</h5>",
      '<a href="/classes/width/.w-1/2">.w-1/2</a>',
      '<a href="/classes/transform/.translate-x-1/2">.translate-x-1/2</a>',
      '<a href="/classes/animation/.ease-linear+%25_F+.ease-*">.ease-linear / .ease-*</a>',
    ].join("\n"),
  );

  assert.deepEqual(
    rows.entries.map(({ tokens }) => tokens),
    [[".w-1/2"], [".translate-x-1/2"], [".ease-linear", ".ease-*"]],
  );
});

void test("the inventory excludes implementation values from utility namespaces", () => {
  assert.equal(manifest.utilityNamespaces.length, 597);
  assert.deepEqual(manifest.utilityNamespaces[0], {
    namespace: "-bg-conic",
    kind: "functional",
    source: "tailwindcss.utilities",
  });
  assert.deepEqual(manifest.utilityNamespaces.at(-1), {
    namespace: "zoom",
    kind: "functional",
    source: "tailwindcss.utilities",
  });
  assert.ok(manifest.utilityNamespaces.every(({ namespace }) => !namespace.includes("var(")));
});

void test("a duplicate manifest entry fails validation", () => {
  const broken = structuredClone(manifest);
  broken.entries.push(structuredClone(broken.entries[0]));
  assert.throws(() => validate(broken), /duplicate entry/);
});

void test("a changed pinned source digest fails validation", () => {
  const broken = structuredClone(manifest);
  broken.sources[0].sha256 = "0".repeat(64);
  assert.throws(() => validate(broken), /source tailwind\.build digest differs/);
});

function generateFromHtmlForTest(html) {
  const root = mkdtempSync(join(tmpdir(), "sytui-tailwind-compat-"));
  const source = join(root, "fixture.html");
  try {
    writeFileSync(source, html);
    return generate({ source });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
}
