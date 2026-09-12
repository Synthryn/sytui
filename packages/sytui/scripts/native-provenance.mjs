#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import provenanceSchema from "../../sytui-host-node/native-provenance-schema.json" with { type: "json" };
import {
  createNativeProvenanceSchema,
  activatedFeatures,
  assertActivatedFeatures,
  expressionLicenseIds,
  SPDX_IDS,
} from "./native-provenance-schema.mjs";
import * as provenanceFormat from "./native-provenance-format.mjs";
import { assertPinnedReleaseToolchainIdentity } from "../../../scripts/release-toolchain.mjs";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPOSITORY_ROOT = resolve(PACKAGE_ROOT, "../..");
const HOST_ROOT = join(REPOSITORY_ROOT, "packages/sytui-host-node");
const CARGO_LOCK = join(REPOSITORY_ROOT, "Cargo.lock");
const INVENTORY_PATH = join(HOST_ROOT, "native-dependency-inventory.json");
const LICENSE_SOURCE_PATH = join(HOST_ROOT, "native-license-sources.json");
const ROOT_NOTICE_PATH = join(REPOSITORY_ROOT, "THIRD-PARTY-NOTICES");
const NATIVE_SLICE_MANIFEST_PATH = join(REPOSITORY_ROOT, "spec/sytui/native-slice-manifest.json");
const SPEC_MANIFEST_PATH = join(REPOSITORY_ROOT, "spec/sytui/manifest.json");
const NATIVE_ARTIFACT_CONFIG_PATH = join(HOST_ROOT, "native-artifacts.json");
const BUILD_SCRIPT_PATH = join(HOST_ROOT, "scripts/build-native.mjs");
const PROVENANCE_SCRIPT_PATH = join(PACKAGE_ROOT, "scripts/native-provenance.mjs");
const NATIVE_WORKSPACE_DIRECTORIES = Object.freeze(
  provenanceSchema.paths.nativeBuildInputRoots.filter(
    (path) => path.startsWith("crates/") || path.startsWith("packages/"),
  ),
);
const NATIVE_BUILD_INPUT_ROOTS = Object.freeze([...provenanceSchema.paths.nativeBuildInputRoots]);
const NATIVE_PROVENANCE_INPUT_PATHS = Object.freeze([
  ...NATIVE_BUILD_INPUT_ROOTS,
  "packages/sytui-host-node/native-artifacts.json",
  "packages/sytui-host-node/native-dependency-inventory.json",
  "packages/sytui-host-node/native-license-sources.json",
  "packages/sytui-host-node/THIRD-PARTY-NOTICES",
  "packages/sytui-host-node/scripts/build-native.mjs",
  "packages/sytui-host-node/scripts/native-aggregate.mjs",
  "packages/sytui/scripts/native-provenance.mjs",
  "packages/sytui/scripts/native-provenance-schema.mjs",
  "packages/sytui/scripts/native-provenance-format.mjs",
  "spec/sytui/native-slice-manifest.json",
  "spec/sytui/manifest.json",
  "LICENSE",
  "THIRD-PARTY-NOTICES",
]);
const ARTIFACT_RELATIVE_PATH = "dist/native/sytui-napi.node";
const ATTESTATION_RELATIVE_PATH = "dist/native/sytui-napi.node.provenance.json";
const PACKED_ATTESTATION_RELATIVE_PATH = provenanceSchema.paths.compatibilityAttestation;
const NATIVE_PACKAGE_NAME = provenanceSchema.packageName;
const NATIVE_CRATE_NAME = provenanceSchema.crate;
const NATIVE_API_VERSION = provenanceSchema.nativeApiVersion;
const LOCKED_DEPENDENCY_ROOT = "sytui-napi";
const NATIVE_BUILD_PROVENANCE_SCHEMA_VERSION = provenanceSchema.buildProvenanceSchemaVersion;
const BUILD_RECORD_PATHS = provenanceSchema.paths.buildRecords;
const AGGREGATE_CELL_RECORD_FIELDS = [
  "cell",
  "target",
  "artifact",
  "attestation",
  "sha256",
  "bytes",
  "available",
];
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const SOURCE_REVISION_PATTERN = /^[0-9a-f]{40}$/u;
const CARGO_TARGET_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/u;

const {
  assertAttestationShape,
  assertNativeAggregateRecords,
  assertExactArtifactChecksums,
  assertNativeBuildProvenanceCell,
  assertNativeBuildProvenanceDocument,
  canonicalNoticeBinding,
} = createNativeProvenanceSchema({
  provenanceSchema,
  repositoryRoot: REPOSITORY_ROOT,
  nativePackageName: NATIVE_PACKAGE_NAME,
  nativeCrateName: NATIVE_CRATE_NAME,
  nativeApiVersion: NATIVE_API_VERSION,
  nativeBuildProvenanceSchemaVersion: NATIVE_BUILD_PROVENANCE_SCHEMA_VERSION,
  sourceRevisionPattern: SOURCE_REVISION_PATTERN,
  sha256Pattern: SHA256_PATTERN,
  canonicalJson,
  assertRecord,
  assertExactKeys,
  assertSha256,
  assertDigestRecord,
  digestRecord,
  assertNativeBuildInputRecordsShape,
  configCell,
  cellIdentity,
  nativeArtifactConfig,
});
export { assertNativeBuildProvenanceCell, assertNativeBuildProvenanceDocument };
export { assertNativeAggregateRecords };
export { expressionLicenseIds };
export { licenseFileIds };
const CRATES_IO_SOURCE = "registry+https://github.com/rust-lang/crates.io-index";

const REQUIRED_CRATE_NAMES = Object.freeze(
  "memchr napi unicode-segmentation unicode-width vte".split(" "),
);
const CARGO_NETWORK_ENVIRONMENT = Object.freeze(
  "HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY http_proxy https_proxy all_proxy no_proxy SSL_CERT_FILE SSL_CERT_DIR CURL_CA_BUNDLE CARGO_HTTP_PROXY CARGO_HTTP_CAINFO CARGO_HTTP_TIMEOUT CARGO_HTTP_LOW_SPEED_LIMIT CARGO_HTTP_MULTIPLEXING CARGO_HTTP_CHECK_REVOKE CARGO_NET_RETRY CARGO_NET_GIT_FETCH_WITH_CLI CARGO_REGISTRIES_CRATES_IO_PROTOCOL".split(
    " ",
  ),
);

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, stableValue(entry)]),
  );
}

function canonicalJson(value) {
  return JSON.stringify(stableValue(value));
}

function readJson(path, label) {
  if (!existsSync(path))
    throw new Error(`native provenance missing ${label}: ${relative(REPOSITORY_ROOT, path)}`);
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`native provenance invalid ${label}: ${relative(REPOSITORY_ROOT, path)}`, {
      cause: error,
    });
  }
}

function assertRecord(value, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`native provenance ${label} is malformed`);
  }
  return value;
}

