#!/usr/bin/env node

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  assertSupportedReleaseHost,
  createReleaseEnvironment,
  isAuthenticatedReleaseRustExecution,
} from "./release-environment.mjs";
import { assertPlan } from "./plan-validator.mjs";
import { assertRustLegalAssets } from "./release-rust-legal.mjs";

export { assertPlan, assertSupportedReleaseHost, createReleaseEnvironment };
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const NATIVE_PACKAGE_NAME = "@sytui/host-node";
const LEGAL_FILES = Object.freeze(["LICENSE", "THIRD-PARTY-NOTICES"]);
const FORBIDDEN_RELEASE_SWITCHES = Object.freeze([
  "--legacy",
  "--migration",
  "SYTUI_LEGACY",
  "SYTUI_MIGRATION",
]);
const NATIVE_REPRODUCIBILITY = Object.freeze({
  SOURCE_DATE_EPOCH: "0",
  SYTUI_NATIVE_VERIFY_REPRODUCIBLE: "1",
});
const SOURCE_REVISION_PATTERN = /^[0-9a-f]{40}$/u;
const GENERATED_OUTPUT_PATHS = Object.freeze([
  "node_modules/",
  "target/",
  "dist/",
  "coverage/",
  ".cache/",
  "debug/",
  "packages/*/node_modules/",
  "packages/*/dist/",
  "packages/*/coverage/",
  "packages/sytui-host-node/.native-cells/",
  "examples/*/node_modules/",
  "examples/*/dist/",
  "examples/*/coverage/",
  "benchmarks/*/results/",
]);
const PRIVATE_LOCAL_PATHS = Object.freeze(["AGENTS.md", "PLAN.md"]);
const RELEASE_GIT_CONFIG_KEY_PATTERN =
  /^(?:credential(?:\..*)?\.helper|http(?:\..*)?\.extraheader)$/iu;
const CANONICAL_NATIVE_CELLS = Object.freeze([
  Object.freeze({
    id: "darwin-arm64",
    os: "darwin",
    arch: "arm64",
    libc: null,
    platformAbi: "darwin",
    abi: "node-api-4",
    target: "aarch64-apple-darwin",
    artifact: "dist/native/sytui-napi.node",
    attestation: "dist/native/sytui-napi.node.provenance.json",
  }),
  Object.freeze({
    id: "darwin-x64",
    os: "darwin",
    arch: "x64",
    libc: null,
    platformAbi: "darwin",
    abi: "node-api-4",
    target: "x86_64-apple-darwin",
    artifact: "dist/native/sytui-napi-darwin-x64.node",
    attestation: "dist/native/sytui-napi-darwin-x64.node.provenance.json",
  }),
  Object.freeze({
    id: "linux-arm64-gnu",
    os: "linux",
    arch: "arm64",
    libc: "gnu",
    libcFamily: "glibc",
    platformAbi: "gnu",
    abi: "node-api-4",
    target: "aarch64-unknown-linux-gnu",
    artifact: "dist/native/sytui-napi-linux-arm64-gnu.node",
    attestation: "dist/native/sytui-napi-linux-arm64-gnu.node.provenance.json",
  }),
  Object.freeze({
    id: "linux-x64-gnu",
    os: "linux",
    arch: "x64",
    libc: "gnu",
    libcFamily: "glibc",
    platformAbi: "gnu",
    abi: "node-api-4",
    target: "x86_64-unknown-linux-gnu",
    artifact: "dist/native/sytui-napi-linux-x64-gnu.node",
    attestation: "dist/native/sytui-napi-linux-x64-gnu.node.provenance.json",
  }),
  Object.freeze({
    id: "linux-arm64-musl",
    os: "linux",
    arch: "arm64",
    libc: "musl",
    platformAbi: "musl",
    abi: "node-api-4",
    target: "aarch64-unknown-linux-musl",
    artifact: "dist/native/sytui-napi-linux-arm64-musl.node",
    attestation: "dist/native/sytui-napi-linux-arm64-musl.node.provenance.json",
  }),
  Object.freeze({
    id: "linux-x64-musl",
    os: "linux",
    arch: "x64",
    libc: "musl",
    platformAbi: "musl",
    abi: "node-api-4",
    target: "x86_64-unknown-linux-musl",
    artifact: "dist/native/sytui-napi-linux-x64-musl.node",
    attestation: "dist/native/sytui-napi-linux-x64-musl.node.provenance.json",
  }),
  Object.freeze({
    id: "win32-arm64",
    os: "win32",
    arch: "arm64",
    libc: null,
    platformAbi: "msvc",
    abi: "node-api-4",
    target: "aarch64-pc-windows-msvc",
    artifact: "dist/native/sytui-napi-win32-arm64.node",
    attestation: "dist/native/sytui-napi-win32-arm64.node.provenance.json",
  }),
  Object.freeze({
    id: "win32-x64",
    os: "win32",
    arch: "x64",
    libc: null,
    platformAbi: "msvc",
    abi: "node-api-4",
    target: "x86_64-pc-windows-msvc",
    artifact: "dist/native/sytui-napi-win32-x64.node",
    attestation: "dist/native/sytui-napi-win32-x64.node.provenance.json",
  }),
]);
const NPM_COMMAND = process.platform === "win32" ? "npm.cmd" : "npm";
const TRUSTED_GIT_DIRECTORIES = Object.freeze([
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/opt/homebrew/bin",
  "/opt/local/bin",
]);

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readJson(path, label, root = ROOT) {
  if (!existsSync(path)) throw new Error(`release ${label} is missing: ${relative(root, path)}`);
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`release ${label} is not valid JSON: ${relative(root, path)}`, {
      cause: error,
    });
  }
}

