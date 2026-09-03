#!/usr/bin/env node

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  watch,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_OUTPUT = "packages/sytui-host-node/dist/style-bundle.bin";
const DEFAULT_METADATA = "packages/sytui-host-node/dist/style-bundle.json";
const CACHE_VERSION = 3;
const MAX_STYLE_BUNDLE_BYTES = 8 * 1024 * 1024;
const MAX_SCAN_MANIFEST_BYTES = 8 * 1024 * 1024;
const MAX_STABILITY_ATTEMPTS = 2;
const MAX_WATCH_DIRECTORIES = 1_024;
const MAX_WATCH_DEPTH = 64;
const MAX_WATCH_EVENTS = 256;
const WATCH_DEBOUNCE_MS = 200;
const SCAN_IDENTITY_PATTERN = /^[a-f0-9]{16}$/u;
const BUNDLE_REVISION_PATTERN = /^\d+\.\d+$/u;
const IGNORED_DIRECTORIES = new Set([
  ".cache",
  ".git",
  ".venv",
  "__pycache__",
  "build",
  "coverage",
  "dist",
  "generated",
  "node_modules",
  "out",
  "target",
  "vendor",
  "venv",
]);

/** Run one bounded Rust source scan and write its canonical snapshot. */
export function runRustStyleScan({ root, scanManifest, sourceGlobs = [], ignoreGlobs = [] }) {
  runCargo(
    root,
    [
      "run",
      "--quiet",
      "--locked",
      "--package",
      "sytui-engine",
      "--bin",
      "style-bundle",
      "--",
      "--root",
      root,
      "--scan-manifest",
      scanManifest,
      ...scannerArguments(sourceGlobs, ignoreGlobs),
    ],
    "Rust style scan",
  );
}

/** Run the canonical Rust scanner/compiler and write one bundle to `output`. */
export function runRustStyleBundle({
  root,
  output,
  scanManifest,
  metadata,
  sourceGlobs = [],
  ignoreGlobs = [],
}) {
  runCargo(
    root,
    [
      "run",
      "--quiet",
      "--locked",
      "--package",
      "sytui-engine",
      "--bin",
      "style-bundle",
      "--",
      "--root",
      root,
      "--output",
      output,
      "--scan-manifest",
      scanManifest,
      "--metadata",
      metadata,
      ...scannerArguments(sourceGlobs, ignoreGlobs),
    ],
    "Rust style bundle build",
  );
}

/** Validate one bundle through Rust's bounded decoder and catalog admission. */
export function runRustStyleBundleValidator({ root, artifact, metadata }) {
  runCargo(
    root,
    [
      "run",
      "--quiet",
      "--locked",
      "--package",
      "sytui-engine",
      "--bin",
      "style-bundle",
      "--",
      "--validate",
      artifact,
      "--metadata",
      metadata,
    ],
    "Rust style bundle validation",
  );
  return readJson(metadata, "validated style bundle metadata");
}