function assertExactKeys(value, keys, label) {
  const record = assertRecord(value, label);
  const actual = Object.keys(record).toSorted((left, right) => left.localeCompare(right));
  const expected = [...keys].toSorted((left, right) => left.localeCompare(right));
  if (canonicalJson(actual) !== canonicalJson(expected)) {
    throw new Error(`native provenance ${label} has unexpected fields`);
  }
  return record;
}

function cargoMetadata(callback, cargo = "cargo", inherited = process.env) {
  const cargoHome = mkdtempSync(join(tmpdir(), "sytui-native-metadata-cargo-home-"));
  const environment = Object.fromEntries(
    ["PATH", "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", ...CARGO_NETWORK_ENVIRONMENT].flatMap(
      (name) => {
        const value = inherited[name];
        return value === undefined ? [] : [[name, value]];
      },
    ),
  );
  environment.CARGO_HOME = cargoHome;
  environment.CARGO_NET_OFFLINE = "false";
  try {
    execFileSync(cargo, ["fetch", "--locked"], {
      cwd: REPOSITORY_ROOT,
      env: environment,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const output = execFileSync(cargo, ["metadata", "--locked", "--format-version", "1"], {
      cwd: REPOSITORY_ROOT,
      env: environment,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const metadata = JSON.parse(output);
    return callback(metadata, cargoTreeFeatures(metadata, cargo, environment));
  } finally {
    rmSync(cargoHome, { recursive: true, force: true });
  }
}

function nativeProducerTargets(config = nativeArtifactConfig()) {
  if (!Array.isArray(config?.cells))
    throw new Error("native provenance artifact config targets are missing");
  const targets = config.cells.map((cell, index) => {
    const target = cell?.target;
    if (
      cell === null ||
      typeof cell !== "object" ||
      Array.isArray(cell) ||
      typeof target !== "string" ||
      target.length === 0 ||
      target !== target.trim() ||
      !CARGO_TARGET_PATTERN.test(target) ||
      target === "all" ||
      target === "best-effort"
    ) {
      throw new Error(`native provenance artifact cell ${index} has an invalid target`);
    }
    return target;
  });
  if (targets.length === 0)
    throw new Error("native provenance artifact config targets are missing");
  if (new Set(targets).size !== targets.length) {
    throw new Error("native provenance artifact cells have duplicate targets");
  }
  return targets;
}

function cargoTreePackageFeatures(output, label) {
  const features = new Map();
  for (const rawLine of output.split("\n")) {
    const line = rawLine.trim();
    const match = /^([^\s|]+) v([^\s|]+)(?: \([^)]*\))?\|([^|]*)$/u.exec(line);
    if (match === null) continue;
    const key = `${match[1]}@${match[2]}`;
    const value = match[3].replace(/\s+\(\*\)$/u, "");
    const activated = value === "" ? [] : activatedFeatures(value.split(","), key);
    const previous = features.get(key) ?? [];
    features.set(key, activatedFeatures([...new Set([...previous, ...activated])], key));
  }
  if (!output.split("\n").some((line) => line.trim().startsWith(`${LOCKED_DEPENDENCY_ROOT} v`))) {
    throw new Error(
      `native provenance producer tree is missing ${LOCKED_DEPENDENCY_ROOT}: ${label}`,
    );
  }
  return features;
}

function cargoTreeFeatures(metadata, cargo, environment) {
  const registryPackages = new Set(
    metadata.packages
      .filter((entry) => entry.source !== null)
      .map((entry) => `${entry.name}@${entry.version}`),
  );
  const targets = nativeProducerTargets();
  const features = new Map();
  for (const target of targets) {
    let output;
    try {
      output = execFileSync(
        cargo,
        [
          "tree",
          "--locked",
          "--package",
          LOCKED_DEPENDENCY_ROOT,
          "--target",
          target,
          "--edges",
          "normal,build,features",
          "--prefix",
          "none",
          "--format",
          "{p}|{f}",
        ],
        {
          cwd: REPOSITORY_ROOT,
          env: environment,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
    } catch (error) {
      throw new Error(`native provenance producer tree failed for ${target}`, { cause: error });
    }
    for (const [key, activated] of cargoTreePackageFeatures(output, target)) {
      if (!registryPackages.has(key)) continue;
      const previous = features.get(key) ?? [];
      features.set(key, activatedFeatures([...new Set([...previous, ...activated])], key));
    }
  }
  return features;
}

function lockedChecksums() {
  const checksums = new Map();
  for (const block of readFileSync(CARGO_LOCK, "utf8").split("[[package]]\n").slice(1)) {
    const name = /^name = "([^"]+)"$/mu.exec(block)?.[1];
    const version = /^version = "([^"]+)"$/mu.exec(block)?.[1];
    const checksum = /^checksum = "([a-f0-9]{64})"$/mu.exec(block)?.[1];
    if (name !== undefined && version !== undefined && checksum !== undefined) {
      checksums.set(`${name}@${version}`, checksum);
    }
  }
  return checksums;
}

function packageDependencyEdges(metadata, producerFeatures) {
  const packages = new Map(metadata.packages.map((entry) => [entry.id, entry]));
  const nodes = new Map(metadata.resolve.nodes.map((entry) => [entry.id, entry]));
  const root = metadata.packages.find((entry) => entry.name === LOCKED_DEPENDENCY_ROOT);
  if (root === undefined)
    throw new Error(`native provenance cannot find ${LOCKED_DEPENDENCY_ROOT}`);
  const visited = new Set();
  const selected = new Map();
  const dependencies = new Map();
  const features = new Map();

  function visit(packageId) {
    if (visited.has(packageId)) return;
    const packageEntry = packages.get(packageId);
    const node = nodes.get(packageId);
    if (packageEntry === undefined || node === undefined) {
      throw new Error(`native provenance metadata has an unresolved package ${packageId}`);
    }
    visited.add(packageId);
    const registry = packageEntry.source !== null;
    const sourceKey = `${packageEntry.name}@${packageEntry.version}`;
    if (registry) {
      const activated =
        producerFeatures === undefined
          ? activatedFeatures(node.features, sourceKey)
          : (producerFeatures.get(sourceKey) ?? []);
      selected.set(sourceKey, packageEntry);
      features.set(sourceKey, activated);
    }
    const names = [];
    for (const dependency of node.deps) {
      if (!dependency.dep_kinds.some(({ kind }) => kind !== "dev")) continue;
      const target = packages.get(dependency.pkg);
      if (target === undefined)
        throw new Error(
          `native provenance metadata has an unresolved dependency ${dependency.pkg}`,
        );
      if (target.source !== null) names.push(`${target.name}@${target.version}`);
      visit(dependency.pkg);
    }
    if (registry)
      dependencies.set(
        sourceKey,
        names.toSorted((left, right) => left.localeCompare(right)),
      );
  }

  visit(root.id);
  return { packages: selected, dependencies, features };
}

function fileRecords(directory, predicate) {
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && predicate(entry.name))
    .map((entry) => {
      const bytes = readFileSync(join(directory, entry.name));
      return Object.freeze({
        path: entry.name,
        sha256: sha256(bytes),
        text: bytes.toString("utf8"),
      });
    })
    .toSorted((left, right) => left.path.localeCompare(right.path));
}

