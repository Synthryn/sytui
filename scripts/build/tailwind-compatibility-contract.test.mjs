import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  assertTailwindCompatibilityContract,
  CONTRACT_PATH,
} from "./tailwind-compatibility-contract.mjs";
import { canonicalJson } from "./validate-tailwind-terminal-mapping.mjs";
import { writeMinimalReleaseFixture } from "../release/release-check-fixture.mjs";

const OXLINT_TAILWIND_SNAPSHOT_PATHS = Object.freeze([
  "spec/tailwind-compat-tailwind-build.html",
  "spec/tailwind-compat-tailwind-docs.html",
  "spec/tailwind-compat-tailwind-responsive.html",
  "spec/tailwind-compat-tailwind-states.html",
  "spec/tailwind-compat-tailwind-theme.css",
  "spec/tailwind-compat-tailwind-utilities.ts",
  "spec/tailwind-compat-tailwind-variants.ts",
]);
const OXFMT_TAILWIND_HISTORICAL_PATHS = Object.freeze([
  "spec/tailwind-compat-0.6.json",
  "spec/tailwind-compatibility-contract-0.7.json",
  "spec/tailwind-compatibility-contract-0.8.json",
  "spec/tailwind-compatibility-contract-0.9.json",
  "spec/tailwind-compatibility-contract-0.10.json",
  "spec/tailwind-compatibility-contract-0.11.json",
  "spec/tailwind-compatibility-contract-0.12.json",
  "spec/tailwind-compatibility-contract-0.13.json",
  "spec/tailwind-compatibility-contract-0.14.json",
  "spec/tailwind-compatibility-contract-0.15.json",
  "spec/tailwind-compatibility-contract-0.16.json",
  "spec/tailwind-compatibility-contract-0.17.json",
  "spec/tailwind-compatibility-contract-0.18.json",
  "spec/tailwind-compatibility-contract-0.19.json",
  "spec/tailwind-terminal-mapping-0.6.json",
  "spec/tailwind-terminal-mapping-0.7.json",
  "spec/tailwind-terminal-mapping-0.8.json",
  "spec/tailwind-terminal-mapping-0.9.json",
  "spec/tailwind-terminal-mapping-0.10.json",
  "spec/tailwind-terminal-mapping-0.11.json",
  "spec/tailwind-terminal-mapping-0.12.json",
  "spec/tailwind-terminal-mapping-0.13.json",
  "spec/tailwind-terminal-mapping-0.14.json",
  "spec/tailwind-terminal-mapping-0.15.json",
  "spec/tailwind-terminal-mapping-0.17.json",
  "spec/tailwind-terminal-mapping-0.18.json",
  "spec/tailwind-terminal-mapping-0.19.json",
  "spec/tailwind-terminal-mapping-0.20.json",
  "spec/tailwind-terminal-mapping-0.21.json",
  "spec/tailwind-compatibility-contract-0.22.json",
  "spec/tailwind-compatibility-contract-0.23.json",
  "spec/tailwind-compatibility-contract-0.24.json",
  "spec/tailwind-terminal-mapping-0.22.json",
  "spec/tailwind-terminal-mapping-0.24.json",
  "spec/tailwind-compatibility-contract-0.25.json",
  "spec/tailwind-terminal-mapping-0.25.json",
  "spec/tailwind-compatibility-contract-0.26.json",
  "spec/tailwind-terminal-mapping-0.26.json",
  "spec/tailwind-compatibility-contract-0.27.json",
  "spec/tailwind-terminal-mapping-0.27.json",
  "spec/tailwind-compatibility-contract-0.28.json",
  "spec/tailwind-terminal-mapping-0.28.json",
  "spec/tailwind-compatibility-contract-0.29.json",
  "spec/tailwind-terminal-mapping-0.29.json",
  "spec/tailwind-compatibility-contract-0.30.json",
  "spec/tailwind-terminal-mapping-0.30.json",
  "spec/tailwind-compatibility-contract-0.31.json",
  "spec/tailwind-terminal-mapping-0.31.json",
  "spec/tailwind-compatibility-contract-0.32.json",
  "spec/tailwind-terminal-mapping-0.32.json",
  "spec/tailwind-compatibility-contract-0.33.json",
  "spec/tailwind-terminal-mapping-0.33.json",
  "spec/tailwind-compatibility-contract-0.34.json",
  "spec/tailwind-terminal-mapping-0.34.json",
  "spec/tailwind-compatibility-contract-0.35.json",
  "spec/tailwind-terminal-mapping-0.35.json",
]);