function assertExact(value, expected, label) {
  if (JSON.stringify(value) !== JSON.stringify(expected)) {
    throw new Error(`release ${label} is not ${JSON.stringify(expected)}`);
  }
}

function compareStrings(left, right) {
  return left.localeCompare(right);
}

function workspacePatternDirectories(root, pattern) {
  if (typeof pattern !== "string" || pattern.length === 0 || pattern.startsWith("/")) {
    throw new Error(`release workspace pattern is invalid: ${String(pattern)}`);
  }
  const segments = pattern.split(/[\\/]/u).filter(Boolean);
  const wildcard = segments.indexOf("*");
  if (wildcard >= 0 && wildcard !== segments.length - 1) {
    throw new Error(`release workspace pattern must end in *: ${pattern}`);
  }
  const parent = join(root, ...segments.slice(0, wildcard >= 0 ? -1 : undefined));
  if (!existsSync(parent)) return [];
  if (wildcard < 0) {
    return [join(root, ...segments)];
  }
  return readdirSync(parent, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .toSorted((left, right) => left.name.localeCompare(right.name))
    .map((entry) => join(parent, entry.name));
}

function workspacePackageDirectories(root) {
  const workspaceManifest = readJson(join(root, "package.json"), "root package manifest", root);
  const workspaces = Array.isArray(workspaceManifest.workspaces)
    ? workspaceManifest.workspaces
    : isRecord(workspaceManifest.workspaces) && Array.isArray(workspaceManifest.workspaces.packages)
      ? workspaceManifest.workspaces.packages
      : undefined;
  if (workspaces === undefined || workspaces.length === 0) {
    throw new Error("release root workspaces are missing");
  }
  const directories = new Map();
  for (const pattern of workspaces) {
    for (const directory of workspacePatternDirectories(root, pattern)) {
      const key = resolve(directory);
      if (directories.has(key)) continue;
      if (!existsSync(join(directory, "package.json"))) {
        throw new Error(
          `release workspace directory is missing a package manifest: ${relative(root, directory)}`,
        );
      }
      directories.set(key, directory);
    }
  }

  for (const workspaceRoot of ["packages", "examples"]) {
    const parent = join(root, workspaceRoot);
    if (!existsSync(parent)) continue;
    for (const entry of readdirSync(parent, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const directory = join(parent, entry.name);
      const manifestPath = join(directory, "package.json");
      if (!existsSync(manifestPath)) {
        throw new Error(
          `release workspace package directory is missing a manifest: ${relative(root, directory)}`,
        );
      }
      if (!directories.has(resolve(directory))) {
        throw new Error(
          `release workspace package directory is not listed by root workspaces: ${relative(root, directory)}`,
        );
      }
    }
  }
  return [...directories.values()].toSorted((left, right) =>
    relative(root, left).localeCompare(relative(root, right)),
  );
}

function workspacePackageManifests(root) {
  const byName = new Map();
  return workspacePackageDirectories(root).map((directory) => {
    const manifest = readJson(join(directory, "package.json"), "package manifest", root);
    if (typeof manifest.name !== "string" || manifest.name.length === 0) {
      throw new Error(`release package manifest has no name: ${relative(root, directory)}`);
    }
    const previous = byName.get(manifest.name);
    if (previous !== undefined) {
      throw new Error(
        `release workspace package name is duplicated: ${manifest.name} (${relative(root, previous)} and ${relative(root, directory)})`,
      );
    }
    byName.set(manifest.name, directory);
    return { directory, manifest };
  });
}

function packageManifests(root) {
  const packageRoot = resolve(join(root, "packages"));
  const entries = workspacePackageManifests(root).filter(({ directory }) =>
    resolve(directory).startsWith(`${packageRoot}${sep}`),
  );
  if (entries.length === 0) throw new Error("release package root has no packages");
  return entries;
}

function assertLegalAssets(root, entries) {
  const canonical = new Map(
    LEGAL_FILES.map((name) => {
      const path = join(root, name);
      if (!existsSync(path)) throw new Error(`release canonical ${name} is missing`);
      return [name, readFileSync(path)];
    }),
  );
  const sourceNotice = readFileSync(join(root, "packages/sytui/THIRD-PARTY-NOTICES"), "utf8");
  for (const { directory, manifest } of entries) {
    if (!Array.isArray(manifest.files)) {
      throw new Error(`release ${manifest.name} must declare a files allowlist`);
    }
    for (const name of LEGAL_FILES) {
      if (!manifest.files.includes(name)) {
        throw new Error(`release ${manifest.name} files allowlist omits ${name}`);
      }
      const path = join(directory, name);
      if (!existsSync(path)) throw new Error(`release ${manifest.name} is missing ${name}`);
      if (name === "THIRD-PARTY-NOTICES" && manifest.name !== NATIVE_PACKAGE_NAME) {
        if (readFileSync(path, "utf8") !== sourceNotice) {
          throw new Error(`release ${manifest.name} ${name} differs from the source notice`);
        }
        continue;
      }
      if (!readFileSync(path).equals(canonical.get(name))) {
        throw new Error(`release ${manifest.name} ${name} differs from canonical attribution`);
      }
    }
  }
}

function assertPackageClosure(metadata, entries) {
  const expectedNames = metadata.packageSet.packageNames;
  const byName = new Map();
  for (const { manifest } of entries) {
    if (byName.has(manifest.name))
      throw new Error(`release package name is duplicated: ${manifest.name}`);
    byName.set(manifest.name, manifest);
  }
  const localNames = new Set(expectedNames);
  const visiting = new Set();
  const visited = new Set();
  function visit(name) {
    if (visited.has(name)) return;
    if (visiting.has(name)) throw new Error(`release package dependency cycle at ${name}`);
    const manifest = byName.get(name);
    if (manifest === undefined) throw new Error(`release package closure is missing ${name}`);
    visiting.add(name);
    for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
      for (const dependency of Object.keys(manifest[field] ?? {})) {
        if (localNames.has(dependency)) visit(dependency);
      }
    }
    visiting.delete(name);
    visited.add(name);
  }
  for (const name of expectedNames) visit(name);
}

function assertNoMigrationSwitches(root, entries) {
  const manifests = [
    {
      path: join(root, "package.json"),
      manifest: readJson(join(root, "package.json"), "root package manifest", root),
    },
    ...entries.map((entry) => ({
      path: join(entry.directory, "package.json"),
      manifest: entry.manifest,
    })),
  ];
  for (const { path, manifest } of manifests) {
    const scripts = isRecord(manifest.scripts) ? Object.values(manifest.scripts) : [];
    for (const script of scripts) {
      if (typeof script !== "string") continue;
      const forbidden = FORBIDDEN_RELEASE_SWITCHES.find((switchName) =>
        script.includes(switchName),
      );
      if (forbidden !== undefined) {
        throw new Error(
          `release migration-only switch ${forbidden} remains in ${relative(root, path)}`,
        );
      }
    }
  }
}

function nativeConfig(root) {
  return readJson(
    join(root, "packages/sytui-host-node/native-artifacts.json"),
    "native artifact config",
    root,
  );
}

function assertNativeConfig(config) {
  if (
    config.schemaVersion !== "0.1" ||
    config.packageName !== NATIVE_PACKAGE_NAME ||
    config.crate !== "sytui-napi" ||
    config.artifactExtension !== ".node" ||
    config.runtimeAbi !== "node-api-4" ||
    config.artifactDirectory !== "dist/native" ||
    config.compatibilityArtifact !== "dist/native/sytui-napi.node" ||
    config.install?.downloads !== false ||
    config.install?.fallback !== false
  ) {
    throw new Error("release native artifacts must be packaged-only with no fallback or download");
  }
  if (
    !Array.isArray(config.noticeFiles) ||
    LEGAL_FILES.some((name) => !config.noticeFiles.includes(name))
  ) {
    throw new Error("release native artifact legal assets are incomplete");
  }
  if (!Array.isArray(config.cells) || config.cells.length === 0) {
    throw new Error("release native artifact cells are missing");
  }
  assertExact(config.cells, CANONICAL_NATIVE_CELLS, "native artifact cells");
  const cellIds = new Set();
  const artifactPaths = new Set();
  const attestationPaths = new Set();
  for (const cell of config.cells) {
    if (!isRecord(cell) || typeof cell.id !== "string" || cellIds.has(cell.id)) {
      throw new Error("release native artifact cells are malformed or duplicated");
    }
    cellIds.add(cell.id);
    if (
      typeof cell.artifact === "string" &&
      typeof cell.attestation === "string" &&
      (artifactPaths.has(cell.artifact) || attestationPaths.has(cell.attestation))
    ) {
      throw new Error(`release native artifact cell ${cell.id} paths are duplicated`);
    }
    if (
      typeof cell.artifact !== "string" ||
      !cell.artifact.startsWith("dist/native/") ||
      !cell.artifact.endsWith(".node")
    ) {
      throw new Error(`release native artifact cell ${cell.id} has no native artifact`);
    }
    if (
      typeof cell.attestation !== "string" ||
      !cell.attestation.startsWith("dist/native/") ||
      !cell.attestation.endsWith(".provenance.json")
    ) {
      throw new Error(`release native artifact cell ${cell.id} has no attestation`);
    }
    artifactPaths.add(cell.artifact);
    attestationPaths.add(cell.attestation);
  }
  if (!artifactPaths.has(config.compatibilityArtifact)) {
    throw new Error("release native compatibility artifact is not a declared cell artifact");
  }
  return Object.freeze({ config, cells: CANONICAL_NATIVE_CELLS, cellIds });
}

function assertCellRecords(records, expectedIds, label, idField = "cell") {
  if (!Array.isArray(records)) throw new Error(`release native aggregate ${label} are missing`);
  const ids = records.map((record) => record?.[idField]);
  if (ids.some((id) => typeof id !== "string") || new Set(ids).size !== ids.length) {
    throw new Error(`release native aggregate ${label} are malformed or duplicated`);
  }
  assertExact(
    ids.toSorted(compareStrings),
    [...expectedIds].toSorted(compareStrings),
    `${label} cells`,
  );
  return new Map(records.map((record) => [record[idField], record]));
}

function assertReproducibility(value, label) {
  const reproducibility = isRecord(value) ? value.reproducibility : undefined;
  const rebuild = isRecord(reproducibility) ? reproducibility.rebuild : undefined;
  if (
    !isRecord(reproducibility) ||
    reproducibility.sourceDateEpoch !== NATIVE_REPRODUCIBILITY.SOURCE_DATE_EPOCH ||
    reproducibility.incremental !== false ||
    reproducibility.pathRemapPrefix !== "/sytui" ||
    !isRecord(rebuild) ||
    rebuild.checked !== true ||
    typeof rebuild.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(rebuild.sha256)
  ) {
    throw new Error(`release native aggregate ${label} does not use canonical reproducibility`);
  }
}

function assertBuildReproducibility(value, label) {
  if (
    !isRecord(value) ||
    value.sourceDateEpoch !== NATIVE_REPRODUCIBILITY.SOURCE_DATE_EPOCH ||
    value.incremental !== false
  ) {
    throw new Error(`release native aggregate ${label} does not use canonical reproducibility`);
  }
}

function assertRegularFile(path, label, root) {
  if (!existsSync(path) || !statSync(path).isFile() || statSync(path).size === 0) {
    throw new Error(
      `release native aggregate ${label} is missing or empty: ${relative(root, path)}`,
    );
  }
}

function aggregateFileSnapshot(outputDirectory, root) {
  if (!existsSync(outputDirectory) || !statSync(outputDirectory).isDirectory()) {
    throw new Error(
      `release native aggregate directory is missing: ${relative(root, outputDirectory)}`,
    );
  }
  const files = new Map();
  function visit(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true }).toSorted((left, right) =>
      left.name.localeCompare(right.name),
    )) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        visit(path);
        continue;
      }
      if (!entry.isFile()) {
        throw new Error(
          `release native aggregate contains a non-file entry: ${relative(root, path)}`,
        );
      }
      const bytes = readFileSync(path);
      files.set(relative(outputDirectory, path), {
        bytes: bytes.byteLength,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      });
    }
  }
  visit(outputDirectory);
  return files;
}

