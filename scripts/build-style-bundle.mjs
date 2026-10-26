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
  realpathSync,
  renameSync,
  rmSync,
  watch,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { rustDevEnvironment } from "./cargo-dev.mjs";

import {
  SELECTED_PROFILE,
  GENERIC_PROFILE,
  normalizeSelectedScanManifest,
  selectedSnapshotFields,
  assertUniqueJsonKeys,
} from "./style-source-scan.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_OUTPUT = "packages/sytui-host-node/dist/style-bundle.bin";
const DEFAULT_METADATA = "packages/sytui-host-node/dist/style-bundle.json";
const CACHE_VERSION = 3;
const MAX_STYLE_BUNDLE_BYTES = 8 * 1024 * 1024;
const MAX_SCAN_MANIFEST_BYTES = 8 * 1024 * 1024;
const MAX_CONFIG_BYTES = 1 * 1024 * 1024;
const MAX_STABILITY_ATTEMPTS = 2;
const MAX_WATCH_DIRECTORIES = 1_024;
const MAX_WATCH_DEPTH = 64;
const MAX_WATCH_EVENTS = 256;
const WATCH_DEBOUNCE_MS = 200;
const SCAN_IDENTITY_PATTERN = /^[a-f0-9]{16}$/u;
const BUNDLE_REVISION_PATTERN = /^\d+\.\d+$/u;
const CARGO_RUSTFLAGS_SEPARATOR = "\u001f";
const RUST_WHITESPACE = new Set([
  0x0009, 0x000a, 0x000b, 0x000c, 0x000d, 0x0020, 0x0085, 0x00a0, 0x1680, 0x2000, 0x2001, 0x2002,
  0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f,
  0x3000,
]);
const MAX_CONFIG_ENTRIES = 256;
const MAX_CONFIG_ENTRY_BYTES = 512;
const DEFAULT_IGNORE_GLOBS = Object.freeze([
  // This generated compatibility table is documentation data, not authored style source.
  "docs/site/reference/tailwind-compatibility.md",
]);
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
export function runRustStyleScan({
  root,
  cargoRoot = root,
  scanManifest,
  sourceGlobs = [],
  ignoreGlobs = [],
  safelist = [],
  blocklist = [],
  sourceProfile = GENERIC_PROFILE,
}) {
  runCargo(
    cargoRoot,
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
      ...scannerArguments(sourceGlobs, ignoreGlobs, safelist, blocklist, sourceProfile),
    ],
    "Rust style scan",
  );
}

