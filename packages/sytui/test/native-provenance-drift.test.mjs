import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  assertNativeDependencyInventory,
  expressionLicenseIds,
  INVENTORY_PATH,
  licenseFileIds,
} from "../scripts/native-provenance.mjs";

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

test("native provenance parses complete SPDX identifiers and rejects unsupported values", () => {
  assert.deepEqual(expressionLicenseIds("MIT OR BSD-3-Clause"), ["BSD-3-Clause", "MIT"]);
  assert.deepEqual(expressionLicenseIds("MIT-0"), ["MIT-0"]);
  assert.deepEqual(expressionLicenseIds("Apache-2.0 WITH LLVM-exception"), [
    "Apache-2.0 WITH LLVM-exception",
  ]);
  assert.throws(
    () => expressionLicenseIds("MIT OR GPL-3.0-only"),
    /unsupported SPDX license identifier/u,
  );
  assert.deepEqual(licenseFileIds({ path: "LICENSE", text: "MIT License\n" }, "MIT"), ["MIT"]);
  assert.throws(
    () => licenseFileIds({ path: "LICENSE", text: "MIT\n" }, "MIT"),
    /generic MIT license marker is missing/u,
  );
  assert.throws(
    () => licenseFileIds({ path: "LICENSE", text: "MIT License\n" }, "MIT OR BSD-3-Clause"),
    /ambiguous license file/u,
  );
});

test("native inventory rejects controlled locked package and dependency drift", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-provenance-drift-"));
  const inventoryPath = join(fixture, "native-dependency-inventory.json");
  try {
    const inventory = JSON.parse(readFileSync(INVENTORY_PATH, "utf8"));
    assert.ok(inventory.packages.find((entry) => entry.name === "miniz_oxide"));
    for (const mutate of [
      (value) => (value.version = "0.8.8"),
      (value) => (value.dependencies = []),
      (value) => (value.features = ["forged"]),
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
