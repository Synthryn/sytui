import { execFileSync } from "node:child_process";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { inflateSync } from "node:zlib";
import provenanceSchema from "../native-provenance-schema.json" with { type: "json" };
import {
  activatedFeatures,
  assertActivatedFeatures,
  expressionLicenseIds,
  SPDX_IDS,
} from "./native-provenance-schema.mjs";
import {
  createOwnedDirectory,
  removeOwnedDirectory,
} from "../../../scripts/release/owned-temporary-directory.mjs";
import { canonicalJson } from "../../../scripts/lib/canonical-json.mjs";

const REPOSITORY_ROOT = resolve(import.meta.dirname, "../../..");
const HOST_ROOT = join(REPOSITORY_ROOT, "packages/sytui");
const CARGO_LOCK = join(REPOSITORY_ROOT, "Cargo.lock");
const INVENTORY_PATH = join(HOST_ROOT, "native-dependency-inventory.json");
const LICENSE_SOURCE_PATH = join(HOST_ROOT, "native-license-sources.json");
const ROOT_NOTICE_PATH = join(REPOSITORY_ROOT, "THIRD-PARTY-NOTICES");
const UNICODE_LINE_BREAK_SOURCE_PATH = join(
  REPOSITORY_ROOT,
  "spec/sytui/unicode/LineBreak-17.0.0.txt",
);
const UNICODE_LICENSE_PATH = join(REPOSITORY_ROOT, "spec/sytui/unicode/UNICODE-LICENSE.txt");
const BUNDLED_FONT_DIRECTORY = join(REPOSITORY_ROOT, "crates/sytui-engine-text/assets/fonts");
const ICON_LICENSE_PATH = join(REPOSITORY_ROOT, "crates/sytui-engine-paint/LICENSE-LUCIDE");
const NATIVE_PACKAGE_NAME = provenanceSchema.packageName;
const NATIVE_CRATE_NAME = provenanceSchema.crate;
const LOCKED_DEPENDENCY_ROOT = "sytui-napi";
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const SOURCE_REVISION_PATTERN = /^[0-9a-f]{40}$/u;
const CARGO_TARGET_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/u;
const CRATES_IO_SOURCE = "registry+https://github.com/rust-lang/crates.io-index";
const REQUIRED_CRATE_NAMES = Object.freeze([
  "memchr",
  "napi",
  "unicode-segmentation",
  "unicode-width",
]);
const CARGO_NETWORK_ENVIRONMENT = Object.freeze([
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "CURL_CA_BUNDLE",
  "CARGO_HTTP_PROXY",
  "CARGO_HTTP_CAINFO",
  "CARGO_HTTP_TIMEOUT",
  "CARGO_HTTP_LOW_SPEED_LIMIT",
  "CARGO_HTTP_MULTIPLEXING",
  "CARGO_HTTP_CHECK_REVOKE",
  "CARGO_NET_RETRY",
  "CARGO_NET_GIT_FETCH_WITH_CLI",
  "CARGO_REGISTRIES_CRATES_IO_PROTOCOL",
]);

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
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

function digestRecord(path, root = REPOSITORY_ROOT) {
  if (!existsSync(path) || !statSync(path).isFile())
    throw new Error(`native provenance input is missing: ${relative(REPOSITORY_ROOT, path)}`);
  const bytes = readFileSync(path);
  return Object.freeze({
    path: relative(root, path).replaceAll("\\", "/"),
    sha256: sha256(bytes),
    bytes: bytes.byteLength,
  });
}

