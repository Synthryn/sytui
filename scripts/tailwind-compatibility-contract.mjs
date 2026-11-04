#!/usr/bin/env node

import { createHash } from "node:crypto";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  canonicalJson,
  createMappingDigest,
  validateMapping,
} from "./validate-tailwind-terminal-mapping.mjs";
import { CANONICAL_SOURCE_IDS } from "./tailwind-compat.mjs";
import {
  CONTRACT_ID,
  CONTRACT_PATH,
  TRUSTED_0_21_ARCHIVE,
  TRUSTED_REVISION_HISTORY,
  INVENTORY_PATH,
  INVENTORY_SCHEMA_PATH,
  MAPPING_PATH,
  HISTORICAL_0_20_MAPPING_ARCHIVE_PATH,
  HISTORICAL_0_20_CONTRACT_ARCHIVE_PATH,
  HISTORICAL_0_22_MAPPING_ARCHIVE_PATH,
  HISTORICAL_0_22_CONTRACT_ARCHIVE_PATH,
  STYLE_CATALOG_PATH,
} from "./tailwind-compatibility-history.mjs";

export { CONTRACT_ID, CONTRACT_PATH } from "./tailwind-compatibility-history.mjs";

export const ROOT = resolve(import.meta.dirname, "..");
export const CONTRACT_REVISION = "0.36";
export const LEDGER_PATH = "spec/tailwind-compatibility-revision-ledger.json";
export const METADATA_PATH = "packages/sytui/release-metadata.json";

const HASH_ALGORITHM = "sha256";
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const REVISION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const PACKAGE_AGREEMENT_KEYS = Object.freeze([
  "bunEngine",
  "internalDependencyPins",
  "nodeEngine",
  "packageNames",
  "private",
  "version",
]);
const ARTIFACT_KEYS = Object.freeze(["inventory", "mapping", "styleCatalog"]);
const CONTRACT_KEYS = Object.freeze([
  "artifacts",
  "compatibilityAxes",
  "contractId",
  "hashAlgorithm",
  "manifestDigest",
  "migration",
  "packageAgreement",
  "revision",
]);
const COMPATIBILITY_AXES = Object.freeze({
  contract: "exact-major-minor",
  inventory: "exact-sha256",
  mapping: "exact-sha256",
  package: "exact-package-set",
  styleCatalog: "exact-revision-and-sha256",
});
const MIGRATION_RULES = Object.freeze({
  breaking: "new-major-minor",
  compatible: "same-major-minor",
  key: "contract-major-minor",
  unknown: "fail-closed",
});

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function sha256(bytes) {
  return createHash(HASH_ALGORITHM).update(bytes).digest("hex");
}

function readRegularFile(root, path, label) {
  const absolutePath = join(root, path);
  let metadata;
  try {
    metadata = lstatSync(absolutePath);
  } catch (error) {
    throw new Error(`tailwind compatibility ${label} is missing: ${path}`, { cause: error });
  }
  if (metadata.isSymbolicLink() || !metadata.isFile() || metadata.size === 0) {
    throw new Error(`tailwind compatibility ${label} is not a regular file: ${path}`);
  }
  return readFileSync(absolutePath);
}

function readJson(root, path, label) {
  const bytes = readRegularFile(root, path, label);
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    throw new Error(`tailwind compatibility ${label} is not valid JSON: ${path}`, {
      cause: error,
    });
  }
}

function writeJson(root, path, value) {
  writeFileSync(join(root, path), `${JSON.stringify(value, null, 2)}\n`);
}