function assertAggregateSnapshot(snapshot, outputDirectory, root) {
  const current = aggregateFileSnapshot(outputDirectory, root);
  if (current.size !== snapshot.size) {
    throw new Error("release native aggregate changed while the gate was running");
  }
  for (const [path, expected] of snapshot) {
    const actual = current.get(path);
    if (
      actual === undefined ||
      actual.bytes !== expected.bytes ||
      actual.sha256 !== expected.sha256
    ) {
      throw new Error(`release native aggregate changed while the gate was running: ${path}`);
    }
  }
}

export function assertNativeAggregateCandidate(root = ROOT) {
  const { config, cells, cellIds } = assertNativeConfig(nativeConfig(root));
  const packageRoot = join(root, "packages/sytui-host-node");
  const outputDirectory = join(packageRoot, config.artifactDirectory ?? "dist/native");
  const manifestPath = join(outputDirectory, "manifest.json");
  const checksumsPath = join(outputDirectory, "checksums.json");
  const provenancePath = join(outputDirectory, "provenance.json");
  const manifest = readJson(manifestPath, "native aggregate manifest", root);
  const checksums = readJson(checksumsPath, "native aggregate checksums", root);
  const provenance = readJson(provenancePath, "native aggregate provenance", root);
  if (manifest.aggregate !== true || provenance.aggregate !== true) {
    throw new Error("release native artifact candidate must be an aggregate");
  }
  if (
    manifest.schemaVersion !== config.schemaVersion ||
    manifest.packageName !== config.packageName ||
    manifest.crate !== config.crate ||
    manifest.runtimeAbi !== config.runtimeAbi ||
    manifest.artifactDirectory !== config.artifactDirectory ||
    manifest.compatibilityArtifact !== config.compatibilityArtifact ||
    JSON.stringify(manifest.install) !== JSON.stringify(config.install)
  ) {
    throw new Error("release native aggregate manifest identity is stale");
  }
  const manifestRecords = assertCellRecords(manifest.artifacts, cellIds, "manifest artifacts");
  const manifestCells = assertCellRecords(manifest.cells, cellIds, "manifest declarations", "id");
  assertExact(manifest.cells, cells, "manifest declarations cells");
  const checksumRecords = assertCellRecords(checksums.cells, cellIds, "checksum records");
  const provenanceRecords = assertCellRecords(provenance.cells, cellIds, "provenance records");
  if (
    checksums.schemaVersion !== config.schemaVersion ||
    checksums.algorithm !== "sha256" ||
    provenance.schemaVersion !== config.schemaVersion ||
    provenance.packageName !== config.packageName ||
    provenance.crate !== config.crate ||
    provenance.runtimeAbi !== config.runtimeAbi ||
    provenance.cell !== cells[0]?.id ||
    provenance.target !== cells[0]?.target ||
    provenance.profile !== "release" ||
    JSON.stringify(provenance.install) !== JSON.stringify(config.install)
  ) {
    throw new Error("release native aggregate identity is stale");
  }
  assertReproducibility(provenance, "provenance");
  for (const cell of cells) {
    const manifestRecord = manifestRecords.get(cell.id);
    const manifestCell = manifestCells.get(cell.id);
    const checksumRecord = checksumRecords.get(cell.id);
    const provenanceRecord = provenanceRecords.get(cell.id);
    if (
      manifestRecord?.available !== true ||
      manifestRecord.target !== cell.target ||
      manifestRecord.artifact !== cell.artifact ||
      manifestRecord.attestation !== cell.attestation ||
      manifestCell?.id !== cell.id ||
      checksumRecord?.available !== true ||
      checksumRecord.target !== cell.target ||
      checksumRecord.artifact !== cell.artifact ||
      provenanceRecord?.target !== cell.target ||
      provenanceRecord?.attestation !== cell.attestation ||
      provenanceRecord?.artifact?.path !== cell.artifact
    ) {
      throw new Error(`release native aggregate cell ${cell.id} is incomplete`);
    }
    assertReproducibility(provenanceRecord, `${cell.id} provenance`);
    assertBuildReproducibility(provenanceRecord.build, `${cell.id} build`);
    const artifactPath = join(packageRoot, cell.artifact);
    const attestationPath = join(packageRoot, cell.attestation);
    assertRegularFile(artifactPath, `${cell.id} artifact`, root);
    assertRegularFile(attestationPath, `${cell.id} attestation`, root);
    assertRegularFile(`${artifactPath}.sha256`, `${cell.id} checksum`, root);
    const attestation = readJson(attestationPath, `${cell.id} attestation`, root);
    assertReproducibility(attestation, `${cell.id} attestation`);
    assertBuildReproducibility(attestation.build, `${cell.id} attestation build`);
  }
  assertRegularFile(manifestPath, "aggregate manifest", root);
  assertRegularFile(checksumsPath, "aggregate checksums", root);
  assertRegularFile(provenancePath, "aggregate provenance", root);
  const compatibilityPath = join(packageRoot, config.compatibilityArtifact);
  assertRegularFile(compatibilityPath, "compatibility artifact", root);
  assertRegularFile(`${compatibilityPath}.provenance.json`, "compatibility attestation", root);
  assertRegularFile(
    join(outputDirectory, "provenance-attestation.json"),
    "packed attestation",
    root,
  );

  const expectedFiles = new Set([
    "manifest.json",
    "checksums.json",
    "provenance.json",
    "provenance-attestation.json",
  ]);
  for (const cell of cells) {
    expectedFiles.add(relative(outputDirectory, join(packageRoot, cell.artifact)));
    expectedFiles.add(relative(outputDirectory, join(packageRoot, cell.attestation)));
    expectedFiles.add(relative(outputDirectory, join(packageRoot, `${cell.artifact}.sha256`)));
  }
  for (const entry of readdirSync(outputDirectory, { withFileTypes: true })) {
    if (!entry.isFile()) {
      throw new Error(`release native aggregate has a non-file entry: ${entry.name}`);
    }
    if (!expectedFiles.has(entry.name)) {
      throw new Error(`release native aggregate has an unlisted file: ${entry.name}`);
    }
  }
  return Object.freeze({ cells: cellIds.size, directory: outputDirectory });
}

