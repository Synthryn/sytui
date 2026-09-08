import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  assertTailwindCompatibilityContract,
  CONTRACT_PATH,
} from "./tailwind-compatibility-contract.mjs";
import { writeMinimalReleaseFixture } from "./release-check-fixture.mjs";

function json(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

test("accepts the immutable offline Tailwind compatibility contract", () => {
  const contract = assertTailwindCompatibilityContract();
  assert.equal(contract.contractId, "sytui.tailwind.compatibility");
  assert.equal(contract.revision, "0.4");
  assert.equal(contract.hashAlgorithm, "sha256");
  assert.equal(contract.compatibilityAxes.package, "exact-package-set");
  assert.equal(contract.migration.unknown, "fail-closed");
});

test("rejects a tampered canonical mapping before release", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const path = join(fixture, "spec/tailwind-terminal-mapping.json");
    const bytes = readFileSync(path);
    writeFileSync(path, Buffer.concat([bytes, Buffer.from("\n")]));
    assert.throws(
      () => assertTailwindCompatibilityContract(fixture),
      /terminal mapping sha256 is stale/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

test("rejects a contract whose manifest digest is stale", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const path = join(fixture, CONTRACT_PATH);
    const contract = json(path);
    contract.migration.key = "wrong-key";
    writeJson(path, contract);
    assert.throws(
      () => assertTailwindCompatibilityContract(fixture),
      /manifest digest is invalid/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

test("rejects package metadata that drifts from the exact contract set", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const path = join(fixture, "packages/sytui/release-metadata.json");
    const metadata = json(path);
    metadata.packageSet.version = "0.1.0";
    writeJson(path, metadata);
    assert.throws(
      () => assertTailwindCompatibilityContract(fixture, metadata),
      /package agreement is not in lockstep/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});