/** Read the same canonical source snapshot used by the root style build. */
export function scanStyleBundleInputs(root = ROOT) {
  return scanSnapshot(root, resolveStyleInputs({ root }), (options) =>
    runRustStyleScan({ ...options, cargoRoot: ROOT }),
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
  safelist = [],
  blocklist = [],
  sourceProfile = GENERIC_PROFILE,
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
      ...scannerArguments(sourceGlobs, ignoreGlobs, safelist, blocklist, sourceProfile),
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
  const offline = process.env.SYTUI_STYLE_CARGO_OFFLINE;
  if (offline !== undefined && offline !== "0" && offline !== "1") {
    throw new Error("SYTUI_STYLE_CARGO_OFFLINE must be 0 or 1 when set");
  }
  const cargoArguments = offline === "1" ? ["--offline", ...argumentsList] : argumentsList;
  const environment = cargoEnvironment(root);
  const result = spawnSync(process.platform === "win32" ? "cargo.exe" : "cargo", cargoArguments, {
    cwd: root,
    env: rustDevEnvironment(
      process.env.SYTUI_LOCAL_VALIDATION_LIMITS === "1"
        ? { ...environment, CARGO_BUILD_JOBS: "1" }
        : environment,
    ),
    shell: false,
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) throw new Error(`${label} failed (${result.status ?? 1})`);
}

function cargoEnvironment(root) {
  const env = { ...process.env };
  if (Object.hasOwn(env, "CARGO_ENCODED_RUSTFLAGS")) {
    const remap = cargoRootRemap(root);
    env.CARGO_ENCODED_RUSTFLAGS = env.CARGO_ENCODED_RUSTFLAGS
      ? `${env.CARGO_ENCODED_RUSTFLAGS}${CARGO_RUSTFLAGS_SEPARATOR}${remap}`
      : remap;
  } else if (Object.hasOwn(env, "RUSTFLAGS")) {
    const flags = env.RUSTFLAGS.split(" ")
      .map(trimRustWhitespace)
      .filter((flag) => flag.length > 0);
    if (flags.some((flag) => flag.includes(CARGO_RUSTFLAGS_SEPARATOR))) return env;
    env.CARGO_ENCODED_RUSTFLAGS = [...flags, cargoRootRemap(root)].join(CARGO_RUSTFLAGS_SEPARATOR);
  } else if (!implicitCargoRustflags(root, env)) {
    env.CARGO_ENCODED_RUSTFLAGS = cargoRootRemap(root);
  }
  return env;
}

function cargoRootRemap(root) {
  const lexicalRoot = resolve(root);
  if (containsControlCharacter(lexicalRoot)) {
    throw new Error("style Cargo root cannot contain control characters such as NUL or U+001F");
  }
  const compilationRoot = existsSync(lexicalRoot) ? realpathSync.native(lexicalRoot) : lexicalRoot;
  if (containsControlCharacter(compilationRoot)) {
    throw new Error("style Cargo root cannot contain control characters such as NUL or U+001F");
  }
  return `--remap-path-prefix=${compilationRoot}=/sytui`;
}

function trimRustWhitespace(value) {
  const characters = [...value];
  let start = 0;
  let end = characters.length;
  while (start < end && RUST_WHITESPACE.has(characters[start].codePointAt(0) ?? 0)) start += 1;
  while (end > start && RUST_WHITESPACE.has(characters[end - 1].codePointAt(0) ?? 0)) end -= 1;
  return characters.slice(start, end).join("");
}

function containsControlCharacter(value) {
  return [...value].some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint < 0x20 || (codePoint >= 0x7f && codePoint <= 0x9f);
  });
}

function implicitCargoRustflags(root, env) {
  if (
    Object.keys(env).some(
      (key) =>
        key === "CARGO_BUILD_RUSTFLAGS" ||
        (key.startsWith("CARGO_TARGET_") && key.endsWith("_RUSTFLAGS")),
    )
  ) {
    return true;
  }
  const lexicalRoot = resolve(root);
  const compilationRoot = existsSync(lexicalRoot) ? realpathSync.native(lexicalRoot) : lexicalRoot;
  const home = env.CARGO_HOME || homedir();
  if (!home) return true;
  const cargoHome = env.CARGO_HOME
    ? resolve(compilationRoot, home)
    : resolve(compilationRoot, home, ".cargo");
  if (
    [join(cargoHome, "config"), join(cargoHome, "config.toml")].some(existsSync) ||
    cargoConfigDirectories(lexicalRoot).some(existsSync)
  ) {
    return true;
  }
  return cargoConfigDirectories(compilationRoot).some(existsSync);
}

function cargoConfigDirectories(root) {
  const configurations = [];
  for (let directory = root; ; directory = dirname(directory)) {
    configurations.push(join(directory, ".cargo", "config"));
    configurations.push(join(directory, ".cargo", "config.toml"));
    const parent = dirname(directory);
    if (parent === directory) return configurations;
  }
}