function runCargo(root, argumentsList, label) {
  const result = spawnSync(process.platform === "win32" ? "cargo.exe" : "cargo", argumentsList, {
    cwd: root,
    shell: false,
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) throw new Error(`${label} failed (${result.status ?? 1})`);
}

function scannerArguments(sourceGlobs, ignoreGlobs) {
  return [
    ...sourceGlobs.flatMap((glob) => ["--source-glob", glob]),
    ...ignoreGlobs.flatMap((glob) => ["--ignore-glob", glob]),
  ];
}

/**
 * Build the embedded bundle from a Rust scanner snapshot. The cache is
 * content-addressed and all publishes use unique temporary paths plus rename.
 */
export function buildStyleBundle({
  root = ROOT,
  output = join(root, DEFAULT_OUTPUT),
  metadata = join(root, DEFAULT_METADATA),
  cacheDirectory,
  sourceGlobs = [],
  ignoreGlobs = [],
  scan = runRustStyleScan,
  run = runRustStyleBundle,
  validate = runRustStyleBundleValidator,
  maxStabilityAttempts = MAX_STABILITY_ATTEMPTS,
} = {}) {
  if (!safeCount(maxStabilityAttempts) || maxStabilityAttempts < 1) {
    throw new Error("style bundle stability attempts must be positive");
  }
  const repositoryRoot = resolve(root);
  const outputPath = resolve(output);
  const metadataPath = resolve(metadata);
  const cacheRoot =
    cacheDirectory === undefined
      ? join(
          tmpdir(),
          "sytui-style-bundle",
          createHash("sha256").update(repositoryRoot).digest("hex"),
        )
      : resolve(cacheDirectory);
  let snapshot = scanSnapshot(repositoryRoot, sourceGlobs, ignoreGlobs, scan);
  for (let attempt = 0; attempt < maxStabilityAttempts; attempt += 1) {
    const inputDigest = scanDigest(snapshot, sourceGlobs, ignoreGlobs);
    const cached = readCache(
      cacheRoot,
      inputDigest,
      snapshot,
      sourceGlobs,
      ignoreGlobs,
      repositoryRoot,
      validate,
    );
    if (cached !== null) {
      writeOutputs(outputPath, metadataPath, cached.bytes, cached.metadata);
      return { rebuilt: false, inputDigest, ...cached.metadata };
    }

    const invocationDirectory = mkdtempSync(join(tmpdir(), "sytui-style-build-"));
    const artifactPath = join(invocationDirectory, "style-bundle.bin");
    const scanPath = join(invocationDirectory, "style-scan.json");
    const rustMetadataPath = join(invocationDirectory, "style-bundle-rust.json");
    try {
      run({
        root: repositoryRoot,
        output: artifactPath,
        scanManifest: scanPath,
        metadata: rustMetadataPath,
        sourceGlobs,
        ignoreGlobs,
      });
      const bytes = readBoundedFile(artifactPath, MAX_STYLE_BUNDLE_BYTES, "style bundle");
      const rustMetadata = validate({
        root: repositoryRoot,
        artifact: artifactPath,
        metadata: rustMetadataPath,
      });
      const bundleMetadata = bundleMetadataFor(bytes, rustMetadata, inputDigest);
      const producedSnapshot = readScanManifest(scanPath);
      const stableSnapshot = scanSnapshot(repositoryRoot, sourceGlobs, ignoreGlobs, scan);
      if (
        scanDigest(producedSnapshot, sourceGlobs, ignoreGlobs) !== inputDigest ||
        scanDigest(stableSnapshot, sourceGlobs, ignoreGlobs) !== inputDigest
      ) {
        if (attempt + 1 === maxStabilityAttempts) {
          throw new Error("style bundle inputs changed during the build");
        }
        snapshot = stableSnapshot;
        continue;
      }
      publishCache(
        cacheRoot,
        inputDigest,
        bytes,
        bundleMetadata,
        snapshot,
        sourceGlobs,
        ignoreGlobs,
      );
      writeOutputs(outputPath, metadataPath, bytes, bundleMetadata);
      return { rebuilt: true, inputDigest, ...bundleMetadata };
    } finally {
      rmSync(invocationDirectory, { force: true, recursive: true });
    }
  }
  throw new Error("style bundle build did not reach a stable input snapshot");
}

function scanSnapshot(root, sourceGlobs, ignoreGlobs, scan) {
  const directory = mkdtempSync(join(tmpdir(), "sytui-style-scan-"));
  const path = join(directory, "scan.json");
  try {
    const result = scan({ root, scanManifest: path, sourceGlobs, ignoreGlobs });
    return normalizeScanManifest(
      result === undefined ? readJson(path, "style scan manifest") : result,
    );
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
}

function normalizeScanManifest(value) {
  if (!isRecord(value) || value.format !== "sytui.style-scan" || value.version !== 1) {
    throw new Error("style scan manifest is malformed");
  }
  if (
    typeof value.inputIdentity !== "string" ||
    !SCAN_IDENTITY_PATTERN.test(value.inputIdentity) ||
    typeof value.dependencyIdentity !== "string" ||
    !SCAN_IDENTITY_PATTERN.test(value.dependencyIdentity) ||
    !Array.isArray(value.files) ||
    !safeCount(value.candidates) ||
    !safeCount(value.diagnostics)
  ) {
    throw new Error("style scan manifest identity is invalid");
  }
  const files = value.files.map((file) => {
    if (
      !isRecord(file) ||
      typeof file.path !== "string" ||
      file.path.length === 0 ||
      !safeCount(file.bytes) ||
      typeof file.digest !== "string" ||
      !SCAN_IDENTITY_PATTERN.test(file.digest)
    ) {
      throw new Error("style scan manifest file is invalid");
    }
    return { path: file.path, bytes: file.bytes, digest: file.digest };
  });
  return {
    format: value.format,
    version: value.version,
    inputIdentity: value.inputIdentity,
    dependencyIdentity: value.dependencyIdentity,
    files,
    candidates: value.candidates,
    diagnostics: value.diagnostics,
  };
}

function scanDigest(snapshot, sourceGlobs, ignoreGlobs) {
  return createHash("sha256")
    .update(JSON.stringify(snapshot))
    .update("\0source\0")
    .update(JSON.stringify(sourceGlobs))
    .update("\0ignore\0")
    .update(JSON.stringify(ignoreGlobs))
    .digest("hex");
}

function readCache(cacheRoot, inputDigest, snapshot, sourceGlobs, ignoreGlobs, root, validate) {
  const artifactPath = join(cacheRoot, `style-bundle-${inputDigest}.bin`);
  const metadataPath = join(cacheRoot, `style-bundle-${inputDigest}.json`);
  if (!existsSync(artifactPath) || !existsSync(metadataPath)) return null;
  let metadata;
  try {
    metadata = readJson(metadataPath, "cached style bundle metadata");
    if (
      !isRecord(metadata) ||
      metadata.cacheVersion !== CACHE_VERSION ||
      metadata.inputDigest !== inputDigest ||
      metadata.scanIdentity !== snapshot.inputIdentity ||
      JSON.stringify(metadata.snapshot) !== JSON.stringify(snapshot) ||
      JSON.stringify(metadata.sourceGlobs) !== JSON.stringify(sourceGlobs) ||
      JSON.stringify(metadata.ignoreGlobs) !== JSON.stringify(ignoreGlobs)
    ) {
      return null;
    }
    const bytes = readBoundedFile(artifactPath, MAX_STYLE_BUNDLE_BYTES, "cached style bundle");
    const stored = bundleMetadataFor(
      bytes,
      {
        format: metadata.format,
        revision: metadata.revision,
        bytes: metadata.bytes,
        inputIdentity: metadata.bundleInputIdentity,
      },
      inputDigest,
    );
    if (
      stored.bytes !== metadata.bytes ||
      stored.sha256 !== metadata.sha256 ||
      stored.revision !== metadata.revision ||
      stored.bundleInputIdentity !== metadata.bundleInputIdentity
    ) {
      return null;
    }
    const validationDirectory = mkdtempSync(join(tmpdir(), "sytui-style-validate-"));
    const validationMetadata = join(validationDirectory, "validated.json");
    try {
      const authoritative = validate({
        root,
        artifact: artifactPath,
        metadata: validationMetadata,
      });
      if (
        !isRecord(authoritative) ||
        authoritative.format !== "sytui.style-bundle" ||
        authoritative.bytes !== stored.bytes ||
        authoritative.revision !== stored.revision ||
        authoritative.inputIdentity !== stored.bundleInputIdentity
      ) {
        return null;
      }
    } finally {
      rmSync(validationDirectory, { force: true, recursive: true });
    }
    return { bytes, metadata: stored };
  } catch {
    return null;
  }
}

function publishCache(cacheRoot, inputDigest, bytes, metadata, snapshot, sourceGlobs, ignoreGlobs) {
  mkdirSync(cacheRoot, { recursive: true });
  writeAtomic(join(cacheRoot, `style-bundle-${inputDigest}.bin`), bytes);
  writeAtomic(
    join(cacheRoot, `style-bundle-${inputDigest}.json`),
    `${JSON.stringify({
      cacheVersion: CACHE_VERSION,
      inputDigest,
      scanIdentity: snapshot.inputIdentity,
      snapshot,
      sourceGlobs,
      ignoreGlobs,
      ...metadata,
    })}\n`,
  );
}

function bundleMetadataFor(bytes, rustMetadata, inputDigest) {
  if (
    !isRecord(rustMetadata) ||
    rustMetadata.format !== "sytui.style-bundle" ||
    typeof rustMetadata.revision !== "string" ||
    !BUNDLE_REVISION_PATTERN.test(rustMetadata.revision) ||
    !safeCount(rustMetadata.bytes) ||
    rustMetadata.bytes !== bytes.byteLength ||
    typeof rustMetadata.inputIdentity !== "string" ||
    !SCAN_IDENTITY_PATTERN.test(rustMetadata.inputIdentity)
  ) {
    throw new Error("Rust style bundle metadata is invalid");
  }
  return {
    format: rustMetadata.format,
    revision: rustMetadata.revision,
    bytes: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    inputDigest,
    bundleInputIdentity: rustMetadata.inputIdentity,
  };
}

function readScanManifest(path) {
  return normalizeScanManifest(readJson(path, "style scan manifest"));
}

function readJson(path, label) {
  const bytes = readBoundedFile(path, MAX_SCAN_MANIFEST_BYTES, label);
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch (cause) {
    throw new Error(`${label} is not valid JSON`, { cause });
  }
}

function readBoundedFile(path, maximum, label) {
  let size;
  try {
    const metadata = lstatSync(path);
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      throw new Error(`${label} is not a regular file`);
    }
    size = metadata.size;
  } catch (cause) {
    throw new Error(`could not inspect ${label}`, { cause });
  }
  if (size > maximum) throw new Error(`${label} exceeds ${maximum} bytes`);
  let bytes;
  try {
    bytes = readFileSync(path);
  } catch (cause) {
    throw new Error(`could not read ${label}`, { cause });
  }
  if (bytes.byteLength > maximum) throw new Error(`${label} exceeds ${maximum} bytes`);
  return bytes;
}

function writeOutputs(outputPath, metadataPath, bytes, metadata) {
  writeAtomic(outputPath, bytes);
  writeAtomic(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`);
}

function writeAtomic(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const temporaryDirectory = mkdtempSync(join(dirname(path), `.${basename(path)}.`));
  const temporaryPath = join(temporaryDirectory, "pending");
  try {
    writeFileSync(temporaryPath, value);
    renameSync(temporaryPath, path);
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function safeCount(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function watchDirectories(root) {
  const directories = [];
  const pending = [{ path: root, depth: 0 }];
  while (pending.length > 0 && directories.length < MAX_WATCH_DIRECTORIES) {
    const entry = pending.shift();
    if (entry === undefined) break;
    directories.push(entry.path);
    if (entry.depth >= MAX_WATCH_DEPTH) continue;
    let children;
    try {
      children = readdirSync(entry.path, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const child of children) {
      if (child.isDirectory() && !IGNORED_DIRECTORIES.has(child.name)) {
        pending.push({ path: join(entry.path, child.name), depth: entry.depth + 1 });
      }
    }
  }
  return directories;
}

/** Watch bounded source directories with one debounced rebuild per burst. */
export function watchStyleBundle(options = {}) {
  const root = resolve(options.root ?? ROOT);
  const buildOptions = { ...options, root };
  let eventCount = 0;
  let timer;
  let closed = false;
  let building = false;
  const watchers = watchDirectories(root).map((directory) =>
    watch(directory, { persistent: true }, () => {
      if (closed || eventCount >= MAX_WATCH_EVENTS) return;
      eventCount += 1;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        eventCount = 0;
        if (building || closed) return;
        building = true;
        try {
          buildStyleBundle(buildOptions);
        } catch (error) {
          process.stderr.write(
            `style: ${error instanceof Error ? error.message : String(error)}\n`,
          );
        } finally {
          building = false;
        }
      }, WATCH_DEBOUNCE_MS);
    }),
  );
  return {
    close: () => {
      if (closed) return;
      closed = true;
      if (timer !== undefined) clearTimeout(timer);
      for (const watcher of watchers) watcher.close();
    },
    directoryCount: watchers.length,
  };
}

function parseArguments(argumentsList) {
  const options = {
    root: ROOT,
    output: join(ROOT, DEFAULT_OUTPUT),
    metadata: join(ROOT, DEFAULT_METADATA),
    sourceGlobs: [],
    ignoreGlobs: [],
    watch: false,
  };
  for (let index = 0; index < argumentsList.length; index += 1) {
    const argument = argumentsList[index];
    if (argument === "--watch") {
      options.watch = true;
      continue;
    }
    if (
      argument !== "--root" &&
      argument !== "--output" &&
      argument !== "--metadata" &&
      argument !== "--source-glob" &&
      argument !== "--ignore-glob"
    ) {
      throw new Error(`unknown style bundle option: ${argument}`);
    }
    const value = argumentsList[index + 1];
    if (value === undefined || value.startsWith("--"))
      throw new Error(`${argument} requires a value`);
    if (argument === "--source-glob") options.sourceGlobs.push(value);
    else if (argument === "--ignore-glob") options.ignoreGlobs.push(value);
    else options[argument.slice(2)] = resolve(value);
    index += 1;
  }
  return options;
}

function runCli() {
  const options = parseArguments(process.argv.slice(2));
  const result = buildStyleBundle(options);
  process.stdout.write(`style: ${result.rebuilt ? "rebuilt" : "reused"} ${result.revision}\n`);
  if (!options.watch) return;
  const watcher = watchStyleBundle(options);
  const stop = () => watcher.close();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    runCli();
  } catch (error) {
    process.stderr.write(`style: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
