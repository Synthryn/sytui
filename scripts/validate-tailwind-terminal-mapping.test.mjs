import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  CLASSIFICATIONS,
  INVENTORY_PATH,
  MANIFEST_PATH,
  STYLE_CATALOG_PATH,
  sha256,
  validateMapping,
} from "./validate-tailwind-terminal-mapping.mjs";

const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
const inventoryBytes = readFileSync(INVENTORY_PATH);
const inventory = JSON.parse(inventoryBytes);
const catalog = JSON.parse(readFileSync(STYLE_CATALOG_PATH, "utf8"));
const inventoryDigest = sha256(inventoryBytes);

function clone(value) {
  return structuredClone(value);
}

function errorsFor(value) {
  return validateMapping(value, inventory, catalog, inventoryDigest);
}

test("accepts the complete token, namespace, variant, and StyleIR mapping", () => {
  assert.deepEqual(errorsFor(manifest), []);
  assert.deepEqual(
    Object.keys(manifest.classifications).toSorted(),
    [...CLASSIFICATIONS].toSorted(),
  );
  assert.equal(manifest.entries.length, inventory.entries.length);
  assert.equal(manifest.utilityNamespaces.length, 164);
  assert.equal(manifest.variants.length, inventory.variants.length);
});

test("binds the mapping to the exact inventory digest and sha256 algorithm", () => {
  assert.equal(manifest.hashAlgorithm, "sha256");
  assert.equal(manifest.inventory.hashAlgorithm, "sha256");
  assert.equal(manifest.inventory.digest, inventoryDigest);

  const mutated = clone(manifest);
  mutated.hashAlgorithm = "SHA-256";
  assert.ok(errorsFor(mutated).some((error) => /hashAlgorithm must be exactly/u.test(error)));
});

test("rejects a missing canonical token mapping", () => {
  const mutated = clone(manifest);
  mutated.entries.pop();
  assert.ok(
    errorsFor(mutated).some((error) => /one mapping per canonical inventory entry/u.test(error)),
  );
});

test("rejects a missing namespace or variant mapping", () => {
  const namespaceMutated = clone(manifest);
  namespaceMutated.utilityNamespaces.pop();
  assert.ok(errorsFor(namespaceMutated).some((error) => /unique canonical namespace/u.test(error)));

  const variantMutated = clone(manifest);
  variantMutated.variants.pop();
  assert.ok(errorsFor(variantMutated).some((error) => /every canonical variant/u.test(error)));
});

test("rejects unsupported StyleIR entries claiming rich or cell routes", () => {
  for (const property of ["background-gradient", "box-shadow", "transform"]) {
    const entry = manifest.styleProperties.find((candidate) => candidate.property === property);
    assert.ok(entry, property);
    assert.equal(entry.classification, "unsupported", property);
    assert.deepEqual(entry.route, {
      cell: "diagnostic",
      rich: "diagnostic",
      reason: "No current StyleIR or PaintIR route exists; preserve a user-visible diagnostic.",
    });
  }

  const mutated = clone(manifest);
  const entry = mutated.styleProperties.find((candidate) => candidate.property === "transform");
  assert.ok(entry);
  entry.route.rich = "paintir";
  assert.ok(
    errorsFor(mutated).some((error) =>
      /unsupported StyleIR entry cannot claim a route/u.test(error),
    ),
  );

  const tokenMutated = clone(manifest);
  const tokenEntry = tokenMutated.entries.find((candidate) => candidate.property === "transform");
  assert.ok(tokenEntry);
  tokenEntry.route.rich = "paintir";
  assert.ok(
    errorsFor(tokenMutated).some((error) =>
      /unsupported StyleIR entry cannot claim a route/u.test(error),
    ),
  );
});

test("rejects a stale canonical mapping digest", () => {
  const mutated = clone(manifest);
  mutated.styleProperties[0].diagnostic.reason = "changed";
  assert.ok(errorsFor(mutated).some((error) => /mappingDigest is stale/u.test(error)));
});

test("rejects duplicated canonical labels and silent diagnostics", () => {
  const mutated = clone(manifest);
  mutated.entries[1].label = mutated.entries[0].label;
  assert.ok(errorsFor(mutated).some((error) => /label is duplicated/u.test(error)));

  const unsupported = mutated.styleProperties.find(
    (entry) => entry.classification === "unsupported",
  );
  assert.ok(unsupported);
  unsupported.route.cell = "cell";
  assert.ok(errorsFor(mutated).some((error) => /unsupported mappings must diagnose/u.test(error)));
});