function scannerArguments(sourceGlobs, ignoreGlobs, safelist, blocklist, sourceProfile) {
  if (![GENERIC_PROFILE, SELECTED_PROFILE].includes(sourceProfile))
    throw new Error("unknown style source profile");
  return [
    ...(sourceProfile === SELECTED_PROFILE ? ["--source-profile", sourceProfile] : []),
    ...sourceGlobs.flatMap((glob) => ["--source-glob", glob]),
    ...ignoreGlobs.flatMap((glob) => ["--ignore-glob", glob]),
    ...safelist.flatMap((entry) => ["--safelist", entry]),
    ...blocklist.flatMap((pattern) => ["--blocklist", pattern]),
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
  manifest = join(root, "packages/sytui-host-node/dist/style-bundle.manifest.json"),
  sourceMap = join(root, "packages/sytui-host-node/dist/style-bundle.map.json"),
  cacheDirectory,
  configPath,
  config,
  sourceGlobs,
  ignoreGlobs,
  safelist,
  blocklist,
  sourceProfile,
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
  const manifestPath = resolve(manifest);
  const sourceMapPath = resolve(sourceMap);
  if (new Set([outputPath, metadataPath, manifestPath, sourceMapPath]).size !== 4) {
    throw new Error("style bundle outputs must use distinct paths");
  }
  const inputs = resolveStyleInputs({
    root: repositoryRoot,
    config,
    configPath,
    sourceGlobs,
    ignoreGlobs,
    safelist,
    blocklist,
    sourceProfile,
  });
  const cacheRoot =
    cacheDirectory === undefined
      ? join(
          tmpdir(),
          "sytui-style-bundle",
          createHash("sha256").update(repositoryRoot).digest("hex"),
        )
      : resolve(cacheDirectory);
  let snapshot = scanSnapshot(repositoryRoot, inputs, scan);
  for (let attempt = 0; attempt < maxStabilityAttempts; attempt += 1) {
    const inputDigest = scanDigest(snapshot, inputs);
    const cached = readCache(cacheRoot, inputDigest, snapshot, inputs, repositoryRoot, validate);
    if (cached !== null) {
      writeOutputs(
        outputPath,
        metadataPath,
        manifestPath,
        sourceMapPath,
        cached.bytes,
        cached.metadata,
        snapshot,
      );
      return {
        rebuilt: false,
        inputDigest,
        manifestPath,
        sourceMapPath,
        ...cached.metadata,
      };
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
        ...inputs,
      });
      const bytes = readBoundedFile(artifactPath, MAX_STYLE_BUNDLE_BYTES, "style bundle");
      const rustMetadata = validate({
        root: repositoryRoot,
        artifact: artifactPath,
        metadata: rustMetadataPath,
      });
      const bundleMetadata = bundleMetadataFor(bytes, rustMetadata, inputDigest);
      const producedSnapshot = readScanManifest(scanPath, inputs.sourceProfile);
      const stableSnapshot = scanSnapshot(repositoryRoot, inputs, scan);
      if (
        scanDigest(producedSnapshot, inputs) !== inputDigest ||
        scanDigest(stableSnapshot, inputs) !== inputDigest
      ) {
        if (attempt + 1 === maxStabilityAttempts) {
          throw new Error("style bundle inputs changed during the build");
        }
        snapshot = stableSnapshot;
        continue;
      }
      publishCache(cacheRoot, inputDigest, bytes, bundleMetadata, snapshot, inputs);
      writeOutputs(
        outputPath,
        metadataPath,
        manifestPath,
        sourceMapPath,
        bytes,
        bundleMetadata,
        snapshot,
      );
      return {
        rebuilt: true,
        inputDigest,
        manifestPath,
        sourceMapPath,
        ...bundleMetadata,
      };
    } finally {
      rmSync(invocationDirectory, { force: true, recursive: true });
    }
  }
  throw new Error("style bundle build did not reach a stable input snapshot");
}

