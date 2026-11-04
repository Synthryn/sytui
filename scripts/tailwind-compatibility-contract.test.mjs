import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import {
  assertTailwindCompatibilityContract,
  CONTRACT_PATH,
  ROOT,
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
  assert.equal(contract.revision, "0.36");
  assert.equal(contract.hashAlgorithm, "sha256");
  assert.equal(contract.compatibilityAxes.package, "exact-package-set");
  assert.equal(contract.migration.unknown, "fail-closed");
  assert.ok(contract.packageAgreement.packageNames.includes("@sytui/react"));
});

void test("preserves the prototype package agreement only in immutable compatibility 0.32", () => {
  const fixture = writeTailwindCompatibilityFixture();
  try {
    const contract = assertTailwindCompatibilityContract(fixture);
    const path = join(fixture, "spec/tailwind-compatibility-contract-0.32.json");
    const previous = json(path);
    assert.equal(previous.revision, "0.32");
    assert.equal(previous.packageAgreement.packageNames.length, 12);
    assert.deepEqual(
      contract.packageAgreement.packageNames,
      previous.packageAgreement.packageNames.filter((name) => !name.endsWith("/primitives")),
    );
    assert.deepEqual(previous.artifacts.inventory, contract.artifacts.inventory);
    writeFileSync(path, `${readFileSync(path, "utf8")}\n`);
    assert.throws(
      () => assertTailwindCompatibilityContract(fixture),
      /historical contract sha256 is stale/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("preserves the pre-React package agreement as immutable compatibility 0.23", () => {
  const fixture = writeTailwindCompatibilityFixture();
  try {
    const path = join(fixture, "spec/tailwind-compatibility-contract-0.23.json");
    const previous = json(path);
    const reactContract = json(join(fixture, "spec/tailwind-compatibility-contract-0.24.json"));
    assertTailwindCompatibilityContract(fixture);
    assert.equal(reactContract.revision, "0.24");
    assert.equal(reactContract.packageAgreement.packageNames.includes("@sytui/react"), true);
    assert.equal(previous.revision, "0.23");
    assert.equal(previous.packageAgreement.packageNames.includes("@sytui/react"), false);
    assert.deepEqual(previous.artifacts, reactContract.artifacts);
    writeFileSync(path, `${readFileSync(path, "utf8")}\n`);
    assert.throws(
      () => assertTailwindCompatibilityContract(fixture),
      /historical contract sha256 is stale/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("resolves only compatibility 0.20 from exact frozen archive bytes", () => {
  const fixture = writeTailwindCompatibilityFixture();
  const archiveMappingPath = join(fixture, "spec/tailwind-terminal-mapping-0.20.json");
  const archiveContractPath = join(fixture, "spec/tailwind-compatibility-contract-0.20.json");
  const otherRevisionMappingPath = join(fixture, "spec/tailwind-terminal-mapping-0.18.json");
  const originalMapping = readFileSync(archiveMappingPath);
  const originalContract = readFileSync(archiveContractPath);
  const originalOtherRevision = readFileSync(otherRevisionMappingPath);

  try {
    assert.equal(assertTailwindCompatibilityContract(fixture).revision, "0.36");
    rmSync(archiveMappingPath);
    assert.throws(
      () => assertTailwindCompatibilityContract(fixture),
      /historical mapping is missing: spec\/tailwind-terminal-mapping-0\.20\.json/u,
    );
    writeFileSync(archiveMappingPath, originalMapping);

    writeFileSync(archiveContractPath, Buffer.concat([originalContract, Buffer.from("\n")]));
    assert.throws(
      () => assertTailwindCompatibilityContract(fixture),
      /historical contract sha256 is stale/u,
    );
    writeFileSync(archiveContractPath, originalContract);

    writeFileSync(
      otherRevisionMappingPath,
      Buffer.concat([originalOtherRevision, Buffer.from("\n")]),
    );
    assert.throws(
      () => assertTailwindCompatibilityContract(fixture),
      /historical mapping sha256 is stale/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("authenticates compatibility 0.21 snapshots without changing its ledger row", () => {
  const fixture = writeTailwindCompatibilityFixture();
  const archiveMappingPath = join(fixture, "spec/tailwind-terminal-mapping-0.21.json");
  const archiveContractPath = join(fixture, "spec/tailwind-compatibility-contract-0.21.json");
  const ledger = json(join(fixture, "spec/tailwind-compatibility-revision-ledger.json"));
  const history = ledger.entries.find((entry) => entry.revision === "0.21");
  assert.ok(history);
  assert.deepEqual(Object.keys(history).toSorted(), [
    "contractId",
    "manifest",
    "manifestDigest",
    "revision",
  ]);

  const originalMapping = readFileSync(archiveMappingPath);
  const originalContract = readFileSync(archiveContractPath);
  try {
    assert.equal(assertTailwindCompatibilityContract(fixture).revision, "0.36");

    rmSync(archiveMappingPath);
    assert.throws(
      () => assertTailwindCompatibilityContract(fixture),
      /historical mapping is missing: spec\/tailwind-terminal-mapping-0\.21\.json/u,
    );
    writeFileSync(archiveMappingPath, originalMapping);

    writeFileSync(archiveContractPath, Buffer.concat([originalContract, Buffer.from("\n")]));
    assert.throws(
      () => assertTailwindCompatibilityContract(fixture),
      /historical 0\.21 contract sha256 is stale/u,
    );
    writeFileSync(archiveContractPath, originalContract);

    writeFileSync(archiveMappingPath, Buffer.concat([originalMapping, Buffer.from("\n")]));
    assert.throws(
      () => assertTailwindCompatibilityContract(fixture),
      /historical 0\.21 mapping sha256 is stale/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("resolves compatibility 0.22 from its exact archived bytes", () => {
  const fixture = writeTailwindCompatibilityFixture();
  const archiveMappingPath = join(fixture, "spec/tailwind-terminal-mapping-0.22.json");
  const archiveContractPath = join(fixture, "spec/tailwind-compatibility-contract-0.22.json");
  const originalMapping = readFileSync(archiveMappingPath);
  const originalContract = readFileSync(archiveContractPath);

  try {
    assert.equal(assertTailwindCompatibilityContract(fixture).revision, "0.36");
    assert.equal(json(archiveContractPath).revision, "0.22");
    assert.equal(json(archiveMappingPath).revision, "0.19");

    rmSync(archiveMappingPath);
    assert.throws(
      () => assertTailwindCompatibilityContract(fixture),
      /historical mapping is missing: spec\/tailwind-terminal-mapping-0\.22\.json/u,
    );
    writeFileSync(archiveMappingPath, originalMapping);

    writeFileSync(archiveContractPath, Buffer.concat([originalContract, Buffer.from("\n")]));
    assert.throws(
      () => assertTailwindCompatibilityContract(fixture),
      /historical contract sha256 is stale/u,
    );
    writeFileSync(archiveContractPath, originalContract);

    writeFileSync(archiveMappingPath, Buffer.concat([originalMapping, Buffer.from("\n")]));
    assert.throws(
      () => assertTailwindCompatibilityContract(fixture),
      /historical mapping sha256 is stale/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("resolves compatibility 0.23 and 0.24 from their shared frozen mapping", () => {
  const fixture = writeTailwindCompatibilityFixture();
  const archivePath = join(fixture, "spec/tailwind-terminal-mapping-0.24.json");
  const originalMapping = readFileSync(archivePath);
  try {
    assert.equal(assertTailwindCompatibilityContract(fixture).revision, "0.36");
    assert.equal(json(archivePath).revision, "0.20");
    for (const revision of ["0.23", "0.24"]) {
      const contractPath = join(fixture, `spec/tailwind-compatibility-contract-${revision}.json`);
      const originalContract = readFileSync(contractPath);
      assert.equal(
        json(contractPath).artifacts.mapping.mappingDigest,
        json(archivePath).mappingDigest,
      );
      writeFileSync(contractPath, Buffer.concat([originalContract, Buffer.from("\n")]));
      assert.throws(
        () => assertTailwindCompatibilityContract(fixture),
        /historical contract sha256 is stale/u,
      );
      writeFileSync(contractPath, originalContract);
    }
    rmSync(archivePath);
    assert.throws(
      () => assertTailwindCompatibilityContract(fixture),
      /historical mapping is missing: spec\/tailwind-terminal-mapping-0\.24\.json/u,
    );
    writeFileSync(archivePath, Buffer.concat([originalMapping, Buffer.from("\n")]));
    assert.throws(
      () => assertTailwindCompatibilityContract(fixture),
      /historical mapping sha256 is stale/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("excludes exactly the pinned Tailwind snapshots from oxlint", () => {
  const config = json(new URL("../.oxlintrc.json", import.meta.url));
  assert.deepEqual(
    config.ignorePatterns.filter((path) => path.startsWith("spec/tailwind-compat-tailwind-")),
    OXLINT_TAILWIND_SNAPSHOT_PATHS,
  );
});

void test("excludes only exact immutable Tailwind artifacts from oxfmt", () => {
  const config = json(new URL("../.oxfmtrc.json", import.meta.url));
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

function writeTailwindCompatibilityFixture() {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-tailwind-contract-"));
  cpSync(join(ROOT, "spec"), join(fixture, "spec"), { recursive: true });
  mkdirSync(join(fixture, "packages/sytui"), { recursive: true });
  cpSync(
    join(ROOT, "packages/sytui/release-metadata.json"),
    join(fixture, "packages/sytui/release-metadata.json"),
  );
  return fixture;
}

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

void test("rejects a mutated immutable 0.5 inventory artifact", () => {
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

void test("rejects a mutated immutable 0.6 inventory artifact", () => {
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

void test("rejects a mutated immutable 0.6 mapping artifact", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const path = join(fixture, "spec/tailwind-terminal-mapping-0.6.json");
    writeFileSync(path, Buffer.concat([readFileSync(path), Buffer.from("\n")]));
    assert.throws(
      () => assertTailwindCompatibilityContract(fixture),
      /historical mapping sha256 is stale/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("rejects a mutated immutable 0.6 inventory schema artifact", () => {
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

void test("rejects a same-revision rehash of the immutable 0.5 contract", () => {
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