function crateFiles(directory) {
  const allLicenseFiles = fileRecords(directory, (name) =>
    /^(?:licen[cs]e(?:[-_.].*)?|unlicense)$/iu.test(name),
  );
  const namedLicenseFiles = allLicenseFiles.filter((file) => file.path.toLowerCase() !== "license");
  const licenseFiles = namedLicenseFiles.length > 0 ? namedLicenseFiles : allLicenseFiles;
  const copyrightFiles = fileRecords(directory, (name) =>
    /^(?:copyright|copying|notice)(?:[-_.].*)?$/iu.test(name),
  );
  return { licenseFiles, copyrightFiles };
}

function licenseFileIds(file, expression) {
  const lower = file.path.toLowerCase();
  if (lower.includes("0bsd")) return ["0BSD"];
  if (lower.includes("llvm-exception")) return ["Apache-2.0 WITH LLVM-exception"];
  if (lower.includes("apache")) return ["Apache-2.0"];
  if (lower.includes("mit-0")) return ["MIT-0"];
  if (lower.includes("mit")) return ["MIT"];
  if (lower.includes("unicode")) return ["Unicode-3.0"];
  if (lower.includes("unlicense")) return ["Unlicense"];
  if (lower.includes("zlib")) return ["Zlib"];
  if (lower.includes("bsd-3") || lower.includes("bsd")) return ["BSD-3-Clause"];
  if (lower === "license" && expression === "MIT") {
    if (!file.text.startsWith("MIT License")) {
      throw new Error("native provenance generic MIT license marker is missing");
    }
    return ["MIT"];
  }
  const ids = expressionLicenseIds(expression);
  if (ids.length !== 1) {
    throw new Error(
      `native provenance cannot identify ambiguous license file ${file.path} for ${expression}`,
    );
  }
  return ids;
}

function readLicenseSources() {
  const value = assertRecord(
    readJson(LICENSE_SOURCE_PATH, "license source manifest"),
    "license source manifest",
  );
  if (value.schemaVersion !== "0.1")
    throw new Error("native provenance license source manifest version is unsupported");
  return assertRecord(value.sources, "license source manifest sources");
}

function overrideLicenseFiles(entry, files) {
  if (files.licenseFiles.length > 0) return files.licenseFiles;
  const sourceKey = `${entry.name}@${entry.version}`;
  const sources = readLicenseSources();
  const override = sources[sourceKey];
  if (override === undefined) {
    throw new Error(
      `native provenance has no exact license file for ${sourceKey}; refusing SPDX-only substitution`,
    );
  }
  const source = assertRecord(override, `${sourceKey} license source`);
  const sourceRecord = assertRecord(source.source, `${sourceKey} license source identity`);
  if (
    typeof sourceRecord.url !== "string" ||
    typeof sourceRecord.revision !== "string" ||
    !SOURCE_REVISION_PATTERN.test(sourceRecord.revision) ||
    typeof sourceRecord.path !== "string"
  ) {
    throw new Error(`native provenance license source is not pinned for ${sourceKey}`);
  }
  if (!Array.isArray(source.files) || source.files.length === 0) {
    throw new Error(`native provenance has no exact override license text for ${sourceKey}`);
  }
  return source.files.map((file) => {
    const record = assertRecord(file, `${sourceKey} license file`);
    if (typeof record.path !== "string" || typeof record.text !== "string") {
      throw new Error(`native provenance license override is malformed for ${sourceKey}`);
    }
    const ids = licenseFileIds(record, entry.license);
    if (record.path !== sourceRecord.path) {
      throw new Error(`native provenance license source path is stale for ${sourceKey}`);
    }
    const bytes = Buffer.from(record.text);
    return Object.freeze({
      path: record.path,
      sha256: sha256(bytes),
      text: record.text,
      licenseIds: ids,
      source: Object.freeze({
        type: "pinned-upstream",
        url: sourceRecord.url,
        revision: sourceRecord.revision,
        path: sourceRecord.path,
      }),
    });
  });
}

function packageLicenseFiles(entry, files) {
  const declared = expressionLicenseIds(entry.license);
  const records = overrideLicenseFiles(entry, files).map((file) => {
    if (file.licenseIds !== undefined) return file;
    return Object.freeze({ ...file, licenseIds: licenseFileIds(file, entry.license) });
  });
  const represented = new Set(records.flatMap(({ licenseIds }) => licenseIds));
  for (const id of declared) {
    if (!represented.has(id)) {
      throw new Error(
        `native provenance has no exact ${id} license text for ${entry.name}@${entry.version}`,
      );
    }
  }
  for (const id of represented) {
    if (!declared.includes(id)) {
      throw new Error(
        `native provenance has unrepresented ${id} license text for ${entry.name}@${entry.version}`,
      );
    }
  }
  return records;
}

function packageRecord(entry, dependencies, features, checksums) {
  const checksum = checksums.get(`${entry.name}@${entry.version}`);
  if (entry.source !== CRATES_IO_SOURCE || checksum === undefined) {
    throw new Error(`native provenance package ${entry.name} is not a locked registry package`);
  }
  const directory = dirname(entry.manifest_path);
  const files = crateFiles(directory);
  return {
    name: entry.name,
    version: entry.version,
    source: entry.source,
    checksum,
    license: entry.license,
    authors: entry.authors ?? [],
    repository: entry.repository ?? null,
    dependencies: dependencies.get(`${entry.name}@${entry.version}`) ?? [],
    features: features.get(`${entry.name}@${entry.version}`) ?? [],
    licenseFiles: packageLicenseFiles(entry, files),
    copyrightFiles: files.copyrightFiles,
  };
}

function generateNativeDependencyInventoryFromMetadata(metadata, producerFeatures) {
  const closure = packageDependencyEdges(metadata, producerFeatures);
  const checksums = lockedChecksums();
  const records = [...closure.packages.values()]
    .map((entry) => packageRecord(entry, closure.dependencies, closure.features, checksums))
    .toSorted(
      (left, right) =>
        left.name.localeCompare(right.name) || left.version.localeCompare(right.version),
    );
  const actual = records.map(({ name }) => name);
  for (const required of REQUIRED_CRATE_NAMES) {
    if (!actual.includes(required)) {
      throw new Error(`native provenance dependency closure is missing ${required}`);
    }
  }
  const withoutDigest = {
    schemaVersion: "0.3",
    packageName: NATIVE_PACKAGE_NAME,
    crate: NATIVE_CRATE_NAME,
    lockfile: "Cargo.lock",
    lockfileSha256: sha256(readFileSync(CARGO_LOCK)),
    licenseSourceManifest: digestRecord(LICENSE_SOURCE_PATH),
    packages: records,
  };
  return {
    ...withoutDigest,
    inventorySha256: sha256(Buffer.from(canonicalJson(withoutDigest))),
  };
}

