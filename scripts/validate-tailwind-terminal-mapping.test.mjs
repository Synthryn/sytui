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
import { reconcileMapping } from "./generate-tailwind-terminal-mapping.mjs";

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
  assert.equal(manifest.utilityNamespaces.length, 607);
  assert.equal(manifest.variants.length, inventory.variants.length);
  assert.equal(manifest.legacyAliases.length, inventory.legacyAliases.length);
});

test("binds the mapping to the exact inventory digest and sha256 algorithm", () => {
  assert.equal(manifest.hashAlgorithm, "sha256");
  assert.equal(manifest.inventory.hashAlgorithm, "sha256");
  assert.equal(manifest.inventory.digest, inventoryDigest);
  assert.deepEqual(manifest.inventory.counts, {
    entries: 1567,
    namespaces: 607,
    variants: 137,
    aliases: 25,
  });

  const mutated = clone(manifest);
  mutated.hashAlgorithm = "SHA-256";
  assert.ok(errorsFor(mutated).some((error) => /hashAlgorithm must be exactly/u.test(error)));
});

test("reconciles the committed mapping from the current inventory without drift", () => {
  assert.deepEqual(reconcileMapping(manifest, inventory, catalog, inventoryDigest), manifest);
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

test("rejects source metadata drift in a canonical namespace or variant", () => {
  const namespaceMutated = clone(manifest);
  namespaceMutated.utilityNamespaces[0].kind = "mutated";
  assert.ok(
    errorsFor(namespaceMutated).some((error) =>
      /utilityNamespaces\[0\] does not match/u.test(error),
    ),
  );

  const variantMutated = clone(manifest);
  variantMutated.variants[0].token = "mutated:";
  assert.ok(errorsFor(variantMutated).some((error) => /variants\[0\] does not match/u.test(error)));
});

test("matches effective StyleIR outcomes instead of accepted-but-unlowered properties", () => {
  for (const property of ["min-width", "display", "font-style", "outline-width"]) {
    const entry = manifest.styleProperties.find((candidate) => candidate.property === property);
    assert.ok(entry, property);
    assert.equal(entry.classification, "unsupported", property);
    assert.deepEqual(entry.route, {
      cell: "diagnostic",
      rich: "diagnostic",
      reason: "No current StyleIR or PaintIR route exists; preserve a user-visible diagnostic.",
    });
  }
  const direct = manifest.styleProperties.find((entry) => entry.property === "width");
  assert.ok(direct);
  assert.equal(direct.classification, "exact-cell");
  assert.deepEqual(direct.route, {
    cell: "cell",
    rich: "cell",
    reason: "StyleIR lowers this namespace to deterministic terminal-cell semantics.",
  });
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