function assertExactKeys(value, expected, label) {
  if (!isRecord(value)) throw new Error(`tailwind compatibility ${label} is malformed`);
  const actual = Object.keys(value).toSorted((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  const keys = [...expected].toSorted((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  if (actual.length !== keys.length || actual.some((key, index) => key !== keys[index])) {
    throw new Error(`tailwind compatibility ${label} has unexpected fields`);
  }
}

function assertSha256(value, label) {
  if (typeof value !== "string" || !SHA256_PATTERN.test(value)) {
    throw new Error(`tailwind compatibility ${label} is not a sha256 digest`);
  }
}

function assertRevision(value, label) {
  if (typeof value !== "string" || !REVISION_PATTERN.test(value)) {
    throw new Error(`tailwind compatibility ${label} revision is invalid`);
  }
}

function manifestDigest(manifest) {
  if (!isRecord(manifest)) throw new Error("tailwind compatibility manifest is malformed");
  const { manifestDigest: _manifestDigest, ...payload } = manifest;
  return sha256(Buffer.from(canonicalJson(payload), "utf8"));
}

function styleCatalogDigest(catalog) {
  if (!isRecord(catalog) || typeof catalog.manifestDigest !== "string") {
    throw new Error("tailwind compatibility style catalog digest is missing");
  }
  const { manifestDigest: _manifestDigest, vectors: _vectors, ...payload } = catalog;
  return sha256(Buffer.from(canonicalJson(payload), "utf8"));
}

function packageAgreementFromMetadata(metadata) {
  if (!isRecord(metadata?.packageSet)) {
    throw new Error("tailwind compatibility package agreement is missing from release metadata");
  }
  const packageSet = metadata.packageSet;
  const agreement = Object.fromEntries(PACKAGE_AGREEMENT_KEYS.map((key) => [key, packageSet[key]]));
  assertExactKeys(agreement, PACKAGE_AGREEMENT_KEYS, "package agreement");
  return agreement;
}

export function createContract(root = ROOT, metadata = readJson(root, METADATA_PATH, "metadata")) {
  const inventoryBytes = readRegularFile(root, INVENTORY_PATH, "inventory");
  const inventory = JSON.parse(inventoryBytes.toString("utf8"));
  const inventorySchemaBytes = readRegularFile(root, INVENTORY_SCHEMA_PATH, "inventory schema");
  const mappingBytes = readRegularFile(root, MAPPING_PATH, "terminal mapping");
  const mapping = JSON.parse(mappingBytes.toString("utf8"));
  const styleCatalogBytes = readRegularFile(root, STYLE_CATALOG_PATH, "style catalog");
  const styleCatalog = JSON.parse(styleCatalogBytes.toString("utf8"));
  const contract = {
    contractId: CONTRACT_ID,
    revision: CONTRACT_REVISION,
    hashAlgorithm: HASH_ALGORITHM,
    artifacts: {
      inventory: {
        path: INVENTORY_PATH,
        schemaPath: INVENTORY_SCHEMA_PATH,
        revision: inventory.schemaVersion,
        sha256: sha256(inventoryBytes),
        schemaSha256: sha256(inventorySchemaBytes),
      },
      mapping: {
        path: MAPPING_PATH,
        revision: mapping.revision,
        sha256: sha256(mappingBytes),
        mappingDigest: mapping.mappingDigest,
      },
      styleCatalog: {
        path: STYLE_CATALOG_PATH,
        contractId: styleCatalog.contractId,
        revision: styleCatalog.revision,
        sha256: sha256(styleCatalogBytes),
        manifestDigest: styleCatalog.manifestDigest,
      },
    },
    packageAgreement: packageAgreementFromMetadata(metadata),
    compatibilityAxes: { ...COMPATIBILITY_AXES },
    migration: { ...MIGRATION_RULES },
  };
  return { ...contract, manifestDigest: manifestDigest(contract) };
}

function assertArtifactFile(root, artifact, path, label) {
  if (artifact.path !== path)
    throw new Error(`tailwind compatibility ${label} path is not canonical`);
  assertSha256(artifact.sha256, `${label} artifact`);
  const bytes = readRegularFile(root, path, label);
  if (sha256(bytes) !== artifact.sha256) {
    throw new Error(`tailwind compatibility ${label} sha256 is stale`);
  }
  return bytes;
}

function assertInventorySources(root, inventory) {
  if (
    !Array.isArray(inventory.sources) ||
    inventory.sources.length !== CANONICAL_SOURCE_IDS.length
  ) {
    throw new Error("tailwind compatibility inventory sources are not canonical");
  }
  for (const [index, source] of inventory.sources.entries()) {
    if (!isRecord(source) || source.id !== CANONICAL_SOURCE_IDS[index]) {
      throw new Error("tailwind compatibility inventory sources are not canonical");
    }
    if (source.hashAlgorithm !== HASH_ALGORITHM) {
      throw new Error("tailwind compatibility inventory source hash algorithm is stale");
    }
    assertSha256(source.sha256, `inventory source ${String(source.id)}`);
    const bytes = readRegularFile(root, source.snapshotPath, `inventory source ${source.id}`);
    if (sha256(bytes) !== source.sha256) {
      throw new Error(`tailwind compatibility inventory source ${source.id} sha256 is stale`);
    }
  }
}

function assertPackageAgreement(metadata, packageAgreement) {
  assertExactKeys(packageAgreement, PACKAGE_AGREEMENT_KEYS, "package agreement");
  const packageSet = packageAgreementFromMetadata(metadata);
  if (canonicalJson(packageSet) !== canonicalJson(packageAgreement)) {
    throw new Error("tailwind compatibility package agreement is not in lockstep");
  }
  if (
    !Array.isArray(packageAgreement.packageNames) ||
    packageAgreement.packageNames.some((name) => typeof name !== "string")
  ) {
    throw new Error("tailwind compatibility package names are malformed");
  }
}

function assertHistoricalArtifacts(root, expected, entry) {
  if (expected.contractId === CONTRACT_ID && expected.revision === "0.21") {
    const contractBytes = readRegularFile(
      root,
      TRUSTED_0_21_ARCHIVE.contract.path,
      "historical contract",
    );
    if (sha256(contractBytes) !== TRUSTED_0_21_ARCHIVE.contract.sha256) {
      throw new Error("tailwind compatibility historical 0.21 contract sha256 is stale");
    }
    const historicalContract = JSON.parse(contractBytes.toString("utf8"));
    if (
      historicalContract.contractId !== expected.contractId ||
      historicalContract.revision !== expected.revision ||
      historicalContract.manifestDigest !== expected.manifestDigest ||
      manifestDigest(historicalContract) !== expected.manifestDigest
    ) {
      throw new Error("tailwind compatibility historical 0.21 contract is not immutable");
    }

    const mappingBytes = readRegularFile(
      root,
      TRUSTED_0_21_ARCHIVE.mapping.path,
      "historical mapping",
    );
    if (sha256(mappingBytes) !== TRUSTED_0_21_ARCHIVE.mapping.sha256) {
      throw new Error("tailwind compatibility historical 0.21 mapping sha256 is stale");
    }
    const historicalMapping = JSON.parse(mappingBytes.toString("utf8"));
    const mappingArtifact = historicalContract.artifacts?.mapping;
    if (
      mappingArtifact?.path !== MAPPING_PATH ||
      mappingArtifact.revision !== historicalMapping.revision ||
      mappingArtifact.sha256 !== TRUSTED_0_21_ARCHIVE.mapping.sha256 ||
      mappingArtifact.mappingDigest !== TRUSTED_0_21_ARCHIVE.mapping.mappingDigest ||
      historicalMapping.contractId !== "sytui.tailwind-terminal-mapping" ||
      historicalMapping.revision !== "0.18" ||
      historicalMapping.mappingDigest !== TRUSTED_0_21_ARCHIVE.mapping.mappingDigest ||
      historicalMapping.inventory?.digest !== historicalContract.artifacts?.inventory?.sha256
    ) {
      throw new Error("tailwind compatibility historical 0.21 mapping is not immutable");
    }
    return;
  }

  const expectedArtifacts = expected.artifacts;
  if (expectedArtifacts === undefined) return;
  assertExactKeys(
    entry.artifacts,
    ["inventory", "manifestSha256", "mapping"],
    "historical artifacts",
  );
  const inventoryKeys = ["path", "sha256"];
  if (expectedArtifacts.inventory.schemaPath !== undefined) {
    inventoryKeys.push("schemaPath", "schemaSha256");
  }
  assertExactKeys(entry.artifacts.inventory, inventoryKeys, "historical inventory");
  assertExactKeys(
    entry.artifacts.mapping,
    ["mappingDigest", "path", "sha256"],
    "historical mapping",
  );
  if (canonicalJson(entry.artifacts) !== canonicalJson(expectedArtifacts)) {
    throw new Error("tailwind compatibility historical artifact ledger is stale");
  }

  const isArchived020 = expected.contractId === CONTRACT_ID && expected.revision === "0.20";
  const isArchived022 = expected.contractId === CONTRACT_ID && expected.revision === "0.22";
  const historicalContractPath =
    expected.revision === "0.35"
      ? "spec/tailwind-compatibility-contract-0.35.json"
      : expected.revision === "0.34"
        ? "spec/tailwind-compatibility-contract-0.34.json"
        : expected.revision === "0.33"
          ? "spec/tailwind-compatibility-contract-0.33.json"
          : expected.revision === "0.32"
            ? "spec/tailwind-compatibility-contract-0.32.json"
            : expected.revision === "0.31"
              ? "spec/tailwind-compatibility-contract-0.31.json"
              : expected.revision === "0.30"
                ? "spec/tailwind-compatibility-contract-0.30.json"
                : expected.revision === "0.29"
                  ? "spec/tailwind-compatibility-contract-0.29.json"
                  : expected.revision === "0.28"
                    ? "spec/tailwind-compatibility-contract-0.28.json"
                    : expected.revision === "0.27"
                      ? "spec/tailwind-compatibility-contract-0.27.json"
                      : expected.revision === "0.26"
                        ? "spec/tailwind-compatibility-contract-0.26.json"
                        : expected.revision === "0.25"
                          ? "spec/tailwind-compatibility-contract-0.25.json"
                          : expected.revision === "0.24"
                            ? "spec/tailwind-compatibility-contract-0.24.json"
                            : expected.revision === "0.23"
                              ? "spec/tailwind-compatibility-contract-0.23.json"
                              : isArchived022
                                ? HISTORICAL_0_22_CONTRACT_ARCHIVE_PATH
                                : isArchived020
                                  ? HISTORICAL_0_20_CONTRACT_ARCHIVE_PATH
                                  : expected.manifest;
  const historicalMappingPath =
    expected.revision === "0.35"
      ? "spec/tailwind-terminal-mapping-0.35.json"
      : expected.revision === "0.34"
        ? "spec/tailwind-terminal-mapping-0.34.json"
        : expected.revision === "0.33"
          ? "spec/tailwind-terminal-mapping-0.33.json"
          : expected.revision === "0.32"
            ? "spec/tailwind-terminal-mapping-0.32.json"
            : expected.revision === "0.31"
              ? "spec/tailwind-terminal-mapping-0.31.json"
              : expected.revision === "0.30"
                ? "spec/tailwind-terminal-mapping-0.30.json"
                : expected.revision === "0.29"
                  ? "spec/tailwind-terminal-mapping-0.29.json"
                  : expected.revision === "0.28"
                    ? "spec/tailwind-terminal-mapping-0.28.json"
                    : expected.revision === "0.27"
                      ? "spec/tailwind-terminal-mapping-0.27.json"
                      : expected.revision === "0.26"
                        ? "spec/tailwind-terminal-mapping-0.26.json"
                        : expected.revision === "0.25"
                          ? "spec/tailwind-terminal-mapping-0.25.json"
                          : ["0.23", "0.24"].includes(expected.revision)
                            ? "spec/tailwind-terminal-mapping-0.24.json"
                            : isArchived022
                              ? HISTORICAL_0_22_MAPPING_ARCHIVE_PATH
                              : isArchived020
                                ? HISTORICAL_0_20_MAPPING_ARCHIVE_PATH
                                : expectedArtifacts.mapping.path;
  const manifestBytes = readRegularFile(root, historicalContractPath, "historical contract");
  if (sha256(manifestBytes) !== expectedArtifacts.manifestSha256) {
    throw new Error("tailwind compatibility historical contract sha256 is stale");
  }
  const historicalContract = JSON.parse(manifestBytes.toString("utf8"));
  if (
    historicalContract.contractId !== expected.contractId ||
    historicalContract.revision !== expected.revision ||
    historicalContract.manifestDigest !== expected.manifestDigest ||
    manifestDigest(historicalContract) !== expected.manifestDigest
  ) {
    throw new Error("tailwind compatibility historical contract is not immutable");
  }

  const inventoryBytes = readRegularFile(
    root,
    expectedArtifacts.inventory.path,
    "historical inventory",
  );
  if (sha256(inventoryBytes) !== expectedArtifacts.inventory.sha256) {
    throw new Error("tailwind compatibility historical inventory sha256 is stale");
  }
  if (expectedArtifacts.inventory.schemaPath !== undefined) {
    assertSha256(expectedArtifacts.inventory.schemaSha256, "historical inventory schema");
    const schemaBytes = readRegularFile(
      root,
      expectedArtifacts.inventory.schemaPath,
      "historical inventory schema",
    );
    if (sha256(schemaBytes) !== expectedArtifacts.inventory.schemaSha256) {
      throw new Error("tailwind compatibility historical inventory schema sha256 is stale");
    }
  }
  const mappingBytes = readRegularFile(root, historicalMappingPath, "historical mapping");
  if (sha256(mappingBytes) !== expectedArtifacts.mapping.sha256) {
    throw new Error("tailwind compatibility historical mapping sha256 is stale");
  }
  const historicalMapping = JSON.parse(mappingBytes.toString("utf8"));
  if (
    historicalMapping.mappingDigest !== expectedArtifacts.mapping.mappingDigest ||
    historicalMapping.inventory?.digest !== expectedArtifacts.inventory.sha256
  ) {
    throw new Error("tailwind compatibility historical mapping is not immutable");
  }
}

function assertLedger(root, contract) {
  const ledger = readJson(root, LEDGER_PATH, "revision ledger");
  assertExactKeys(ledger, ["entries", "hashAlgorithm", "ledgerRevision"], "revision ledger");
  if (ledger.hashAlgorithm !== HASH_ALGORITHM || ledger.ledgerRevision !== CONTRACT_REVISION) {
    throw new Error("tailwind compatibility revision ledger is stale");
  }
  if (!Array.isArray(ledger.entries) || ledger.entries.length !== TRUSTED_REVISION_HISTORY.length) {
    throw new Error("tailwind compatibility revision ledger is stale");
  }
  for (const [index, expected] of TRUSTED_REVISION_HISTORY.entries()) {
    const entry = ledger.entries[index];
    const entryKeys = ["contractId", "manifest", "manifestDigest", "revision"];
    if (expected?.artifacts !== undefined) entryKeys.push("artifacts");
    assertExactKeys(entry, entryKeys, "revision entry");
    if (
      expected === undefined ||
      entry.contractId !== expected.contractId ||
      entry.revision !== expected.revision ||
      entry.manifest !== expected.manifest ||
      entry.manifestDigest !== expected.manifestDigest ||
      expected.manifestDigest === ""
    ) {
      throw new Error("tailwind compatibility contract is not in the trusted revision ledger");
    }
    assertSha256(entry.manifestDigest, "revision entry manifest digest");
    assertHistoricalArtifacts(root, expected, entry);
  }
  const latest = TRUSTED_REVISION_HISTORY.at(-1);
  if (
    latest === undefined ||
    latest.revision !== contract.revision ||
    latest.manifestDigest !== contract.manifestDigest
  ) {
    throw new Error("tailwind compatibility contract is not the latest trusted revision");
  }
}

export function assertTailwindCompatibilityContract(
  root = ROOT,
  metadata = readJson(root, METADATA_PATH, "metadata"),
) {
  const contract = readJson(root, CONTRACT_PATH, "contract");
  assertExactKeys(contract, CONTRACT_KEYS, "contract");
  if (
    contract.contractId !== CONTRACT_ID ||
    contract.revision !== CONTRACT_REVISION ||
    contract.hashAlgorithm !== HASH_ALGORITHM
  ) {
    throw new Error("tailwind compatibility contract identity is stale");
  }
  assertSha256(contract.manifestDigest, "contract manifest digest");
  if (manifestDigest(contract) !== contract.manifestDigest) {
    throw new Error("tailwind compatibility contract manifest digest is invalid");
  }
  assertExactKeys(
    contract.compatibilityAxes,
    Object.keys(COMPATIBILITY_AXES),
    "compatibility axes",
  );
  if (canonicalJson(contract.compatibilityAxes) !== canonicalJson(COMPATIBILITY_AXES)) {
    throw new Error("tailwind compatibility axes are stale");
  }
  assertExactKeys(contract.migration, Object.keys(MIGRATION_RULES), "migration rules");
  if (canonicalJson(contract.migration) !== canonicalJson(MIGRATION_RULES)) {
    throw new Error("tailwind compatibility migration rules are stale");
  }

  assertExactKeys(contract.artifacts, ARTIFACT_KEYS, "artifacts");
  const inventoryArtifact = contract.artifacts.inventory;
  const mappingArtifact = contract.artifacts.mapping;
  const styleCatalogArtifact = contract.artifacts.styleCatalog;
  assertExactKeys(
    inventoryArtifact,
    ["path", "revision", "schemaPath", "schemaSha256", "sha256"],
    "inventory artifact",
  );
  assertExactKeys(
    mappingArtifact,
    ["mappingDigest", "path", "revision", "sha256"],
    "mapping artifact",
  );
  assertExactKeys(
    styleCatalogArtifact,
    ["contractId", "manifestDigest", "path", "revision", "sha256"],
    "style catalog artifact",
  );

  const inventoryBytes = assertArtifactFile(root, inventoryArtifact, INVENTORY_PATH, "inventory");
  const inventory = JSON.parse(inventoryBytes.toString("utf8"));
  assertRevision(inventoryArtifact.revision, "inventory artifact");
  if (inventory.schemaVersion !== inventoryArtifact.revision) {
    throw new Error("tailwind compatibility inventory revision is stale");
  }
  const schemaBytes = assertArtifactFile(
    root,
    { path: inventoryArtifact.schemaPath, sha256: inventoryArtifact.schemaSha256 },
    INVENTORY_SCHEMA_PATH,
    "inventory schema",
  );
  if (schemaBytes.length === 0) throw new Error("tailwind compatibility inventory schema is empty");
  assertInventorySources(root, inventory);

  const mappingBytes = assertArtifactFile(root, mappingArtifact, MAPPING_PATH, "terminal mapping");
  const mapping = JSON.parse(mappingBytes.toString("utf8"));
  assertRevision(mappingArtifact.revision, "mapping artifact");
  if (
    mapping.contractId !== "sytui.tailwind-terminal-mapping" ||
    mapping.revision !== mappingArtifact.revision ||
    mapping.mappingDigest !== mappingArtifact.mappingDigest ||
    mapping.inventory?.digest !== inventoryArtifact.sha256
  ) {
    throw new Error("tailwind compatibility terminal mapping is stale");
  }
  if (createMappingDigest(mapping) !== mapping.mappingDigest) {
    throw new Error("tailwind compatibility terminal mapping digest is invalid");
  }

  const styleCatalogBytes = assertArtifactFile(
    root,
    styleCatalogArtifact,
    STYLE_CATALOG_PATH,
    "style catalog",
  );
  const styleCatalog = JSON.parse(styleCatalogBytes.toString("utf8"));
  if (
    styleCatalog.contractId !== styleCatalogArtifact.contractId ||
    styleCatalog.revision !== styleCatalogArtifact.revision ||
    styleCatalog.manifestDigest !== styleCatalogArtifact.manifestDigest ||
    styleCatalogDigest(styleCatalog) !== styleCatalog.manifestDigest
  ) {
    throw new Error("tailwind compatibility style catalog is stale");
  }

  const mappingErrors = validateMapping(mapping, inventory, styleCatalog, inventoryArtifact.sha256);
  if (mappingErrors.length > 0) {
    throw new Error(
      `tailwind compatibility terminal mapping is invalid: ${mappingErrors.join("; ")}`,
    );
  }
  assertPackageAgreement(metadata, contract.packageAgreement);

  const metadataContract = metadata.tailwindContract;
  assertExactKeys(
    metadataContract,
    ["id", "manifest", "manifestDigest", "migrationKey", "revision"],
    "metadata contract",
  );
  if (
    metadataContract.id !== CONTRACT_ID ||
    metadataContract.revision !== CONTRACT_REVISION ||
    metadataContract.manifest !== CONTRACT_PATH ||
    metadataContract.manifestDigest !== contract.manifestDigest ||
    metadataContract.migrationKey !== MIGRATION_RULES.key
  ) {
    throw new Error("tailwind compatibility metadata is not in lockstep");
  }
  assertLedger(root, contract);
  return contract;
}

export function updateTailwindCompatibilityContract(root = ROOT) {
  const metadata = readJson(root, METADATA_PATH, "metadata");
  const contract = createContract(root, metadata);
  writeJson(root, CONTRACT_PATH, contract);
  metadata.tailwindContract = {
    id: CONTRACT_ID,
    revision: CONTRACT_REVISION,
    manifest: CONTRACT_PATH,
    manifestDigest: contract.manifestDigest,
    migrationKey: MIGRATION_RULES.key,
  };
  writeJson(root, METADATA_PATH, metadata);
  return contract;
}

if (process.argv[1] === import.meta.filename) {
  if (process.argv.includes("--write")) {
    process.stdout.write(`${JSON.stringify(updateTailwindCompatibilityContract(), null, 2)}\n`);
  } else {
    process.stdout.write(`${JSON.stringify(createContract(), null, 2)}\n`);
  }
}