export function generateNativeDependencyInventory(metadata, options = {}) {
  if (metadata !== undefined)
    return generateNativeDependencyInventoryFromMetadata(metadata, options.producerFeatures);
  return cargoMetadata(
    (resolvedMetadata, producerFeatures) =>
      generateNativeDependencyInventoryFromMetadata(resolvedMetadata, producerFeatures),
    options.cargo,
    options.environment,
  );
}

function assertSha256(value, label) {
  if (typeof value !== "string" || !SHA256_PATTERN.test(value))
    throw new Error(`native provenance ${label} is not a SHA-256 digest`);
}

function assertFileRecord(record, label, expectedPath) {
  assertRecord(record, label);
  if (typeof record.path !== "string" || typeof record.text !== "string") {
    throw new Error(`native provenance file record is malformed for ${label}`);
  }
  if (expectedPath !== undefined && record.path !== expectedPath) {
    throw new Error(`native provenance file path is stale for ${label}`);
  }
  assertSha256(record.sha256, `${label} digest`);
  if (sha256(Buffer.from(record.text)) !== record.sha256) {
    throw new Error(`native provenance file text digest is stale for ${label}`);
  }
}

function assertDigestRecord(record, label) {
  assertExactKeys(record, provenanceSchema.fields.digestRecord, label);
  if (typeof record.path !== "string" || record.path.length === 0) {
    throw new Error(`native provenance ${label} path is invalid`);
  }
  assertSha256(record.sha256, `${label} digest`);
  if (!Number.isSafeInteger(record.bytes) || record.bytes < 1) {
    throw new Error(`native provenance ${label} size is invalid`);
  }
  return record;
}

function assertNativeBuildInputRecordsShape(records) {
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error("native provenance native build input records are incomplete");
  }
  const paths = new Set();
  for (const record of records) {
    assertDigestRecord(record, "native build input record");
    const segments = record.path.split("/");
    if (
      record.path.startsWith("/") ||
      record.path.includes("\\") ||
      segments.some((segment) => segment === "" || segment === "." || segment === "..") ||
      (!provenanceSchema.paths.nativeBuildInputFileRoots.includes(record.path) &&
        !provenanceSchema.paths.nativeBuildInputDirectoryRoots.some((root) =>
          record.path.startsWith(`${root}/`),
        ))
    ) {
      throw new Error(`native provenance native build input path is not canonical: ${record.path}`);
    }
    if (paths.has(record.path)) {
      throw new Error(`native provenance native build input path is duplicated: ${record.path}`);
    }
    paths.add(record.path);
  }
  for (const required of provenanceSchema.paths.requiredNativeBuildInputs) {
    if (!paths.has(required)) {
      throw new Error(`native provenance native build input is missing: ${required}`);
    }
  }
}

function assertInventoryShape(inventory) {
  if (
    inventory?.schemaVersion !== "0.3" ||
    inventory.packageName !== NATIVE_PACKAGE_NAME ||
    inventory.crate !== NATIVE_CRATE_NAME
  ) {
    throw new Error("native provenance dependency inventory identity is invalid");
  }
  assertSha256(inventory.lockfileSha256, "lockfile digest");
  assertSha256(inventory.inventorySha256, "inventory digest");
  assertDigestRecord(inventory.licenseSourceManifest, "license source manifest");
  if (
    inventory.licenseSourceManifest.path !== "packages/sytui-host-node/native-license-sources.json"
  ) {
    throw new Error("native provenance license source manifest path is invalid");
  }
  if (
    !Array.isArray(inventory.packages) ||
    inventory.packages.length < REQUIRED_CRATE_NAMES.length
  ) {
    throw new Error("native provenance dependency inventory is incomplete");
  }
  for (const entry of inventory.packages) {
    assertActivatedFeatures(entry.features, entry.name);
    if (
      typeof entry?.name !== "string" ||
      typeof entry.version !== "string" ||
      entry.source !== CRATES_IO_SOURCE ||
      typeof entry.checksum !== "string" ||
      typeof entry.license !== "string" ||
      !Array.isArray(entry.authors) ||
      entry.authors.some((author) => typeof author !== "string") ||
      !Array.isArray(entry.licenseFiles) ||
      entry.licenseFiles.length === 0 ||
      !Array.isArray(entry.copyrightFiles)
    ) {
      throw new Error("native provenance dependency inventory has malformed package metadata");
    }
    assertSha256(entry.checksum, `${entry.name} registry checksum`);
    const declared = expressionLicenseIds(entry.license);
    const represented = new Set();
    for (const file of entry.licenseFiles) {
      assertFileRecord(file, `${entry.name}/${file?.path ?? "license"}`);
      if (!Array.isArray(file.licenseIds) || file.licenseIds.length === 0) {
        throw new Error(`native provenance license identity is missing for ${entry.name}`);
      }
      for (const id of file.licenseIds) {
        if (!SPDX_IDS.includes(id))
          throw new Error(`native provenance license identity is invalid for ${entry.name}`);
        represented.add(id);
      }
    }
    for (const id of declared) {
      if (!represented.has(id)) {
        throw new Error(`native provenance license text is missing for ${entry.name}: ${id}`);
      }
    }
    for (const id of represented) {
      if (!declared.includes(id)) {
        throw new Error(
          `native provenance license identity is unrepresented for ${entry.name}: ${id}`,
        );
      }
    }
    for (const file of entry.copyrightFiles) {
      assertFileRecord(file, `${entry.name}/${file?.path ?? "copyright"}`);
    }
  }
}

export function assertNativeDependencyInventory(options = {}) {
  const { inventoryPath = INVENTORY_PATH, metadata, verifyLockedMetadata = true } = options;
  const inventory = readJson(inventoryPath, "dependency inventory");
  assertInventoryShape(inventory);
  const payload = { ...inventory };
  delete payload.inventorySha256;
  if (sha256(Buffer.from(canonicalJson(payload))) !== inventory.inventorySha256)
    throw new Error("native provenance dependency inventory digest is stale");
  if (sha256(readFileSync(CARGO_LOCK)) !== inventory.lockfileSha256)
    throw new Error("native provenance dependency inventory does not match Cargo.lock");
  if (sha256(readFileSync(LICENSE_SOURCE_PATH)) !== inventory.licenseSourceManifest.sha256)
    throw new Error("native provenance license source manifest is stale");
  if (verifyLockedMetadata) {
    const expected = generateNativeDependencyInventory(metadata, options);
    if (canonicalJson(expected) !== canonicalJson(inventory))
      throw new Error(
        "native provenance dependency inventory does not match locked Cargo metadata",
      );
  }
  if (
    existsSync(ROOT_NOTICE_PATH) &&
    readFileSync(ROOT_NOTICE_PATH, "utf8") !== renderNativeNotice(inventory)
  ) {
    throw new Error("native provenance third-party notice is stale");
  }
  return inventory;
}

