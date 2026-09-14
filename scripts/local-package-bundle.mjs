#!/usr/bin/env node

import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  assertNativePackageProvenance,
  assertPackageInventory,
  assertRuntimeDependencyGraph,
  packageBuildOrder,
  packageEntries,
  PUBLIC_PACKAGE_NAMES,
} from "../packages/sytui/scripts/pack-smoke-support.mjs";
import { assertPackedArchive, runCommand } from "../packages/sytui/scripts/pack-check.mjs";
import { resolveNpmInvocation } from "./packaged-closure.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SUPPORTED_NODE_RANGE = ">=22 <25";
const BUNDLE_SCHEMA_VERSION = "0.1";
const MANIFEST_NAME = "manifest.json";
const MANIFEST_DIGEST_NAME = `${MANIFEST_NAME}.sha256`;
const SOURCE_REVISION_PATTERN = /^[0-9a-f]{40}$/u;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const HELP = `Usage: npm run bundle:local -- <directory>

Materialize the built public SyTUI package closure into a new caller-owned directory.
The command is offline, does not build or publish packages, and requires a verified
native artifact in the checkout.
`;

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function canonicalJson(value) {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, canonicalJson(entry)]),
  );
}

function supportedNodeVersion(version) {
  const major = Number.parseInt(String(version).split(".", 1)[0] ?? "", 10);
  return Number.isInteger(major) && major >= 22 && major < 25;
}

function assertSupportedNode(version) {
  if (supportedNodeVersion(version)) return;
  throw new Error(
    `local package bundle requires Node.js ${SUPPORTED_NODE_RANGE}; found ${String(version)}. ` +
      "Use Node.js 22, 23, or 24 and run the command again.",
  );
}

function parseNpmPackOutput(output, name) {
  let records;
  try {
    records = JSON.parse(output);
  } catch (error) {
    throw new Error(`local package bundle npm pack output is invalid for ${name}`, {
      cause: error,
    });
  }
  const filename = records?.[0]?.filename;
  if (records?.length !== 1 || typeof filename !== "string" || filename.length === 0) {
    throw new Error(`local package bundle npm pack returned no archive for ${name}`);
  }
  return filename;
}

function assertSafeArchivePath(destination, filename, name) {
  const archive = resolve(destination, filename);
  const archiveRelativePath = relative(destination, archive);
  if (
    archiveRelativePath === "" ||
    archiveRelativePath === ".." ||
    archiveRelativePath.startsWith(`..${sep}`) ||
    archiveRelativePath.startsWith("../") ||
    isAbsolute(archiveRelativePath)
  ) {
    throw new Error(`local package bundle npm pack escaped its destination for ${name}`);
  }
  return archive;
}

function packEntry(entry, destination, environment, npm) {
  const output = runCommand(
    npm.command,
    [
      ...npm.args,
      "pack",
      "--ignore-scripts",
      "--pack-destination",
      destination,
      "--json",
      "--loglevel=error",
    ],
    {
      cwd: entry.directory,
      env: environment,
      label: `packing ${entry.manifest.name}`,
    },
  );
  const filename = parseNpmPackOutput(output, entry.manifest.name);
  const archive = assertSafeArchivePath(destination, filename, entry.manifest.name);
  if (!existsSync(archive) || !statSync(archive).isFile()) {
    throw new Error(`local package bundle archive is missing for ${entry.manifest.name}`);
  }
  return archive;
}

function sourceRevision(root) {
  const output = runCommand("git", ["rev-parse", "HEAD"], {
    cwd: root,
    env: process.env,
    label: "reading the source revision",
  }).trim();
  if (!SOURCE_REVISION_PATTERN.test(output)) {
    throw new Error("local package bundle source revision is invalid");
  }
  return output;
}