export function assertReleaseContract(root = ROOT, { rustExecution } = {}) {
  if (!isAuthenticatedReleaseRustExecution(rustExecution)) {
    throw new Error("release contract requires an authenticated pinned Rust execution");
  }
  const rootManifest = readJson(join(root, "package.json"), "root package manifest", root);
  if (rootManifest.private !== true) throw new Error("release workspace root is publishable");
  if (rootManifest.license !== "MIT") throw new Error("release workspace root license is not MIT");
  const metadata = readJson(
    join(root, "packages/sytui/release-metadata.json"),
    "release metadata",
    root,
  );
  if (!isRecord(metadata.packageSet)) throw new Error("release metadata packageSet is malformed");
  const packageSet = metadata.packageSet;
  if (!Array.isArray(packageSet.packageNames) || packageSet.packageNames.length === 0) {
    throw new Error("release metadata package names are missing");
  }
  if (new Set(packageSet.packageNames).size !== packageSet.packageNames.length) {
    throw new Error("release metadata package names are duplicated");
  }
  if (typeof packageSet.version !== "string" || packageSet.version.length === 0) {
    throw new Error("release metadata package version is missing");
  }
  if (typeof packageSet.nodeEngine !== "string" || packageSet.nodeEngine.length === 0) {
    throw new Error("release metadata Node engine is missing");
  }
  if (packageSet.private !== true) throw new Error("release package set must remain private");
  if (packageSet.internalDependencyPins !== "exact") {
    throw new Error("release internal dependency pins must remain exact");
  }
  const currentChannel = metadata.currentChannel;
  const channel = isRecord(metadata.channels) ? metadata.channels[currentChannel] : undefined;
  if (!isRecord(channel)) throw new Error("release current channel is missing");
  if (channel.publication !== "private-only" || channel.releaseAuthorization !== "not-authorized") {
    throw new Error("release channel is not fail-closed for publication");
  }

  const entries = packageManifests(root);
  const packageRoot = resolve(join(root, "packages"));
  const workspaceEntries = workspacePackageManifests(root);
  for (const { directory, manifest } of workspaceEntries) {
    if (manifest.private !== true) {
      const label = resolve(directory).startsWith(`${packageRoot}${sep}`)
        ? `release ${manifest.name}`
        : `release workspace package ${manifest.name}`;
      throw new Error(`${label} is publishable`);
    }
    if (manifest.license !== "MIT") {
      throw new Error(`release workspace package ${manifest.name} license is not MIT`);
    }
  }
  const names = entries.map(({ manifest }) => manifest.name);
  assertExact(
    names.toSorted(compareStrings),
    [...packageSet.packageNames].toSorted(compareStrings),
    "package set",
  );
  for (const { manifest } of entries) {
    if (manifest.version !== packageSet.version) {
      throw new Error(`release ${manifest.name} version is not ${packageSet.version}`);
    }
    if (manifest.private !== packageSet.private)
      throw new Error(`release ${manifest.name} is publishable`);
    if (!isRecord(manifest.engines) || manifest.engines.node !== packageSet.nodeEngine) {
      throw new Error(`release ${manifest.name} Node engine is not ${packageSet.nodeEngine}`);
    }
    const extraEngines = Object.keys(manifest.engines).filter((engine) => engine !== "node");
    if (extraEngines.length > 0 && manifest.name !== NATIVE_PACKAGE_NAME) {
      throw new Error(`release ${manifest.name} declares unsupported engines`);
    }
    for (const field of [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
      "peerDependencies",
    ]) {
      for (const [dependency, version] of Object.entries(manifest[field] ?? {})) {
        if (packageSet.packageNames.includes(dependency) && version !== packageSet.version) {
          throw new Error(`release ${manifest.name} ${dependency} pin is not exact`);
        }
      }
    }
  }
  assertPackageClosure(metadata, entries);
  assertLegalAssets(root, entries);
  assertRustLegalAssets(root, rustExecution);
  assertNoMigrationSwitches(root, entries);
  assertNativeConfig(nativeConfig(root));

  return Object.freeze({
    packageNames: Object.freeze([...packageSet.packageNames]),
    version: packageSet.version,
    channel: currentChannel,
    nativeCells: packageSet.packageNames.includes(NATIVE_PACKAGE_NAME)
      ? nativeConfig(root).cells.length
      : 0,
  });
}