function resolveStyleInputs({
  root,
  config,
  configPath,
  sourceGlobs,
  ignoreGlobs,
  safelist,
  blocklist,
  sourceProfile,
}) {
  const directOverride = [sourceGlobs, ignoreGlobs, safelist, blocklist].some(
    (value) => value !== undefined,
  );
  const snapshot =
    configPath === undefined
      ? config === undefined && !directOverride && resolve(root) === ROOT
        ? readStyleConfig(join(ROOT, "style-bundle.config.json"))
        : config
      : readStyleConfig(resolve(root, configPath));
  if (snapshot !== undefined && !isRecord(snapshot)) {
    throw new Error("style bundle config must be a plain JSON object");
  }
  const sourceValue =
    sourceGlobs ??
    configValue(snapshot, "sourceGlobs") ??
    sourcePaths(configValue(snapshot, "sources")) ??
    sourcePaths(configValue(snapshot, "source")) ??
    sourcePaths(configValue(snapshot, "content"));
  const ignoreValue =
    ignoreGlobs ?? configValue(snapshot, "ignoreGlobs") ?? configValue(snapshot, "ignore");
  const safelistValue = safelist ?? configValue(snapshot, "safelist");
  const blocklistValue = blocklist ?? configValue(snapshot, "blocklist");
  const configuredIgnoreGlobs = normalizePatternList(ignoreValue, "ignore globs");
  const profile =
    sourceProfile !== undefined
      ? sourceProfile
      : isRecord(snapshot) && Object.hasOwn(snapshot, "sourceProfile")
        ? snapshot.sourceProfile
        : GENERIC_PROFILE;
  if (![GENERIC_PROFILE, SELECTED_PROFILE].includes(profile))
    throw new Error("unknown style source profile");
  return Object.freeze({
    sourceProfile: profile,
    sourceGlobs: normalizePatternList(sourceValue, "source globs"),
    ignoreGlobs: normalizePatternList(
      [...DEFAULT_IGNORE_GLOBS, ...configuredIgnoreGlobs],
      "ignore globs",
    ),
    safelist: normalizeSafelist(safelistValue),
    blocklist: normalizePatternList(blocklistValue, "blocklist"),
  });
}

function readStyleConfig(path) {
  const bytes = readBoundedFile(path, MAX_CONFIG_BYTES, "style bundle config");
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch (cause) {
    throw new Error("style bundle config is not valid JSON", { cause });
  }
}

function configValue(config, key) {
  return isRecord(config) ? config[key] : undefined;
}

function sourcePaths(value) {
  if (value === undefined) return undefined;
  if (typeof value === "string" || Array.isArray(value)) return value;
  if (!isRecord(value)) throw new Error("style bundle source config is invalid");
  const paths = value.paths ?? value.files;
  if (paths === undefined) throw new Error("style bundle source config has no paths");
  return paths;
}