function assertVersionConsistency(names, entries) {
  const facade = entries.get("sytui");
  if (facade === undefined) throw new Error("local package bundle is missing the sytui facade");
  const version = facade.manifest.version;
  if (typeof version !== "string" || version.length === 0) {
    throw new Error("local package bundle facade version is missing");
  }
  for (const name of names) {
    const entry = entries.get(name);
    if (entry === undefined) throw new Error(`local package bundle is missing ${name}`);
    if (entry.manifest.version !== version) {
      throw new Error(
        `local package bundle version mismatch: ${name} is ${String(entry.manifest.version)}, expected ${version}`,
      );
    }
    for (const [dependency, requested] of Object.entries(entry.manifest.dependencies ?? {})) {
      const dependencyEntry = entries.get(dependency);
      if (dependencyEntry === undefined) continue;
      if (requested !== dependencyEntry.manifest.version) {
        throw new Error(
          `local package bundle dependency pin mismatch: ${name} requires ${dependency}@${String(requested)}, ` +
            `but the bundle contains ${String(dependencyEntry.manifest.version)}`,
        );
      }
    }
  }
  return version;
}

function assertBuiltPackage(entry) {
  for (const file of ["dist/index.js", "dist/index.d.ts"]) {
    const path = join(entry.directory, file);
    if (!existsSync(path) || !statSync(path).isFile()) {
      throw new Error(
        `local package bundle package is not built: ${entry.manifest.name}; run npm run build and retry`,
      );
    }
  }
}

function assertVerifiedNativeArtifact(entry, verify = assertNativePackageProvenance) {
  try {
    verify(entry.directory);
  } catch (error) {
    throw new Error(
      "local package bundle requires a verified native artifact; run npm run build and retry",
      { cause: error },
    );
  }
}

function archiveRecord(entry, archive, destination) {
  const bytes = readFileSync(archive);
  const packageJson = readFileSync(join(entry.directory, "package.json"));
  return Object.freeze({
    name: entry.manifest.name,
    version: entry.manifest.version,
    archive: relative(destination, archive).replaceAll("\\", "/"),
    sha256: sha256(bytes),
    bytes: bytes.byteLength,
    packageJsonSha256: sha256(packageJson),
  });
}

function assertBundleManifest(manifest) {
  if (
    !isRecord(manifest) ||
    manifest.schemaVersion !== BUNDLE_SCHEMA_VERSION ||
    !SOURCE_REVISION_PATTERN.test(manifest.sourceRevision) ||
    typeof manifest.packageVersion !== "string" ||
    !Array.isArray(manifest.packages)
  ) {
    throw new Error("local package bundle manifest identity is invalid");
  }
  const names = new Set();
  const archives = new Set();
  for (const record of manifest.packages) {
    if (
      !isRecord(record) ||
      JSON.stringify(Object.keys(record).toSorted()) !==
        JSON.stringify(
          ["archive", "bytes", "name", "packageJsonSha256", "sha256", "version"].toSorted(),
        ) ||
      typeof record.name !== "string" ||
      typeof record.version !== "string" ||
      typeof record.archive !== "string" ||
      !SHA256_PATTERN.test(record.sha256) ||
      !Number.isSafeInteger(record.bytes) ||
      record.bytes < 1 ||
      !SHA256_PATTERN.test(record.packageJsonSha256) ||
      isAbsolute(record.archive) ||
      record.archive.includes("\\") ||
      record.archive.includes("/")
    ) {
      throw new Error("local package bundle manifest record is malformed");
    }
    if (names.has(record.name)) throw new Error(`local package bundle duplicates ${record.name}`);
    if (archives.has(record.archive)) {
      throw new Error(`local package bundle duplicates archive ${record.archive}`);
    }
    names.add(record.name);
    archives.add(record.archive);
  }
}

function writeManifest(destination, manifest) {
  const bytes = Buffer.from(`${JSON.stringify(canonicalJson(manifest), null, 2)}\n`);
  writeFileSync(join(destination, MANIFEST_NAME), bytes);
  writeFileSync(join(destination, MANIFEST_DIGEST_NAME), `${sha256(bytes)}  ${MANIFEST_NAME}\n`);
}