export function parseArguments(argumentsList) {
  const args = [...argumentsList];
  if (args.length === 0) return Object.freeze({ help: false, publishDryRun: false });
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    return Object.freeze({ help: true, publishDryRun: false });
  }
  if (
    args.length === 2 &&
    args.includes("--publish-dry-run") &&
    (args.includes("--help") || args.includes("-h"))
  ) {
    return Object.freeze({ help: true, publishDryRun: true });
  }
  if (args.length === 1 && args[0] === "--publish-dry-run") {
    return Object.freeze({ help: false, publishDryRun: true });
  }
  throw new Error(`unknown release option: ${args.join(" ")}`);
}

export function releaseHelp() {
  return [
    "Usage:",
    "  npm run plan:check         Validate PLAN task dependencies and statuses",
    "  npm run release:check       Validate an existing aggregate release candidate",
    "  npm run publish:dry-run     Run the same gate without publishing",
    "  npm run release:check -- --help",
    "  npm run publish:dry-run -- --help",
    "",
    "The publish dry-run never publishes and forces npm registry requests offline.",
    "Rust gates resolve dependencies online with Cargo.lock and --locked; legal metadata is offline.",
    "The gate is read-only over a complete aggregate, verifies canonical reproducibility,",
    "and allows pack checks to use only their ephemeral loopback registry.",
    "The gate resolves and verifies cargo/rustc from the repository toolchain file.",
    "Release checks support Linux and macOS; Windows fails closed until its MSVC/SDK environment is validated.",
    "The source worktree must be clean; only declared build output directories may differ.",
    "Repository-local Git credential helpers and authorization extraheaders are rejected.",
    "Child processes are not an operating-system network sandbox.",
  ].join("\n");
}