function json(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

void test("accepts the immutable offline Tailwind compatibility contract", () => {
  const contract = assertTailwindCompatibilityContract();
  assert.equal(contract.contractId, "sytui.tailwind.compatibility");
  assert.equal(contract.revision, "0.38");
  assert.equal(contract.hashAlgorithm, "sha256");
  assert.equal(contract.compatibilityAxes.package, "exact-package-set");
  assert.equal(contract.migration.unknown, "fail-closed");
  assert.ok(contract.packageAgreement.packageNames.includes("@sytui/react"));
});

void test("excludes exactly the pinned Tailwind snapshots from oxlint", () => {
  const config = json(new URL("../../.oxlintrc.json", import.meta.url));
  assert.deepEqual(
    config.ignorePatterns.filter((path) => path.startsWith("spec/tailwind-compat-tailwind-")),
    OXLINT_TAILWIND_SNAPSHOT_PATHS,
  );
});

void test("excludes only exact immutable Tailwind artifacts from oxfmt", () => {
  const config = json(new URL("../../.oxfmtrc.json", import.meta.url));
  const tailwindPatterns = config.ignorePatterns.filter((path) => path.includes("tailwind"));
  assert.ok(
    tailwindPatterns.every((path) => !path.includes("*")),
    "Tailwind exclusions must name exact files, not wildcard patterns",
  );
  assert.deepEqual(
    tailwindPatterns.filter(
      (path) =>
        path.endsWith("-0.6.json") ||
        path.endsWith("-0.7.json") ||
        path.endsWith("-0.8.json") ||
        path.endsWith("-0.9.json") ||
        path.endsWith("-0.10.json") ||
        path.endsWith("-0.11.json") ||
        path.endsWith("-0.12.json") ||
        path.endsWith("-0.13.json") ||
        path.endsWith("-0.14.json") ||
        path.endsWith("-0.15.json") ||
        path.endsWith("-0.16.json") ||
        path.endsWith("-0.17.json") ||
        path.endsWith("-0.18.json") ||
        path.endsWith("-0.19.json") ||
        path.endsWith("-0.20.json") ||
        path.endsWith("-0.21.json") ||
        path.endsWith("-0.22.json") ||
        path.endsWith("-0.23.json") ||
        path.endsWith("-0.24.json") ||
        path.endsWith("-0.25.json") ||
        path.endsWith("-0.26.json") ||
        path.endsWith("-0.27.json") ||
        path.endsWith("-0.28.json") ||
        path.endsWith("-0.29.json") ||
        path.endsWith("-0.30.json") ||
        path.endsWith("-0.31.json") ||
        path.endsWith("-0.32.json") ||
        path.endsWith("-0.33.json") ||
        path.endsWith("-0.34.json") ||
        path.endsWith("-0.35.json"),
    ),
    OXFMT_TAILWIND_HISTORICAL_PATHS,
  );
});

void test("rejects a tampered canonical mapping before release", () => {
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

void test("rejects a contract whose manifest digest is stale", () => {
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

void test("rejects package metadata that drifts from the exact contract set", () => {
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

void test("rejects a forged same-revision rehash of the current contract and ledger", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const contractPath = join(fixture, CONTRACT_PATH);
    const contract = json(contractPath);
    contract.migration.key = "forged-key";
    const { manifestDigest: _digest, ...payload } = contract;
    contract.manifestDigest = createHash("sha256")
      .update(canonicalJson(payload), "utf8")
      .digest("hex");
    writeJson(contractPath, contract);
    const ledgerPath = join(fixture, "spec/tailwind-compatibility-revision-ledger.json");
    const ledger = json(ledgerPath);
    ledger.entries.at(-1).manifestDigest = contract.manifestDigest;
    writeJson(ledgerPath, ledger);
    assert.throws(
      () => assertTailwindCompatibilityContract(fixture),
      /migration rules are stale|trusted revision ledger/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});