function normalizePatternList(value, label) {
  if (value === undefined || value === null) return [];
  if (typeof value === "string") value = [value];
  if (!Array.isArray(value) || value.length > MAX_CONFIG_ENTRIES) {
    throw new Error(`${label} must be a bounded string list`);
  }
  return Object.freeze(
    value.map((entry, index) => {
      if (
        typeof entry !== "string" ||
        entry.length === 0 ||
        entry.length > MAX_CONFIG_ENTRY_BYTES
      ) {
        throw new Error(`${label}[${index}] is invalid`);
      }
      return entry.replaceAll("\\", "/").replace(/^\.\//u, "");
    }),
  );
}

function normalizeSafelist(value) {
  if (value === undefined || value === null) return [];
  if (typeof value === "string") value = [value];
  if (!Array.isArray(value) || value.length > MAX_CONFIG_ENTRIES) {
    throw new Error("safelist must be a bounded string list");
  }
  return Object.freeze(
    value.map((entry, index) => {
      if (typeof entry === "string") {
        if (entry.length === 0 || entry.length > MAX_CONFIG_ENTRY_BYTES)
          throw new Error(`safelist[${index}] is invalid`);
        return entry;
      }
      if (
        isRecord(entry) &&
        typeof entry.pattern === "string" &&
        entry.pattern.length > 0 &&
        entry.pattern.length <= MAX_CONFIG_ENTRY_BYTES &&
        (entry.flags === undefined || entry.flags === "") &&
        (entry.variants === undefined ||
          (Array.isArray(entry.variants) && entry.variants.length === 0))
      ) {
        return entry.pattern;
      }
      throw new Error(
        `safelist[${index}] must be a string or a literal pattern without regex flags/variants`,
      );
    }),
  );
}

function scanSnapshot(root, inputs, scan) {
  const directory = mkdtempSync(join(tmpdir(), "sytui-style-scan-"));
  const path = join(directory, "scan.json");
  try {
    const result = scan({ root, scanManifest: path, ...inputs });
    return normalizeScanManifest(
      result === undefined ? readJson(path, "style scan manifest") : result,
      inputs.sourceProfile,
    );
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
}

function normalizeScanManifest(value, sourceProfile) {
  if (sourceProfile === SELECTED_PROFILE)
    return normalizeSelectedScanManifest(
      value,
      normalizeCandidateRecords,
      normalizeDynamicSlots,
      normalizeDiagnosticRecords,
    );
  if (sourceProfile !== GENERIC_PROFILE) throw new Error("unknown style source profile");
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
  const candidateRecords = normalizeCandidateRecords(value.candidateRecords);
  const dynamicSlots = normalizeDynamicSlots(value.dynamicSlots);
  const diagnosticRecords = normalizeDiagnosticRecords(value.diagnosticRecords);
  return {
    format: value.format,
    version: value.version,
    inputIdentity: value.inputIdentity,
    dependencyIdentity: value.dependencyIdentity,
    files,
    candidates: value.candidates,
    diagnostics: value.diagnostics,
    candidateRecords,
    dynamicSlots,
    diagnosticRecords,
  };
}

function normalizeCandidateRecords(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_CONFIG_ENTRIES * 64) {
    throw new Error("style scan candidate records are invalid");
  }
  return value.map((candidate) => {
    if (
      !isRecord(candidate) ||
      typeof candidate.file !== "string" ||
      !Array.isArray(candidate.span) ||
      candidate.span.length !== 2 ||
      !safeCount(candidate.span[0]) ||
      !safeCount(candidate.span[1]) ||
      candidate.span[0] > candidate.span[1] ||
      typeof candidate.source !== "string" ||
      candidate.source.length > MAX_CONFIG_ENTRY_BYTES * 256 ||
      !["string", "text", "safelist"].includes(candidate.kind)
    ) {
      throw new Error("style scan candidate record is invalid");
    }
    return {
      file: candidate.file,
      span: [candidate.span[0], candidate.span[1]],
      source: candidate.source,
      kind: candidate.kind,
    };
  });
}

function normalizeDynamicSlots(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_CONFIG_ENTRIES * 64) {
    throw new Error("style scan dynamic slots are invalid");
  }
  return value.map((slot) => {
    if (
      !isRecord(slot) ||
      typeof slot.file !== "string" ||
      !Array.isArray(slot.span) ||
      slot.span.length !== 2 ||
      !safeCount(slot.span[0]) ||
      !safeCount(slot.span[1]) ||
      slot.span[0] > slot.span[1] ||
      typeof slot.source !== "string" ||
      slot.source.length > MAX_CONFIG_ENTRY_BYTES * 256
    ) {
      throw new Error("style scan dynamic slot is invalid");
    }
    return {
      file: slot.file,
      span: [slot.span[0], slot.span[1]],
      source: slot.source,
    };
  });
}

function normalizeDiagnosticRecords(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_CONFIG_ENTRIES * 4) {
    throw new Error("style scan diagnostic records are invalid");
  }
  return value.map((diagnostic) => {
    if (
      !isRecord(diagnostic) ||
      typeof diagnostic.kind !== "string" ||
      typeof diagnostic.message !== "string" ||
      diagnostic.message.length > MAX_CONFIG_ENTRY_BYTES * 4 ||
      (diagnostic.file !== undefined && typeof diagnostic.file !== "string") ||
      (diagnostic.span !== undefined &&
        (!Array.isArray(diagnostic.span) ||
          diagnostic.span.length !== 2 ||
          !safeCount(diagnostic.span[0]) ||
          !safeCount(diagnostic.span[1]) ||
          diagnostic.span[0] > diagnostic.span[1]))
    ) {
      throw new Error("style scan diagnostic record is invalid");
    }
    return {
      kind: diagnostic.kind,
      message: diagnostic.message,
      ...(diagnostic.file === undefined ? {} : { file: diagnostic.file }),
      ...(diagnostic.span === undefined ? {} : { span: [diagnostic.span[0], diagnostic.span[1]] }),
    };
  });
}