function releaseGitEnvironment() {
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        !name.startsWith("GIT_CONFIG_") &&
        ![
          "GIT_DIR",
          "GIT_WORK_TREE",
          "GIT_INDEX_FILE",
          "GIT_COMMON_DIR",
          "GIT_OBJECT_DIRECTORY",
          "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        ].includes(name),
    ),
  );
  Object.assign(environment, {
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
  });
  return environment;
}

function trustedGitExecutable() {
  const suffix = process.platform === "win32" ? ".exe" : "";
  const candidates = TRUSTED_GIT_DIRECTORIES.map((directory) => join(directory, `git${suffix}`));
  if (process.platform === "win32") {
    const systemRoot = process.env.SystemRoot;
    if (typeof systemRoot === "string" && systemRoot.length > 0) {
      candidates.push(join(systemRoot, "System32", `git${suffix}`));
    }
  }
  for (const candidate of candidates) {
    const absoluteCandidate = resolve(candidate);
    let metadata;
    try {
      metadata = lstatSync(absoluteCandidate);
    } catch (error) {
      if (error?.code === "ENOENT") continue;
      throw new Error(`release trusted Git executable cannot be inspected: ${absoluteCandidate}`, {
        cause: error,
      });
    }
    let executable = absoluteCandidate;
    if (metadata.isSymbolicLink()) {
      try {
        executable = realpathSync(absoluteCandidate);
        metadata = lstatSync(executable);
      } catch (error) {
        throw new Error(
          `release trusted Git executable cannot be inspected: ${absoluteCandidate}`,
          {
            cause: error,
          },
        );
      }
    }
    if (!metadata.isFile()) continue;
    if (process.platform !== "win32" && (metadata.mode & 0o111) === 0) continue;
    return executable;
  }
  throw new Error("release trusted Git executable is missing");
}

