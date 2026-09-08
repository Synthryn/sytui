import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  assertTailwindCompatibilityContract,
  CONTRACT_PATH,
} from "./tailwind-compatibility-contract.mjs";
import { writeMinimalReleaseFixture } from "./release-check-fixture.mjs";

const OXLINT_TAILWIND_SNAPSHOT_PATHS = Object.freeze([
  "spec/tailwind-compat-tailwind-build.html",
  "spec/tailwind-compat-tailwind-docs.html",
  "spec/tailwind-compat-tailwind-responsive.html",
  "spec/tailwind-compat-tailwind-states.html",
  "spec/tailwind-compat-tailwind-theme.css",
  "spec/tailwind-compat-tailwind-utilities.ts",
  "spec/tailwind-compat-tailwind-variants.ts",
]);

function json(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

test("accepts the immutable offline Tailwind compatibility contract", () => {
  const contract = assertTailwindCompatibilityContract();
  assert.equal(contract.contractId, "sytui.tailwind.compatibility");
  assert.equal(contract.revision, "0.7");
  assert.equal(contract.hashAlgorithm, "sha256");
  assert.equal(contract.compatibilityAxes.package, "exact-package-set");
  assert.equal(contract.migration.unknown, "fail-closed");
});

test("excludes exactly the pinned Tailwind snapshots from oxlint", () => {
  const config = json(new URL("../.oxlintrc.json", import.meta.url));
  assert.deepEqual(
    config.ignorePatterns.filter((path) => path.startsWith("spec/tailwind-compat-tailwind-")),
    OXLINT_TAILWIND_SNAPSHOT_PATHS,
  );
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

test("rejects a mutated immutable 0.5 inventory artifact", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const path = join(fixture, "spec/tailwind-compat-0.5.json");
    writeFileSync(path, Buffer.concat([readFileSync(path), Buffer.from("\n")]));
    assert.throws(
      () => assertTailwindCompatibilityContract(fixture),
      /historical inventory sha256 is stale/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

test("rejects a mutated immutable 0.6 inventory artifact", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const path = join(fixture, "spec/tailwind-compat-0.6.json");
    writeFileSync(path, Buffer.concat([readFileSync(path), Buffer.from("\n")]));
    assert.throws(
      () => assertTailwindCompatibilityContract(fixture),
      /historical inventory sha256 is stale/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

test("rejects a mutated immutable 0.6 inventory schema artifact", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const path = join(fixture, "spec/tailwind-compat.schema-0.6.json");
    writeFileSync(path, Buffer.concat([readFileSync(path), Buffer.from("\n")]));
    assert.throws(
      () => assertTailwindCompatibilityContract(fixture),
      /historical inventory schema sha256 is stale/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

test("rejects a same-revision rehash of the immutable 0.5 contract", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const contractPath = join(fixture, "spec/tailwind-compatibility-contract-0.5.json");
    const bytes = Buffer.concat([readFileSync(contractPath), Buffer.from("\n")]);
    writeFileSync(contractPath, bytes);
    const ledgerPath = join(fixture, "spec/tailwind-compatibility-revision-ledger.json");
    const ledger = json(ledgerPath);
    const historical = ledger.entries.find((entry) => entry.revision === "0.5");
    assert.ok(historical);
    historical.artifacts.manifestSha256 = createHash("sha256").update(bytes).digest("hex");
    writeJson(ledgerPath, ledger);
    assert.throws(
      () => assertTailwindCompatibilityContract(fixture),
      /historical artifact ledger is stale|trusted revision ledger/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});