function scanDigest(snapshot, inputs) {
  return createHash("sha256")
    .update(JSON.stringify(snapshot))
    .update("\0inputs\0")
    .update(JSON.stringify(inputs))
    .digest("hex");
}

function readCache(cacheRoot, inputDigest, snapshot, inputs, root, validate) {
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
      JSON.stringify(metadata.inputs) !== JSON.stringify(inputs)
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

function publishCache(cacheRoot, inputDigest, bytes, metadata, snapshot, inputs) {
  mkdirSync(cacheRoot, { recursive: true });
  writeAtomic(join(cacheRoot, `style-bundle-${inputDigest}.bin`), bytes);
  writeAtomic(
    join(cacheRoot, `style-bundle-${inputDigest}.json`),
    `${JSON.stringify({
      cacheVersion: CACHE_VERSION,
      inputDigest,
      scanIdentity: snapshot.inputIdentity,
      snapshot,
      inputs,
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

function readScanManifest(path, sourceProfile) {
  return normalizeScanManifest(readJson(path, "style scan manifest"), sourceProfile);
}

function readJson(path, label) {
  const bytes = readBoundedFile(path, MAX_SCAN_MANIFEST_BYTES, label);
  try {
    const source = bytes.toString("utf8");
    const value = JSON.parse(source);
    if (isRecord(value) && value.format === "sytui.style-scan" && value.version === 3)
      assertUniqueJsonKeys(source);
    return value;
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

function writeOutputs(
  outputPath,
  metadataPath,
  manifestPath,
  sourceMapPath,
  bytes,
  metadata,
  snapshot,
) {
  writeAtomic(outputPath, bytes);
  writeAtomic(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`);
  writeAtomic(
    manifestPath,
    `${JSON.stringify(generatedManifest(metadata, snapshot, manifestPath, sourceMapPath))}\n`,
  );
  writeAtomic(sourceMapPath, `${JSON.stringify(generatedSourceMap(metadata, snapshot))}\n`);
}

function generatedManifest(metadata, snapshot, manifestPath, sourceMapPath) {
  const sourceRecords = compactSourceRecords(snapshot);
  return {
    format: "sytui.style-manifest",
    version: snapshot.version === 3 ? 3 : 1,
    ...selectedSnapshotFields(snapshot),
    revision: metadata.revision,
    bytes: metadata.bytes,
    sha256: metadata.sha256,
    inputDigest: metadata.inputDigest,
    bundleInputIdentity: metadata.bundleInputIdentity,
    scanIdentity: snapshot.inputIdentity,
    dependencyIdentity: snapshot.dependencyIdentity,
    files: snapshot.files,
    sources: sourceRecords.sources,
    candidates: sourceRecords.candidates,
    dynamicSlots: sourceRecords.dynamicSlots,
    ...(snapshot.version === 3 ? { constructedRecords: sourceRecords.constructedRecords } : {}),
    candidateCount: snapshot.candidates,
    dynamicSlotCount: snapshot.dynamicSlots.length,
    diagnostics: snapshot.diagnosticRecords,
    sourceMap: relative(dirname(manifestPath), sourceMapPath) || basename(sourceMapPath),
  };
}

function generatedSourceMap(metadata, snapshot) {
  const sourceRecords = compactSourceRecords(snapshot);
  return {
    format: "sytui.style-source-map",
    version: snapshot.version === 3 ? 3 : 1,
    ...selectedSnapshotFields(snapshot),
    revision: metadata.revision,
    inputDigest: metadata.inputDigest,
    bundleInputIdentity: metadata.bundleInputIdentity,
    scanIdentity: snapshot.inputIdentity,
    dependencyIdentity: snapshot.dependencyIdentity,
    sources: sourceRecords.sources,
    entries: sourceRecords.candidates,
    dynamicSlots: sourceRecords.dynamicSlots,
    ...(snapshot.version === 3 ? { constructedRecords: sourceRecords.constructedRecords } : {}),
  };
}

function compactSourceRecords(snapshot) {
  const sources = [
    ...new Set([
      ...snapshot.files.map((file) => file.path),
      ...snapshot.candidateRecords.map((candidate) => candidate.file),
      ...snapshot.dynamicSlots.map((slot) => slot.file),
    ]),
  ].toSorted(compareCanonicalStrings);
  const indexes = new Map(sources.map((source, index) => [source, index]));
  const sourceIndex = (file) => indexes.get(file);
  const candidates = snapshot.candidateRecords.map((candidate) => [
    sourceIndex(candidate.file),
    candidate.span[0],
    candidate.span[1],
    candidate.kind,
  ]);
  const dynamicSlots = snapshot.dynamicSlots.map((slot) => [
    sourceIndex(slot.file),
    slot.span[0],
    slot.span[1],
  ]);
  const constructedRecords = snapshot.constructedRecords?.map((record) => [
    sourceIndex(record.file),
    record.span[0],
    record.span[1],
  ]);
  return { sources, candidates, dynamicSlots, constructedRecords };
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

function compareCanonicalStrings(left, right) {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const difference = left.charCodeAt(index) - right.charCodeAt(index);
    if (difference !== 0) return difference;
  }
  return left.length - right.length;
}

function watchDirectories(root) {
  const directories = [];
  const pending = [{ path: root, depth: 0 }];
  while (pending.length > 0) {
    if (directories.length >= MAX_WATCH_DIRECTORIES) {
      return { directories, complete: false, reason: "watch directory limit exceeded" };
    }
    const entry = pending.shift();
    if (entry === undefined) break;
    directories.push(entry.path);
    let children;
    try {
      children = readdirSync(entry.path, { withFileTypes: true });
    } catch (cause) {
      return {
        directories,
        complete: false,
        reason: `could not read watch directory ${entry.path}: ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
      };
    }
    for (const child of children) {
      if (child.isDirectory() && !IGNORED_DIRECTORIES.has(child.name)) {
        if (entry.depth >= MAX_WATCH_DEPTH) {
          return {
            directories,
            complete: false,
            reason: `watch directory depth exceeds ${MAX_WATCH_DEPTH}`,
          };
        }
        pending.push({ path: join(entry.path, child.name), depth: entry.depth + 1 });
      }
    }
  }
  return { directories, complete: true, reason: undefined };
}

/** Watch bounded source directories with one debounced rebuild per burst. */
export function watchStyleBundle(options = {}) {
  const root = resolve(options.root ?? ROOT);
  const buildOptions = { ...options, root };
  const watchFactory = options.watchFactory ?? watch;
  let eventCount = 0;
  let timer;
  let closed = false;
  let building = false;
  const watchers = new Map();
  let coverageReason;

  const closeWatchers = () => {
    for (const watcher of watchers.values()) {
      try {
        watcher.close();
      } catch {
        // Closing a watcher is best effort after coverage has failed.
      }
    }
    watchers.clear();
  };

  const failClosed = (reason) => {
    coverageReason = reason;
    closed = true;
    if (timer !== undefined) clearTimeout(timer);
    closeWatchers();
  };

  const scheduleBuild = () => {
    if (closed || eventCount >= MAX_WATCH_EVENTS) return;
    eventCount += 1;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      eventCount = 0;
      if (building || closed) return;
      building = true;
      try {
        const coverage = watchDirectories(root);
        if (!coverage.complete) {
          failClosed(coverage.reason);
          return;
        }
        refreshWatchers(coverage);
        buildStyleBundle(buildOptions);
        const stableCoverage = watchDirectories(root);
        if (!stableCoverage.complete) {
          failClosed(stableCoverage.reason);
          return;
        }
        refreshWatchers(stableCoverage);
      } catch (error) {
        process.stderr.write(`style: ${error instanceof Error ? error.message : String(error)}\n`);
      } finally {
        building = false;
      }
    }, WATCH_DEBOUNCE_MS);
  };

  const onWatchEvent = () => {
    if (closed) return;
    const coverage = watchDirectories(root);
    if (!coverage.complete) {
      failClosed(coverage.reason);
      return;
    }
    try {
      refreshWatchers(coverage);
    } catch (error) {
      failClosed(error instanceof Error ? error.message : String(error));
      return;
    }
    scheduleBuild();
  };

  function refreshWatchers(coverage) {
    const desired = new Set(coverage.directories);
    for (const [directory, watcher] of watchers) {
      if (desired.has(directory)) continue;
      watcher.close();
      watchers.delete(directory);
    }
    for (const directory of coverage.directories) {
      if (watchers.has(directory)) continue;
      const watcher = watchFactory(directory, { persistent: true }, onWatchEvent);
      if (typeof watcher.on === "function") {
        watcher.on("error", (cause) => {
          failClosed(
            `watch failed for ${directory}: ${cause instanceof Error ? cause.message : String(cause)}`,
          );
        });
      }
      watchers.set(directory, watcher);
    }
  }

  const initialCoverage = watchDirectories(root);
  if (!initialCoverage.complete) {
    throw new Error(`style bundle watch coverage incomplete: ${initialCoverage.reason}`);
  }
  try {
    refreshWatchers(initialCoverage);
    buildStyleBundle(buildOptions);
    const stableCoverage = watchDirectories(root);
    if (!stableCoverage.complete) {
      throw new Error(`style bundle watch coverage incomplete: ${stableCoverage.reason}`);
    }
    refreshWatchers(stableCoverage);
  } catch (error) {
    closeWatchers();
    throw error;
  }
  return {
    close: () => {
      if (closed) return;
      closed = true;
      if (timer !== undefined) clearTimeout(timer);
      closeWatchers();
    },
    get directoryCount() {
      return watchers.size;
    },
    get coverageReason() {
      return coverageReason;
    },
  };
}

function parseArguments(argumentsList) {
  const options = {
    root: ROOT,
    output: join(ROOT, DEFAULT_OUTPUT),
    metadata: join(ROOT, DEFAULT_METADATA),
    manifest: join(ROOT, "packages/sytui-host-node/dist/style-bundle.manifest.json"),
    sourceMap: join(ROOT, "packages/sytui-host-node/dist/style-bundle.map.json"),
    sourceGlobs: undefined,
    ignoreGlobs: undefined,
    safelist: undefined,
    blocklist: undefined,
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
      argument !== "--manifest" &&
      argument !== "--source-map" &&
      argument !== "--config" &&
      argument !== "--source-glob" &&
      argument !== "--ignore-glob" &&
      argument !== "--safelist" &&
      argument !== "--blocklist"
    ) {
      throw new Error(`unknown style bundle option: ${argument}`);
    }
    const value = argumentsList[index + 1];
    if (value === undefined || value.startsWith("--"))
      throw new Error(`${argument} requires a value`);
    if (argument === "--source-glob") (options.sourceGlobs ??= []).push(value);
    else if (argument === "--ignore-glob") (options.ignoreGlobs ??= []).push(value);
    else if (argument === "--safelist") (options.safelist ??= []).push(value);
    else if (argument === "--blocklist") (options.blocklist ??= []).push(value);
    else if (argument === "--config") options.configPath = value;
    else if (argument === "--manifest") options.manifest = resolve(value);
    else if (argument === "--source-map") options.sourceMap = resolve(value);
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