function readGit(args, root, label, { allowMissing = false, executable } = {}) {
  const git = executable ?? trustedGitExecutable();
  if (!isAbsolute(git)) {
    throw new Error(`release ${label} requires an absolute Git executable`);
  }
  const result = spawnSync(git, ["--no-replace-objects", ...args], {
    cwd: root,
    encoding: "utf8",
    env: releaseGitEnvironment(),
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  if (result.error !== undefined) {
    throw new Error(`release ${label} cannot be inspected: ${result.error.message}`, {
      cause: result.error,
    });
  }
  if (result.status !== 0 && !(allowMissing && result.status === 1)) {
    const detail = [result.stdout, result.stderr]
      .filter((value) => typeof value === "string" && value.length > 0)
      .join("\n")
      .trim();
    throw new Error(
      `release ${label} cannot be inspected${detail.length > 0 ? `: ${detail}` : ""}`,
    );
  }
  return result.stdout;
}

function generatedOutputPath(path) {
  const normalized = path.replaceAll("\\", "/").replace(/\/+$/u, "");
  if (normalized.length === 0) return false;
  const pathSegments = normalized.split("/");
  return GENERATED_OUTPUT_PATHS.some((pattern) => {
    const directoryPattern = pattern.endsWith("/");
    const patternSegments = pattern.replace(/\/$/u, "").split("/");
    if (!directoryPattern && pathSegments.length !== patternSegments.length) return false;
    if (directoryPattern && pathSegments.length < patternSegments.length) return false;
    return patternSegments.every(
      (segment, index) => segment === "*" || segment === pathSegments[index],
    );
  });
}

function privateLocalPath(path) {
  return PRIVATE_LOCAL_PATHS.includes(path);
}

function releaseTreeEntries(output) {
  const entries = [];
  for (const record of output.split("\0")) {
    if (record.length === 0) continue;
    const separator = record.indexOf("\t");
    if (separator <= 0 || separator === record.length - 1) {
      throw new Error("release source tree is malformed");
    }
    const metadata = record.slice(0, separator).split(" ");
    if (metadata.length !== 3 || metadata.some((value) => value.length === 0)) {
      throw new Error("release source tree is malformed");
    }
    entries.push({
      mode: metadata[0],
      object: metadata[2],
      path: record.slice(separator + 1),
      type: metadata[1],
    });
  }
  return entries;
}

function gitBlobDigest(contents, objectFormat) {
  const algorithm = objectFormat === "sha256" ? "sha256" : "sha1";
  const hash = createHash(algorithm);
  hash.update(`blob ${String(contents.byteLength)}\0`);
  hash.update(contents);
  return hash.digest("hex");
}

function trackedWorktreeMismatches(root, revision, entries, executable) {
  const objectFormat = readGit(
    ["rev-parse", "--show-object-format"],
    root,
    "source object format",
    { executable },
  ).trim();
  if (objectFormat !== "sha1" && objectFormat !== "sha256") {
    throw new Error("release source object format is unsupported");
  }
  const tree =
    entries ??
    releaseTreeEntries(
      readGit(["ls-tree", "--full-tree", "-r", "-z", revision], root, "source tree entries", {
        executable,
      }),
    );
  const repositoryRoot = resolve(root);
  const mismatches = [];
  for (const entry of tree) {
    const path = resolve(repositoryRoot, entry.path);
    if (path !== repositoryRoot && !path.startsWith(`${repositoryRoot}${sep}`)) {
      mismatches.push(entry.path);
      continue;
    }
    let metadata;
    try {
      metadata = lstatSync(path);
    } catch (error) {
      if (error?.code === "ENOENT") {
        mismatches.push(entry.path);
        continue;
      }
      throw new Error(`release source/worktree path cannot be inspected: ${entry.path}`, {
        cause: error,
      });
    }
    if (entry.type !== "blob") {
      mismatches.push(entry.path);
      continue;
    }
    const isSymlink = entry.mode === "120000";
    if (isSymlink !== metadata.isSymbolicLink()) {
      mismatches.push(entry.path);
      continue;
    }
    if (!isSymlink && (!entry.mode.startsWith("100") || !metadata.isFile())) {
      mismatches.push(entry.path);
      continue;
    }
    let contents;
    try {
      contents = isSymlink ? Buffer.from(readlinkSync(path)) : readFileSync(path);
    } catch (error) {
      throw new Error(`release source/worktree path cannot be read: ${entry.path}`, {
        cause: error,
      });
    }
    if (gitBlobDigest(contents, objectFormat) !== entry.object) {
      mismatches.push(entry.path);
      continue;
    }
    if (
      !isSymlink &&
      process.platform !== "win32" &&
      ((metadata.mode & 0o111) !== 0) !== (entry.mode === "100755")
    ) {
      mismatches.push(entry.path);
    }
  }
  return mismatches;
}

function assertReleaseGitConfiguration(root, executable) {
  const output = readGit(
    [
      "config",
      "--includes",
      "--null",
      "--name-only",
      "--show-scope",
      "--get-regexp",
      "credential|extraheader",
    ],
    root,
    "repository Git configuration",
    { allowMissing: true, executable },
  );
  const fields = output.split("\0");
  if (fields.at(-1) === "") fields.pop();
  if (fields.length % 2 !== 0) {
    throw new Error("release repository Git configuration is malformed");
  }
  const unsafeKeys = [];
  for (let index = 0; index < fields.length; index += 2) {
    const scope = fields[index];
    const key = fields[index + 1];
    if (scope !== "local" && scope !== "worktree") continue;
    if (RELEASE_GIT_CONFIG_KEY_PATTERN.test(key)) unsafeKeys.push(key);
  }
  if (unsafeKeys.length > 0) {
    throw new Error(
      "release repository Git configuration contains credential helpers or authorization extraheaders",
    );
  }
}

function releaseStatusEntries(output) {
  const records = output.split("\0");
  const entries = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (record.length === 0) continue;
    if (record.length < 4 || record[2] !== " ") {
      throw new Error("release source/worktree status is malformed");
    }
    const status = record.slice(0, 2);
    const path = record.slice(3);
    if (path.length === 0) throw new Error("release source/worktree status has no path");
    entries.push({ status, path });
    if (status[0] === "R" || status[0] === "C") {
      const previousPath = records[index + 1];
      if (previousPath === undefined || previousPath.length === 0) {
        throw new Error("release source/worktree rename status has no source path");
      }
      entries.push({ status, path: previousPath });
      index += 1;
    }
  }
  return entries;
}

export function assertCleanReleaseSource(root = ROOT, expected) {
  const executable = trustedGitExecutable();
  const repositoryRoot = readGit(["rev-parse", "--show-toplevel"], root, "source repository", {
    executable,
  }).trim();
  if (realpathSync(repositoryRoot) !== realpathSync(root)) {
    throw new Error("release source/worktree is not the repository root");
  }
  assertReleaseGitConfiguration(root, executable);
  const revision = readGit(["rev-parse", "--verify", "HEAD^{commit}"], root, "source revision", {
    executable,
  }).trim();
  if (!SOURCE_REVISION_PATTERN.test(revision)) {
    throw new Error("release source/worktree candidate revision is invalid");
  }
  const tree = readGit(["rev-parse", "--verify", `${revision}^{tree}`], root, "source tree", {
    executable,
  }).trim();
  if (!SOURCE_REVISION_PATTERN.test(tree)) {
    throw new Error("release source/worktree candidate tree is invalid");
  }
  if (expected !== undefined && (expected.revision !== revision || expected.tree !== tree)) {
    throw new Error(
      "release source/worktree candidate revision changed while the gate was running",
    );
  }
  const output = readGit(
    ["status", "--porcelain=v1", "--untracked-files=all", "--ignored=matching", "-z"],
    root,
    "source/worktree status",
    { executable },
  );
  const treeEntries = releaseTreeEntries(
    readGit(["ls-tree", "--full-tree", "-r", "-z", revision], root, "source tree entries", {
      executable,
    }),
  );
  const trackedPaths = new Set(treeEntries.map(({ path }) => path));
  const dirty = releaseStatusEntries(output).filter(
    ({ status, path }) =>
      !(
        (generatedOutputPath(path) || privateLocalPath(path)) &&
        !trackedPaths.has(path) &&
        (status === "??" || status === "!!")
      ),
  );
  for (const path of trackedWorktreeMismatches(root, revision, treeEntries, executable)) {
    if (!dirty.some((entry) => entry.path === path)) dirty.push({ path, status: " M" });
  }
  if (dirty.length > 0) {
    throw new Error(
      `release source/worktree is dirty or untracked at ${revision}:\n${dirty
        .map(({ status, path }) => `${status} ${path}`)
        .join("\n")}`,
    );
  }
  return Object.freeze({ revision, tree });
}

function runCommand(command, args, root, label, environment) {
  const result = spawnSync(command, args, {
    cwd: root,
    env: environment,
    stdio: "inherit",
    windowsHide: true,
    shell: process.platform === "win32" && command === NPM_COMMAND,
  });
  if (result.error !== undefined)
    throw new Error(`release ${label} failed: ${result.error.message}`);
  if (result.status !== 0)
    throw new Error(`release ${label} failed with code ${String(result.status)}`);
}

const GATE_STEPS = Object.freeze([
  Object.freeze({ label: "build:typescript", args: ["run", "build:typescript"] }),
  Object.freeze({ label: "typecheck", args: ["run", "typecheck"] }),
  Object.freeze({ label: "lint", args: ["run", "lint"] }),
  Object.freeze({ label: "format", args: ["run", "format:check"] }),
  Object.freeze({ label: "tests", args: ["run", "test"] }),
  Object.freeze({ label: "pack", args: ["run", "pack"] }),
  Object.freeze({ label: "rust", args: ["run", "check:rust"] }),
]);

export function runReleaseCheck({
  root = ROOT,
  publishDryRun = false,
  execute = runCommand,
  temporaryRoot,
} = {}) {
  const source = assertCleanReleaseSource(root);
  const plan = assertPlan(root, { mode: "release" });
  const execution = createReleaseEnvironment(process.env, root, { temporaryRoot });
  try {
    const contract = assertReleaseContract(root, { rustExecution: execution });
    const aggregate = assertNativeAggregateCandidate(root);
    const candidateSnapshot = aggregateFileSnapshot(aggregate.directory, root);
    assertCleanReleaseSource(root, source);
    process.stdout.write(
      `release: ${String(plan.tasks.length)} plan tasks, ${String(contract.packageNames.length)} private packages, ${String(aggregate.cells)} native cells\n`,
    );
    process.stdout.write(`release: plan sha256 ${plan.digest}\n`);
    process.stdout.write("release: native provenance\n");
    execute(
      process.execPath,
      [join(root, "packages/sytui/scripts/native-provenance.mjs"), "--verify-all"],
      root,
      "native provenance",
      execution.environment,
    );
    assertCleanReleaseSource(root, source);
    assertPlan(root, { mode: "release", expected: plan });
    assertAggregateSnapshot(candidateSnapshot, aggregate.directory, root);
    for (const step of GATE_STEPS) {
      process.stdout.write(`release: ${step.label}\n`);
      execute(NPM_COMMAND, step.args, root, step.label, execution.environment);
      assertCleanReleaseSource(root, source);
      assertPlan(root, { mode: "release", expected: plan });
      assertAggregateSnapshot(candidateSnapshot, aggregate.directory, root);
    }
    assertNativeAggregateCandidate(root);
    process.stdout.write("release: native provenance (final)\n");
    execute(
      process.execPath,
      [join(root, "packages/sytui/scripts/native-provenance.mjs"), "--verify-all"],
      root,
      "native provenance (final)",
      execution.environment,
    );
    assertCleanReleaseSource(root, source);
    assertPlan(root, { mode: "release", expected: plan });
    assertNativeAggregateCandidate(root);
    assertAggregateSnapshot(candidateSnapshot, aggregate.directory, root);
    if (publishDryRun) {
      process.stdout.write(
        `publish:dry-run: ${String(contract.packageNames.length)} private packages; no publish; npm registry offline\n`,
      );
    } else {
      process.stdout.write("release: check complete\n");
    }
    return contract;
  } finally {
    execution.cleanup();
  }
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    const options = parseArguments(process.argv.slice(2));
    if (options.help) {
      process.stdout.write(`${releaseHelp()}\n`);
    } else {
      runReleaseCheck(options);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`release: ${message}\n`);
    process.exitCode = 1;
  }
}