function outputState(path) {
  let metadata;
  try {
    metadata = lstatSync(path);
  } catch (error) {
    if (error?.code === "ENOENT") return "missing";
    throw error;
  }
  if (metadata.isSymbolicLink())
    throw new Error(`local package bundle output is a symlink: ${path}`);
  if (!metadata.isDirectory())
    throw new Error(`local package bundle output is not a directory: ${path}`);
  if (readdirSync(path).length > 0) {
    throw new Error(`local package bundle output must be empty: ${path}`);
  }
  return "empty";
}

function reserveEmptyOutput(path) {
  if (outputState(path) === "missing") return null;
  const reservation = join(dirname(path), `.${basename(path)}.reserve-${randomUUID()}`);
  renameSync(path, reservation);
  return reservation;
}

function publishBundle(staging, output) {
  const reservation = reserveEmptyOutput(output);
  try {
    renameSync(staging, output);
  } catch (error) {
    if (reservation !== null && !existsSync(output)) renameSync(reservation, output);
    throw error;
  }
  if (reservation !== null) rmSync(reservation, { force: true, recursive: true });
}

function writeConsumer(directory, bundleDirectory, records) {
  const dependencies = Object.fromEntries(
    records.map((record) => [record.name, `file:${join(bundleDirectory, record.archive)}`]),
  );
  writeFileSync(
    join(directory, "package.json"),
    `${JSON.stringify(
      {
        name: "sytui-local-bundle-consumer",
        version: "0.0.0",
        private: true,
        type: "module",
        dependencies,
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    join(directory, "verify.mjs"),
    `import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const names = ${JSON.stringify(records.map((record) => record.name))};
const root = realpathSync(dirname(fileURLToPath(import.meta.url)));
const nodeModules = realpathSync(join(root, "node_modules"));
const nodeModulesUrl = new URL("node_modules/", import.meta.url).href;
for (const name of names) {
  const module = await import(name);
  assert.ok(Object.keys(module).length > 0, "empty public root: " + name);
  const resolved = await import.meta.resolve(name);
  assert.ok(resolved.startsWith(nodeModulesUrl), "workspace resolution for " + name + ": " + resolved);
  assert.ok(realpathSync(fileURLToPath(resolved)).startsWith(nodeModules + sep), "not installed: " + name);
}
for (const name of ["sytui/ui", "@sytui/testing"]) {
  const module = await import(name);
  assert.ok(Object.keys(module).length > 0, "empty public subpath: " + name);
}
process.stdout.write("sytui-local-bundle: consumer smoke passed\\n");
`,
  );
}

export function runConsumerSmoke(bundleDirectory, records, { npm, environment }) {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-local-bundle-smoke-"));
  const consumerDirectory = join(temporaryDirectory, "consumer");
  const cacheDirectory = join(temporaryDirectory, "npm-cache");
  mkdirSync(consumerDirectory, { recursive: true });
  mkdirSync(cacheDirectory, { recursive: true });
  try {
    writeConsumer(consumerDirectory, bundleDirectory, records);
    const installEnvironment = {
      ...environment,
      npm_config_cache: cacheDirectory,
      npm_config_offline: "true",
      npm_config_registry: "http://127.0.0.1:9/",
    };
    runCommand(
      npm.command,
      [
        ...npm.args,
        "install",
        "--offline",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--no-package-lock",
        "--no-save",
        "--loglevel=error",
        ...records.map((record) => join(bundleDirectory, record.archive)),
      ],
      {
        cwd: consumerDirectory,
        env: installEnvironment,
        label: "installing the local bundle consumer",
      },
    );
    runCommand(process.execPath, ["verify.mjs"], {
      cwd: consumerDirectory,
      env: { ...installEnvironment, COLORTERM: "", NO_COLOR: "" },
      label: "running the local bundle consumer",
    });
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
}

export function parseArguments(argumentsList = process.argv.slice(2)) {
  const args = argumentsList[0] === "--" ? argumentsList.slice(1) : argumentsList;
  if (args.includes("--help") || args.includes("-h")) {
    if (args.length !== 1)
      throw new Error("local package bundle accepts only --help or one directory");
    return Object.freeze({ help: true });
  }
  if (args.length !== 1 || args[0]?.startsWith("-")) {
    throw new Error("local package bundle requires one output directory; use --help for usage");
  }
  return Object.freeze({ outputDirectory: args[0] });
}

export function runLocalPackageBundle({
  root = ROOT,
  outputDirectory,
  nodeVersion = process.versions.node,
  node = process.execPath,
  npm = resolveNpmInvocation({ execPath: node }),
  names = PUBLIC_PACKAGE_NAMES,
  entries = packageEntries(),
  sourceRevisionReader = sourceRevision,
  verifyNative = assertNativePackageProvenance,
  assertBuilt = assertBuiltPackage,
  pack = packEntry,
  validateArchive = assertPackedArchive,
  smoke = runConsumerSmoke,
} = {}) {
  assertSupportedNode(nodeVersion);
  if (typeof outputDirectory !== "string" || outputDirectory.length === 0) {
    throw new Error("local package bundle requires one output directory");
  }
  const output = resolve(outputDirectory);
  outputState(output);
  mkdirSync(dirname(output), { recursive: true });
  const staging = mkdtempSync(join(dirname(output), `.${basename(output)}.tmp-`));
  const cacheDirectory = mkdtempSync(join(tmpdir(), "sytui-local-bundle-npm-"));
  const environment = {
    ...process.env,
    npm_config_audit: "false",
    npm_config_cache: cacheDirectory,
    npm_config_fund: "false",
    npm_config_loglevel: "error",
    npm_config_progress: "false",
    npm_config_update_notifier: "false",
  };
  try {
    assertPackageInventory(names, entries);
    assertRuntimeDependencyGraph(names, entries);
    const version = assertVersionConsistency(names, entries);
    const nativeEntry = entries.get("@sytui/host-node");
    if (nativeEntry === undefined)
      throw new Error("local package bundle is missing @sytui/host-node");
    assertVerifiedNativeArtifact(nativeEntry, verifyNative);
    for (const name of packageBuildOrder(names, entries)) {
      const entry = entries.get(name);
      if (entry === undefined) throw new Error(`local package bundle is missing ${name}`);
      assertBuilt(entry);
    }
    const npmInvocation = npm;
    const records = packageBuildOrder(names, entries).map((name) => {
      const entry = entries.get(name);
      if (entry === undefined) throw new Error(`local package bundle is missing ${name}`);
      const archive = pack(entry, staging, environment, npmInvocation);
      validateArchive(name, entry.manifest, archive, environment);
      return archiveRecord(entry, archive, staging);
    });
    const revision = sourceRevisionReader(root);
    if (!SOURCE_REVISION_PATTERN.test(revision)) {
      throw new Error("local package bundle source revision is invalid");
    }
    const manifest = {
      schemaVersion: BUNDLE_SCHEMA_VERSION,
      sourceRevision: revision,
      packageVersion: version,
      packages: records,
    };
    assertBundleManifest(manifest);
    smoke(staging, records, { npm: npmInvocation, environment });
    writeManifest(staging, manifest);
    const expected = new Set([
      MANIFEST_NAME,
      MANIFEST_DIGEST_NAME,
      ...records.map((record) => record.archive),
    ]);
    const actual = new Set(readdirSync(staging));
    if (actual.size !== expected.size || [...actual].some((entry) => !expected.has(entry))) {
      throw new Error("local package bundle output contains unexpected files");
    }
    publishBundle(staging, output);
    return Object.freeze({ directory: output, manifest: Object.freeze(manifest) });
  } finally {
    rmSync(staging, { force: true, recursive: true });
    rmSync(cacheDirectory, { force: true, recursive: true });
  }
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    const options = parseArguments();
    if (options.help === true) {
      process.stdout.write(HELP);
    } else {
      const bundle = runLocalPackageBundle({ outputDirectory: options.outputDirectory });
      process.stdout.write(
        `sytui-local-bundle: ${String(bundle.manifest.packages.length)} packages in ${bundle.directory}\n`,
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`sytui-local-bundle: ${message}\n`);
    process.exitCode = 1;
  }
}