export function renderNativeNotice(inventory) {
  const lines = [
    "SyTUI native artifacts include the exact locked Rust dependency license and attribution files listed below.",
    "SyTUI source attribution is provided separately in LICENSE; no upstream project identity is implied.",
    "",
    "# Locked native dependency inventory",
    "",
    `- Cargo.lock SHA-256: ${inventory.lockfileSha256}`,
    `- Inventory SHA-256: ${inventory.inventorySha256}`,
    "",
  ];
  for (const entry of inventory.packages) {
    lines.push(
      `## ${entry.name} ${entry.version}`,
      "",
      `- License expression: ${entry.license}`,
      `- Source: ${entry.source}`,
      `- Registry checksum: ${entry.checksum}`,
    );
    if (entry.authors.length > 0) lines.push(`- Authors: ${entry.authors.join(", ")}`);
    if (entry.repository !== null) lines.push(`- Repository: ${entry.repository}`);
    if (entry.dependencies.length > 0)
      lines.push(`- Dependencies: ${entry.dependencies.join(", ")}`);
    if (entry.features.length > 0) lines.push(`- Activated features: ${entry.features.join(", ")}`);
    lines.push("", "### License files", "");
    for (const file of entry.licenseFiles) {
      lines.push(`#### ${file.path}`, "", file.text.trimEnd(), "");
    }
    if (entry.copyrightFiles.length > 0) {
      lines.push("### Copyright and attribution files", "");
      for (const file of entry.copyrightFiles)
        lines.push(`#### ${file.path}`, "", file.text.trimEnd(), "");
    }
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

function gitRevision(root = REPOSITORY_ROOT) {
  const configured = root === REPOSITORY_ROOT ? process.env.SYTUI_SOURCE_REVISION : undefined;
  const revision = provenanceFormat.runTrustedGit(["rev-parse", "HEAD"], root).trim();
  if (!SOURCE_REVISION_PATTERN.test(revision))
    throw new Error("native provenance Git revision is invalid");
  if (configured !== undefined && !SOURCE_REVISION_PATTERN.test(configured))
    throw new Error("SYTUI_SOURCE_REVISION must be a 40-character Git revision");
  if (configured !== undefined && configured !== revision)
    throw new Error("SYTUI_SOURCE_REVISION does not match repository HEAD");
  return revision;
}

function sourceTreeSha256(root = REPOSITORY_ROOT) {
  const fixedInputs = [
    NATIVE_ARTIFACT_CONFIG_PATH,
    CARGO_LOCK,
    BUILD_SCRIPT_PATH,
    PROVENANCE_SCRIPT_PATH,
    NATIVE_SLICE_MANIFEST_PATH,
    SPEC_MANIFEST_PATH,
    INVENTORY_PATH,
    LICENSE_SOURCE_PATH,
    join(HOST_ROOT, "THIRD-PARTY-NOTICES"),
    join(REPOSITORY_ROOT, "LICENSE"),
    ROOT_NOTICE_PATH,
  ].map((path) => digestRecord(resolve(root, relative(REPOSITORY_ROOT, path)), root));
  const recordsByPath = new Map(
    [...fixedInputs, ...nativeBuildInputRecords(root)].map((record) => [record.path, record]),
  );
  const inputs = [...recordsByPath.values()].toSorted((left, right) =>
    left.path.localeCompare(right.path),
  );
  return sha256(Buffer.from(canonicalJson({ revision: gitRevision(root), inputs })));
}

function targetDescriptor() {
  const target =
    process.env.CARGO_BUILD_TARGET ||
    {
      darwin: process.arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin",
      linux: process.arch === "arm64" ? "aarch64-unknown-linux-gnu" : "x86_64-unknown-linux-gnu",
      win32: process.arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc",
    }[process.platform];
  if (target === undefined)
    throw new Error(
      `native provenance has no target descriptor for ${process.platform}/${process.arch}`,
    );
  const libc = target.endsWith("-musl") ? "musl" : target.includes("linux") ? "gnu" : null;
  return Object.freeze({ triple: target, platform: process.platform, arch: process.arch, libc });
}

export function expectedSpecIdentity(root = REPOSITORY_ROOT) {
  const nativeManifest = readJson(
    join(root, "spec/sytui/native-slice-manifest.json"),
    "native slice manifest",
  );
  const specManifest = readJson(join(root, "spec/sytui/manifest.json"), "spec manifest");
  provenanceFormat.assertCanonicalManifestDigest(nativeManifest, "native slice manifest", sha256);
  provenanceFormat.assertCanonicalManifestDigest(specManifest, "spec manifest", sha256);
  const spec = Object.freeze({
    contractId: nativeManifest.contractId,
    contractRevision: nativeManifest.revision,
    specRevision: nativeManifest.specRevision,
    nativeManifestDigest: nativeManifest.manifestDigest,
    specManifestDigest: specManifest.manifestDigest,
  });
  assertSha256(spec.nativeManifestDigest, "native spec manifest digest");
  assertSha256(spec.specManifestDigest, "spec manifest digest");
  return spec;
}

function nativeArtifactConfig(root = REPOSITORY_ROOT) {
  const config = assertRecord(
    readJson(
      join(root, "packages/sytui-host-node/native-artifacts.json"),
      "native artifact config",
    ),
    "native artifact config",
  );
  if (!Array.isArray(config.cells))
    throw new Error("native provenance artifact config cells are missing");
  if (
    canonicalJson(config.noticeFiles) !==
    canonicalJson(provenanceSchema.paths.provenanceNoticeFiles)
  )
    throw new Error("native provenance artifact config notice paths are not canonical");
  return config;
}

function configCell(cellId, root = REPOSITORY_ROOT) {
  const config = nativeArtifactConfig(root);
  const cell = config.cells.find((candidate) => candidate?.id === cellId);
  if (cell === undefined) throw new Error(`native provenance has no config cell ${cellId}`);
  return assertRecord(cell, `native artifact cell ${cellId}`);
}

function cellTargetDescriptor(cell) {
  return Object.freeze({
    triple: cell.target,
    platform: cell.os,
    arch: cell.arch,
    libc: cell.libc ?? null,
  });
}

function cellIdentity(cell) {
  return Object.freeze(
    Object.fromEntries(Object.entries(cell).filter(([key]) => key !== "absoluteArtifact")),
  );
}

function relativePackagePath(path, packageRoot = HOST_ROOT) {
  const value = relative(packageRoot, path).replaceAll("\\", "/");
  if (value === "" || value === ".." || value.startsWith("../")) {
    throw new Error(`native provenance path is outside the host package: ${path}`);
  }
  return value;
}

function digestRecord(path, root = REPOSITORY_ROOT) {
  if (!existsSync(path) || !statSync(path).isFile())
    throw new Error(`native provenance input is missing: ${relative(REPOSITORY_ROOT, path)}`);
  const bytes = readFileSync(path);
  return Object.freeze({
    path:
      root === REPOSITORY_ROOT
        ? relative(REPOSITORY_ROOT, path).replaceAll("\\", "/")
        : relative(root, path).replaceAll("\\", "/"),
    sha256: sha256(bytes),
    bytes: bytes.byteLength,
  });
}

function regularFilesUnder(path) {
  if (!existsSync(path)) return [];
  const entry = statSync(path);
  if (entry.isFile()) return [path];
  if (!entry.isDirectory()) {
    throw new Error(`native provenance build input is not a regular file or directory: ${path}`);
  }
  return readdirSync(path, { withFileTypes: true })
    .toSorted((left, right) => left.name.localeCompare(right.name))
    .flatMap((child) => {
      const childPath = join(path, child.name);
      if (child.isDirectory()) return regularFilesUnder(childPath);
      if (child.isFile()) return [childPath];
      throw new Error(`native provenance build input is not a regular file: ${childPath}`);
    });
}

function nativeBuildInputPaths(root = REPOSITORY_ROOT) {
  const paths = new Set();
  for (const relativePath of NATIVE_BUILD_INPUT_ROOTS) {
    const path = resolve(root, relativePath);
    for (const file of regularFilesUnder(path)) paths.add(file);
  }
  return [...paths].toSorted((left, right) =>
    relative(root, left)
      .replaceAll("\\", "/")
      .localeCompare(relative(root, right).replaceAll("\\", "/")),
  );
}

function nativeBuildInputRecords(root = REPOSITORY_ROOT) {
  return nativeBuildInputPaths(root).map((path) => digestRecord(path, root));
}

function assertPinnedBuildToolchain(build, root) {
  assertPinnedReleaseToolchainIdentity(root, build.target, build.toolchain);
}

export function assertNativeBuildInputsClean({ root = REPOSITORY_ROOT } = {}) {
  let output;
  try {
    output = provenanceFormat.runTrustedGit(
      ["status", "--porcelain=v1", "--untracked-files=all", "--", ...NATIVE_PROVENANCE_INPUT_PATHS],
      root,
    );
  } catch (error) {
    throw new Error("native provenance could not inspect native build input status", {
      cause: error,
    });
  }
  const dirty = output.trim();
  if (dirty.length > 0) {
    throw new Error(`native provenance native build inputs are dirty or untracked:\n${dirty}`);
  }
}

function assertNativeBuildInputRecords(records, root = REPOSITORY_ROOT) {
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error("native provenance native build input records are incomplete");
  }
  const expected = nativeBuildInputRecords(root);
  if (canonicalJson(records) !== canonicalJson(expected)) {
    throw new Error("native provenance native build input records are stale");
  }
  for (const record of records) verifyDigestRecord(record, "attested native build input", root);
}

function verifyDigestRecord(record, label, root = REPOSITORY_ROOT) {
  assertExactKeys(record, provenanceSchema.fields.digestRecord, label);
  if (typeof record.path !== "string" || record.path.length === 0) {
    throw new Error(`native provenance ${label} path is invalid`);
  }
  assertSha256(record.sha256, `${label} digest`);
  if (!Number.isSafeInteger(record.bytes) || record.bytes < 1) {
    throw new Error(`native provenance ${label} size is invalid`);
  }
  const path = resolve(root, record.path);
  if (relative(root, path).startsWith("../")) {
    throw new Error(`native provenance ${label} path escapes the repository`);
  }
  if (!existsSync(path) || sha256(readFileSync(path)) !== record.sha256) {
    throw new Error(`native provenance ${label} bytes are stale`);
  }
  if (statSync(path).size !== record.bytes) {
    throw new Error(`native provenance ${label} size is stale`);
  }
}

function readMetadata(path, label) {
  return assertRecord(readJson(path, label), label);
}

function matchesAttestedCell(record, attestation) {
  return (
    record?.target === attestation.cell.target &&
    record.attestation === attestation.cell.attestation &&
    record.artifact === attestation.artifact &&
    record.sha256 === attestation.sha256 &&
    record.bytes === attestation.size &&
    record.available === true
  );
}

function assertManifestBinding(attestation, manifestPath, checksumsPath) {
  for (const [path, digest, label] of [
    [manifestPath, attestation.manifestSha256, "manifest"],
    [checksumsPath, attestation.checksumsSha256, "checksums"],
  ]) {
    if (sha256(readFileSync(path)) !== digest)
      throw new Error(`native provenance ${label} binding is stale`);
  }
  const manifest = readMetadata(manifestPath, "native artifact manifest");
  const checksums = readMetadata(checksumsPath, "native artifact checksums");
  if (!Array.isArray(manifest.artifacts) || !Array.isArray(checksums.cells))
    throw new Error("native provenance manifest/checksums records are incomplete");
  assertExactArtifactChecksums(manifest, checksums);
  for (const [records, label] of [
    [manifest.artifacts, "manifest"],
    [checksums.cells, "checksums"],
  ]) {
    const matches = records.filter((record) => record?.cell === attestation.cell.id);
    if (matches.length !== 1) {
      throw new Error(`native provenance ${label} cell record does not match attestation`);
    }
    const record = assertExactKeys(
      matches[0],
      AGGREGATE_CELL_RECORD_FIELDS,
      `native provenance ${label} cell record`,
    );
    if (!matchesAttestedCell(record, attestation))
      throw new Error(`native provenance ${label} cell record does not match attestation`);
  }
}

export function createNativeArtifactAttestation({
  artifactPath,
  metadataPath = `${artifactPath}.provenance.json`,
  provenancePath = join(dirname(artifactPath), basename(BUILD_RECORD_PATHS.provenance)),
  manifestPath = join(dirname(artifactPath), basename(BUILD_RECORD_PATHS.manifest)),
  checksumsPath = join(dirname(artifactPath), basename(BUILD_RECORD_PATHS.checksums)),
  inventory = assertNativeDependencyInventory(),
  target = targetDescriptor(),
  cell = configCellForTarget(target),
  noticePath = ROOT_NOTICE_PATH,
  buildInputRoot = REPOSITORY_ROOT,
  buildInputs,
}) {
  assertNativeBuildInputsClean({ root: buildInputRoot });
  const buildHostRoot = join(buildInputRoot, "packages/sytui-host-node");
  const artifactBytes = readFileSync(artifactPath);
  const artifact = relativePackagePath(artifactPath, buildHostRoot);
  const manifest = digestRecord(manifestPath, buildHostRoot);
  const checksums = digestRecord(checksumsPath, buildHostRoot);
  const provenance = digestRecord(provenancePath, buildHostRoot);
  const source = Object.freeze({
    config: digestRecord(
      join(buildInputRoot, "packages/sytui-host-node/native-artifacts.json"),
      buildInputRoot,
    ),
    cargoLock: digestRecord(join(buildInputRoot, "Cargo.lock"), buildInputRoot),
    buildScript: digestRecord(
      join(buildInputRoot, "packages/sytui-host-node/scripts/build-native.mjs"),
      buildInputRoot,
    ),
    provenanceScript: digestRecord(
      join(buildInputRoot, "packages/sytui/scripts/native-provenance.mjs"),
      buildInputRoot,
    ),
    nativeSliceManifest: digestRecord(
      join(buildInputRoot, "spec/sytui/native-slice-manifest.json"),
      buildInputRoot,
    ),
    specManifest: digestRecord(join(buildInputRoot, "spec/sytui/manifest.json"), buildInputRoot),
    dependencyInventory: digestRecord(
      join(buildInputRoot, "packages/sytui-host-node/native-dependency-inventory.json"),
      buildInputRoot,
    ),
    licenseSourceManifest: digestRecord(
      join(buildInputRoot, "packages/sytui-host-node/native-license-sources.json"),
      buildInputRoot,
    ),
    notice: digestRecord(noticePath, buildInputRoot),
  });
  const payload = {
    schemaVersion: provenanceSchema.schemaVersion,
    packageName: NATIVE_PACKAGE_NAME,
    crate: NATIVE_CRATE_NAME,
    artifact,
    size: artifactBytes.byteLength,
    sha256: sha256(artifactBytes),
    cell: cellIdentity(cell),
    target,
    nodeApi: { abi: `node-api-${String(NATIVE_API_VERSION)}`, version: NATIVE_API_VERSION },
    sourceRevision: gitRevision(buildInputRoot),
    sourceTreeSha256: sourceTreeSha256(buildInputRoot),
    nativeBuildInputs: nativeBuildInputRecords(buildInputRoot),
    source,
    spec: expectedSpecIdentity(buildInputRoot),
    dependencyInventorySha256: inventory.inventorySha256,
    noticeSha256: sha256(readFileSync(noticePath)),
    noticeFiles: [digestRecord(noticePath, buildInputRoot)],
    manifestSha256: sha256(readFileSync(manifestPath)),
    checksumsSha256: sha256(readFileSync(checksumsPath)),
    nativeBuildProvenanceSha256: sha256(readFileSync(provenancePath)),
    build: buildInputs,
    buildRecords: Object.freeze({ manifest, checksums, provenance }),
  };
  assertAttestationShape(payload, buildInputRoot);
  assertPinnedBuildToolchain(payload.build, buildInputRoot);
  writeFileSync(metadataPath, provenanceFormat.prettyJson(payload));
  return Object.freeze(payload);
}

export function assertNativeArtifactAttestationEnvelope({
  artifactPath,
  metadataPath,
  inventory = assertNativeDependencyInventory({ verifyLockedMetadata: false }),
  expectedTarget,
  expectedCell,
  noticePath = ROOT_NOTICE_PATH,
  buildInputRoot = REPOSITORY_ROOT,
  expectedSourceRevision = gitRevision(buildInputRoot),
  expectedSourceTreeSha256 = sourceTreeSha256(buildInputRoot),
} = {}) {
  assertNativeBuildInputsClean({ root: buildInputRoot });
  const attestation = readMetadata(metadataPath, "artifact attestation");
  assertAttestationShape(attestation, buildInputRoot);
  assertPinnedBuildToolchain(attestation.build, buildInputRoot);
  const artifactBytes = readFileSync(artifactPath);
  if (
    attestation.artifact !== expectedCell.artifact ||
    artifactBytes.byteLength !== attestation.size ||
    sha256(artifactBytes) !== attestation.sha256
  ) {
    throw new Error("native provenance artifact envelope does not match its artifact");
  }
  if (attestation.sourceRevision !== expectedSourceRevision) {
    throw new Error("native provenance artifact envelope source revision is stale");
  }
  if (attestation.sourceTreeSha256 !== expectedSourceTreeSha256) {
    throw new Error("native provenance artifact envelope source tree is stale");
  }
  if (canonicalJson(attestation.target) !== canonicalJson(expectedTarget)) {
    throw new Error("native provenance artifact envelope target is stale");
  }
  if (canonicalJson(attestation.cell) !== canonicalJson(cellIdentity(expectedCell))) {
    throw new Error("native provenance artifact envelope cell is stale");
  }
  if (attestation.dependencyInventorySha256 !== inventory.inventorySha256) {
    throw new Error("native provenance artifact envelope inventory binding is stale");
  }
  if (attestation.noticeSha256 !== sha256(readFileSync(noticePath))) {
    throw new Error("native provenance artifact envelope notice binding is stale");
  }
  if (!Array.isArray(attestation.noticeFiles) || attestation.noticeFiles.length === 0) {
    throw new Error("native provenance artifact envelope notices are incomplete");
  }
  for (const record of attestation.noticeFiles)
    verifyDigestRecord(record, "attested notice", buildInputRoot);
  for (const record of Object.values(attestation.source))
    verifyDigestRecord(record, "attested source", buildInputRoot);
  assertNativeBuildInputRecords(attestation.nativeBuildInputs, buildInputRoot);
  if (canonicalJson(attestation.spec) !== canonicalJson(expectedSpecIdentity(buildInputRoot))) {
    throw new Error("native provenance artifact envelope spec binding is stale");
  }
  return attestation;
}

function configCellForTarget(target, root = REPOSITORY_ROOT) {
  const cell = nativeArtifactConfig(root).cells.find(
    (candidate) =>
      candidate?.target === target.triple &&
      candidate?.os === target.platform &&
      candidate?.arch === target.arch &&
      (candidate?.libc ?? null) === target.libc,
  );
  if (cell === undefined) {
    throw new Error(`native provenance has no artifact cell for ${target.triple}`);
  }
  return cell;
}

export function assertNativeArtifactAttestation({
  artifactPath = join(HOST_ROOT, ARTIFACT_RELATIVE_PATH),
  artifactRelativePath,
  metadataPath = join(HOST_ROOT, ATTESTATION_RELATIVE_PATH),
  provenancePath = join(dirname(artifactPath), "provenance.json"),
  manifestPath = join(dirname(artifactPath), "manifest.json"),
  checksumsPath = join(dirname(artifactPath), "checksums.json"),
  inventory = assertNativeDependencyInventory(),
  expectedTarget = targetDescriptor(),
  expectedCell = configCellForTarget(expectedTarget),
  noticePath = ROOT_NOTICE_PATH,
  buildInputRoot = REPOSITORY_ROOT,
  noticeRoot,
  expectedSourceRevision = gitRevision(buildInputRoot),
  expectedSourceTreeSha256 = sourceTreeSha256(buildInputRoot),
} = {}) {
  assertNativeBuildInputsClean({ root: buildInputRoot });
  const buildHostRoot = join(buildInputRoot, "packages/sytui-host-node");
  if (!existsSync(artifactPath))
    throw new Error(
      `native provenance artifact is missing: ${relative(REPOSITORY_ROOT, artifactPath)}`,
    );
  const attestation = readMetadata(metadataPath, "artifact attestation");
  assertAttestationShape(attestation, buildInputRoot);
  assertPinnedBuildToolchain(attestation.build, buildInputRoot);
  const artifactBytes = readFileSync(artifactPath);
  const selectedArtifactPath = artifactRelativePath ?? relativePackagePath(artifactPath);
  if (
    selectedArtifactPath !== attestation.artifact ||
    artifactBytes.byteLength !== attestation.size ||
    sha256(artifactBytes) !== attestation.sha256
  ) {
    throw new Error("native provenance artifact bytes do not match attestation");
  }
  if (attestation.sourceRevision !== expectedSourceRevision)
    throw new Error("native provenance artifact source revision is stale");
  if (attestation.sourceTreeSha256 !== expectedSourceTreeSha256)
    throw new Error("native provenance artifact source tree is stale");
  if (canonicalJson(attestation.target) !== canonicalJson(expectedTarget))
    throw new Error("native provenance artifact target is stale");
  if (canonicalJson(attestation.cell) !== canonicalJson(cellIdentity(expectedCell)))
    throw new Error("native provenance artifact cell is stale");
  if (attestation.dependencyInventorySha256 !== inventory.inventorySha256)
    throw new Error("native provenance artifact inventory binding is stale");
  if (attestation.noticeSha256 !== sha256(readFileSync(noticePath)))
    throw new Error("native provenance artifact notice binding is stale");
  if (!Array.isArray(attestation.noticeFiles) || attestation.noticeFiles.length === 0)
    throw new Error("native provenance artifact notices are incomplete");
  for (const record of attestation.noticeFiles)
    verifyDigestRecord(record, "attested notice", buildInputRoot);
  for (const record of Object.values(attestation.source))
    verifyDigestRecord(record, "attested source", buildInputRoot);
  if (canonicalJson(attestation.spec) !== canonicalJson(expectedSpecIdentity(buildInputRoot)))
    throw new Error("native provenance artifact spec binding is stale");
  verifyDigestRecord(attestation.buildRecords.manifest, "attested manifest", buildHostRoot);
  verifyDigestRecord(attestation.buildRecords.checksums, "attested checksums", buildHostRoot);
  verifyDigestRecord(
    attestation.buildRecords.provenance,
    "attested build provenance",
    buildHostRoot,
  );
  if (attestation.nativeBuildProvenanceSha256 !== sha256(readFileSync(provenancePath)))
    throw new Error("native provenance build metadata binding is stale");
  assertManifestBinding(attestation, manifestPath, checksumsPath);
  const provenance = readMetadata(provenancePath, "native build provenance");
  const noticeBinding = canonicalNoticeBinding(noticeRoot ?? buildInputRoot, buildInputRoot);
  const verifiedProvenance = assertNativeBuildProvenanceDocument(provenance, { noticeBinding });
  const aggregate = verifiedProvenance.aggregate === true;
  const aggregateCellRecords = aggregate
    ? verifiedProvenance.cells.filter((record) => record?.cell === attestation.cell.id)
    : [];
  const provenanceCell = aggregate
    ? aggregateCellRecords.length === 1
      ? aggregateCellRecords[0]
      : undefined
    : provenance;
  if (provenanceCell === undefined)
    throw new Error("native provenance build metadata does not describe the attested cell");
  assertNativeBuildProvenanceCell({
    provenance: provenanceCell,
    attestation,
    expectedCell,
    requireInput: aggregate,
    noticeBinding,
  });
  return attestation;
}

export function writeNativeDependencyInventory(inventory = generateNativeDependencyInventory()) {
  writeFileSync(INVENTORY_PATH, provenanceFormat.prettyJson(inventory));
  provenanceFormat.formatGeneratedJson(INVENTORY_PATH);
  writeFileSync(ROOT_NOTICE_PATH, renderNativeNotice(inventory));
  return inventory;
}

function verifyCell(cellId, inventory = assertNativeDependencyInventory()) {
  const cell = configCell(cellId);
  const artifactPath = join(HOST_ROOT, cell.artifact);
  const metadataPath = join(HOST_ROOT, cell.attestation);
  return assertNativeArtifactAttestation({
    artifactPath,
    metadataPath,
    inventory,
    expectedCell: cell,
    expectedTarget: cellTargetDescriptor(cell),
    expectedSourceTreeSha256: sourceTreeSha256(),
  });
}

function verifyAggregateCells() {
  const config = assertRecord(
    readJson(NATIVE_ARTIFACT_CONFIG_PATH, "native artifact config"),
    "native artifact config",
  );
  const manifest = readJson(
    join(HOST_ROOT, BUILD_RECORD_PATHS.manifest),
    "native artifact manifest",
  );
  const checksums = readJson(
    join(HOST_ROOT, BUILD_RECORD_PATHS.checksums),
    "native artifact checksums",
  );
  const provenance = readJson(
    join(HOST_ROOT, BUILD_RECORD_PATHS.provenance),
    "native build provenance",
  );
  const inventory = assertNativeDependencyInventory();
  const cells = assertNativeAggregateRecords({ config, manifest, checksums, provenance });
  for (const cell of cells) verifyCell(cell.id, inventory);
  return cells.length;
}

function main() {
  if (process.argv.includes("--write")) {
    writeNativeDependencyInventory();
    return;
  }
  const cellIndex = process.argv.indexOf("--verify-cell");
  if (cellIndex >= 0) {
    const cellId = process.argv[cellIndex + 1];
    if (cellId === undefined || cellId.trim() === "") {
      throw new Error("native provenance --verify-cell requires a declared cell id");
    }
    const attestation = verifyCell(cellId);
    process.stdout.write(`native provenance: ${attestation.cell.id} verified\n`);
    return;
  }
  if (process.argv.includes("--verify-aggregate") || process.argv.includes("--verify-all")) {
    const count = verifyAggregateCells();
    process.stdout.write(`native provenance: ${String(count)} cells verified\n`);
    return;
  }
  assertNativeDependencyInventory();
  process.stdout.write(
    `native provenance: ${relative(REPOSITORY_ROOT, INVENTORY_PATH)} verified\n`,
  );
}

const invokedPath = process.argv[1] === undefined ? undefined : resolve(process.argv[1]);
if (invokedPath === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`sytui-provenance: ${message}\n`);
    process.exitCode = 1;
  }
}

export {
  ARTIFACT_RELATIVE_PATH,
  ATTESTATION_RELATIVE_PATH,
  NATIVE_WORKSPACE_DIRECTORIES,
  BUILD_SCRIPT_PATH,
  CARGO_LOCK,
  INVENTORY_PATH,
  LICENSE_SOURCE_PATH,
  NATIVE_ARTIFACT_CONFIG_PATH,
  PROVENANCE_SCRIPT_PATH,
  PACKED_ATTESTATION_RELATIVE_PATH,
  ROOT_NOTICE_PATH,
  nativeBuildInputRecords,
  nativeBuildInputPaths,
  cellTargetDescriptor,
  configCellForTarget,
  nativeProducerTargets,
  sourceTreeSha256,
  targetDescriptor,
};