function nativeArtifactConfig(root = REPOSITORY_ROOT) {
  const config = assertRecord(
    readJson(join(root, "packages/sytui/native-artifacts.json"), "native artifact config"),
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

function cargoMetadata(callback, cargo = "cargo", inherited = process.env) {
  const cargoHome = createOwnedDirectory("sytui-native-metadata-cargo-home-");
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
    removeOwnedDirectory(cargoHome);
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
      // Cargo resolves the whole workspace as one graph, so another member's optional dependencies
      // can appear on a local crate although `sytui-napi` never ships them.
      const declaration = packageEntry.dependencies.find(
        (candidate) => candidate.name === dependency.name && candidate.optional === true,
      );
      if (
        packageEntry.source === null &&
        packageEntry.name !== LOCKED_DEPENDENCY_ROOT &&
        declaration
      )
        continue;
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
  // LICENSE-THIRD-PARTY lists bundled third-party notices, not the crate's own license.
  const allLicenseFiles = fileRecords(
    directory,
    (name) => /^(?:licen[cs]e(?:[-_.].*)?|unlicense)$/iu.test(name) && !/third-party/iu.test(name),
  );
  const namedLicenseFiles = allLicenseFiles.filter((file) => file.path.toLowerCase() !== "license");
  const licenseFiles = namedLicenseFiles.length > 0 ? namedLicenseFiles : allLicenseFiles;
  const copyrightFiles = fileRecords(
    directory,
    (name) =>
      /^(?:copyright|copying|notice)(?:[-_.].*)?$/iu.test(name) ||
      /^licen[cs]e-third-party$/iu.test(name),
  );
  return { licenseFiles, copyrightFiles };
}

/**
 * The grammars `two-face` compiles into the module keep their own licences, which the crate ships
 * as data instead of licence files: bincode 1, a list of (u32 licence kind, text, path).
 */
export function syntaxAcknowledgements(directory) {
  const data = inflateSync(readFileSync(join(directory, "generated/acknowledgements_full.bin")));
  let at = 0;
  const size = () => {
    const value = Number(data.readBigUInt64LE(at));
    at += 8;
    return value;
  };
  const text = () => {
    const length = size();
    at += length;
    return data.toString("utf8", at - length, at);
  };
  const list = () =>
    Array.from({ length: size() }, () => {
      at += 4;
      const license = text();
      return { path: text(), license: license.replaceAll("\r\n", "\n").trimEnd() };
    });
  const syntaxes = list();
  list(); // Themes are not compiled in.
  if (at !== data.length || syntaxes.length === 0)
    throw new Error("native provenance two-face acknowledgements have an unexpected layout");
  return syntaxes;
}

/** Attribution `two-face` owes beyond its own licence files: its grammars and `bat`'s notice. */
function embeddedSyntaxFiles(directory) {
  const readme = readFileSync(join(directory, "README.md"), "utf8");
  const at = readme.indexOf("### `bat`'s NOTICE");
  if (at < 0) throw new Error("native provenance two-face README lost the bat notice");
  const grammars = syntaxAcknowledgements(directory)
    .map(({ path, license }) => `##### ${path}\n\n${license}`)
    .join("\n\n");
  return [
    ["README.md (bat notice)", readme.slice(at).trimEnd()],
    ["generated/acknowledgements_full.bin (bundled syntax definitions)", grammars],
  ].map(([path, text]) => Object.freeze({ path, sha256: sha256(Buffer.from(text)), text }));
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
  if (lower.includes("bsd-2")) return ["BSD-2-Clause"];
  if (lower.includes("bsd-3") || lower.includes("bsd")) return ["BSD-3-Clause"];
  if (lower === "license" && expression === "MIT") {
    if (
      !file.text.startsWith("MIT License") &&
      !file.text
        .replace(/\s+/gu, " ")
        .includes("Permission is hereby granted, free of charge, to any person obtaining a copy")
    ) {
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

/** Cargo still accepts the deprecated `A/B` form, which SPDX defines as `A OR B`. */
function modernLicenseExpression(expression) {
  return typeof expression === "string" ? expression.replace(/\s*\/\s*/gu, " OR ") : expression;
}

function packageRecord(manifestEntry, dependencies, features, checksums) {
  const entry = { ...manifestEntry, license: modernLicenseExpression(manifestEntry.license) };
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
    copyrightFiles:
      entry.name === "two-face"
        ? [...files.copyrightFiles, ...embeddedSyntaxFiles(directory)]
        : files.copyrightFiles,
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
    generateNativeDependencyInventoryFromMetadata,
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

function assertInventoryPackage(entry) {
  assertActivatedFeatures(entry.features, entry.name);
  if (
    typeof entry.name !== "string" ||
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
  if (inventory.licenseSourceManifest.path !== "packages/sytui/native-license-sources.json") {
    throw new Error("native provenance license source manifest path is invalid");
  }
  if (
    !Array.isArray(inventory.packages) ||
    inventory.packages.length < REQUIRED_CRATE_NAMES.length
  ) {
    throw new Error("native provenance dependency inventory is incomplete");
  }
  for (const entry of inventory.packages) assertInventoryPackage(entry);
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
  const lineBreakSha256 = sha256(readFileSync(UNICODE_LINE_BREAK_SOURCE_PATH));
  const unicodeLicense = readFileSync(UNICODE_LICENSE_PATH, "utf8").trimEnd();
  lines.push(
    "## Unicode 17.0.0 line-break data",
    "",
    "Copyright © 2025 Unicode®, Inc.",
    "Source: https://www.unicode.org/Public/17.0.0/ucd/LineBreak.txt",
    `Source SHA-256: ${lineBreakSha256}`,
    "",
    unicodeLicense,
    "",
  );
  lines.push("# Bundled fonts", "");
  const fontLicenses = readdirSync(BUNDLED_FONT_DIRECTORY)
    .filter((name) => name.startsWith("LICENSE-") && name.endsWith(".txt"))
    .toSorted();
  for (const name of fontLicenses) {
    lines.push(
      `## ${name.slice("LICENSE-".length, -".txt".length)} (SIL Open Font License 1.1)`,
      "",
      readFileSync(join(BUNDLED_FONT_DIRECTORY, name), "utf8").trimEnd(),
      "",
    );
  }
  lines.push(
    "# Bundled icons",
    "",
    "## Lucide (ISC License)",
    "",
    readFileSync(ICON_LICENSE_PATH, "utf8").trimEnd(),
    "",
  );
  return `${lines.join("\n").replaceAll("\r\n", "\n").trimEnd()}\n`;
}

export {
  assertDigestRecord,
  assertExactKeys,
  assertRecord,
  assertSha256,
  digestRecord,
  expressionLicenseIds,
  licenseFileIds,
  nativeProducerTargets,
  readJson,
  sha256,
};
