import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  CLASSIFICATIONS,
  MANIFEST_PATH,
  STYLE_CATALOG_PATH,
  validateMapping,
} from "./validate-tailwind-terminal-mapping.mjs";

const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
const catalog = JSON.parse(readFileSync(STYLE_CATALOG_PATH, "utf8"));

function clone(value) {
  return structuredClone(value);
}

test("accepts the complete mapping and style catalog coverage", () => {
  assert.deepEqual(validateMapping(manifest, catalog), []);
  assert.deepEqual(
    Object.keys(manifest.classifications).toSorted(),
    [...CLASSIFICATIONS].toSorted(),
  );
  assert.ok(manifest.entries.length >= catalog.idNameLock.length);
});

test("rejects a missing mapping entry from the canonical catalog", () => {
  const mutated = clone(manifest);
  mutated.entries = mutated.entries.filter((entry) => entry.property !== "width");
  assert.throws(
    () => assert.deepEqual(validateMapping(mutated, catalog), []),
    /style catalog property is unclassified: width/u,
  );
});

test("rejects a classification with a silent cell route", () => {
  const mutated = clone(manifest);
  const entry = mutated.entries.find((candidate) => candidate.classification === "unsupported");
  assert.ok(entry);
  entry.route.cell = "cell";
  const errors = validateMapping(mutated, catalog);
  assert.ok(errors.some((error) => /unsupported entries must diagnose/u.test(error)));
});

test("rejects a rich mapping that omits the PaintIR route", () => {
  const mutated = clone(manifest);
  const entry = mutated.entries.find((candidate) => candidate.classification === "exact-rich");
  assert.ok(entry);
  entry.route.rich = "diagnostic";
  const errors = validateMapping(mutated, catalog);
  assert.ok(errors.some((error) => /exact-rich entries must use PaintIR/u.test(error)));
});

test("requires one diagnostic for every property namespace", () => {
  const mutated = clone(manifest);
  const entry = mutated.entries[0];
  delete entry.diagnostic;
  const errors = validateMapping(mutated, catalog);
  assert.ok(errors.some((error) => /diagnostic must be an object/u.test(error)));
});

test("rejects duplicate family ownership", () => {
  const mutated = clone(manifest);
  mutated.families[0].properties.push(mutated.families[1].properties[0]);
  const errors = validateMapping(mutated, catalog);
  assert.ok(errors.some((error) => /listed in multiple families/u.test(error)));
});
