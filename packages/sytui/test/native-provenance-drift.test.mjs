import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { assertNativeDependencyInventory, INVENTORY_PATH } from "../scripts/native-provenance.mjs";

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  return `{${Object.keys(value)
    .toSorted()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    .join(",")}}`;
}

function withInventoryDigest(inventory) {
  const { inventorySha256: _inventorySha256, ...payload } = inventory;
  return {
    ...inventory,
    inventorySha256: createHash("sha256")
      .update(Buffer.from(canonicalJson(payload)))
      .digest("hex"),
  };
}

test("native inventory rejects controlled locked package and dependency drift", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-provenance-drift-"));
  const inventoryPath = join(fixture, "native-dependency-inventory.json");
  try {
    const inventory = JSON.parse(readFileSync(INVENTORY_PATH, "utf8"));
    assert.ok(inventory.packages.find((entry) => entry.name === "miniz_oxide"));
    for (const mutate of [
      (value) => (value.version = "0.8.8"),
      (value) => (value.dependencies = []),
    ]) {
      const mutated = structuredClone(inventory);
      mutate(mutated.packages.find((entry) => entry.name === "miniz_oxide"));
      writeFileSync(inventoryPath, JSON.stringify(withInventoryDigest(mutated)));
      assert.throws(
        () => assertNativeDependencyInventory({ inventoryPath }),
        /does not match locked Cargo metadata/u,
      );
    }
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});
