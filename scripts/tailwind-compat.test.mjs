import assert from "node:assert/strict";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { test } from "node:test";

import { generate, validate } from "./tailwind-compat.mjs";

const manifest = JSON.parse(
  readFileSync(new URL("../spec/tailwind-compat.json", import.meta.url), "utf8"),
);
const schema = JSON.parse(
  readFileSync(new URL("../spec/tailwind-compat.schema.json", import.meta.url), "utf8"),
);

test("the committed inventory passes the offline coverage gate", () => {
  const result = validate(manifest);
  assert.equal(result.entries, 1567);
  assert.equal(result.listings, 1583);
  assert.equal(result.namespaces, 184);
  assert.equal(result.variants, 95);
  assert.equal(manifest.coverage.listedCoverage, 1);
  assert.ok(manifest.entries.some(({ label }) => label === ".divide-doubble"));
  assert.ok(manifest.entries.some(({ label }) => label === ".ring-inding-100"));
});

test("the schema describes the committed manifest envelope", () => {
  assert.deepEqual(schema.properties.schemaVersion.const, manifest.schemaVersion);
  assert.deepEqual(schema.properties.name.const, manifest.name);
  assert.deepEqual(schema.properties.coverage.properties.missing.const, 0);
  assert.deepEqual(schema.properties.coverage.properties.uncategorized.const, 0);
  assert.deepEqual(schema.properties.coverage.properties.duplicateEntries.const, 0);
});

test("generation preserves duplicate source occurrences without duplicate entries", () => {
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

test("a duplicate manifest entry fails validation", () => {
  const broken = structuredClone(manifest);
  broken.entries.push(structuredClone(broken.entries[0]));
  assert.throws(() => validate(broken), /duplicate entry/);
});

function generateFromHtmlForTest(html) {
  const source = "/tmp/sytui-tailwind-compat-test.html";
  writeFileSync(source, html);
  try {
    return generate({ source });
  } finally {
    unlinkSync(source);
  }
}
