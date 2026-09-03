#!/usr/bin/env node

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_OUTPUT = "packages/sytui-host-node/dist/style-bundle.bin";
const DEFAULT_METADATA = "packages/sytui-host-node/dist/style-bundle.json";
const CACHE_VERSION = 1;
const HASH_OFFSET = 14_695_981_039_346_656_037n;
const HASH_PRIME = 1_099_511_628_211n;
const STYLE_SOURCE_EXTENSIONS = new Set([
  ".cjs",
  ".go",
  ".html",
  ".js",
  ".jsx",
  ".mjs",
  ".md",
  ".py",
  ".rs",
  ".text",
  ".ts",
  ".tsx",
  ".txt",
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

/**
 * Run the canonical Rust scanner/compiler and write one bundle to `output`.
 * Keeping this as a separate process means package consumers never need the
 * scanner or a source tree at runtime.
 */
export function runRustStyleBundle({ root, output, sourceGlobs = [], ignoreGlobs = [] }) {
  const scannerArguments = [
    ...sourceGlobs.flatMap((glob) => ["--source-glob", glob]),
    ...ignoreGlobs.flatMap((glob) => ["--ignore-glob", glob]),
  ];
  const result = spawnSync(
    "cargo",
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
      ...scannerArguments,
    ],
    { cwd: root, stdio: "inherit", shell: process.platform === "win32" },
  );
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0)
    throw new Error(`Rust style bundle build failed (${result.status ?? 1})`);
}

/**
 * Build the embedded bundle, reusing it when all scanner/compiler inputs are
 * unchanged. Cache state lives under the OS temporary directory, never in a
 * package or the source tree.
 */
export function buildStyleBundle({
  root = ROOT,
  output = join(root, DEFAULT_OUTPUT),
  metadata = join(root, DEFAULT_METADATA),
  cacheDirectory,
  sourceGlobs = [],
  ignoreGlobs = [],
  run = runRustStyleBundle,
} = {}) {
  const repositoryRoot = resolve(root);
  const outputPath = resolve(output);
  const metadataPath = resolve(metadata);
  const inputs = sourceInputs(repositoryRoot);
  const inputDigest = digestInputs(inputs, sourceGlobs, ignoreGlobs);
  const cacheRoot =
    cacheDirectory === undefined
      ? join(
          tmpdir(),
          "sytui-style-bundle",
          createHash("sha256").update(repositoryRoot).digest("hex"),
        )
      : resolve(cacheDirectory);
  const cacheArtifact = join(cacheRoot, "style-bundle.bin");
  const cacheMetadata = join(cacheRoot, "style-bundle.json");
  const cached = readCache(cacheMetadata, cacheArtifact, inputDigest);
  if (cached !== null) {
    writeOutputs(outputPath, metadataPath, cached.bytes, cached.metadata);
    return { rebuilt: false, inputDigest, ...cached.metadata };
  }

  mkdirSync(cacheRoot, { recursive: true });
  run({ root: repositoryRoot, output: cacheArtifact, sourceGlobs, ignoreGlobs });
  const bytes = readFileSync(cacheArtifact);
  const bundleMetadata = validateBundle(bytes, inputDigest);
  writeAtomic(
    cacheMetadata,
    `${JSON.stringify({ cacheVersion: CACHE_VERSION, inputs, sourceGlobs, ignoreGlobs, ...bundleMetadata })}\n`,
  );
  writeOutputs(outputPath, metadataPath, bytes, bundleMetadata);
  return { rebuilt: true, inputDigest, ...bundleMetadata };
}

function sourceInputs(root) {
  const values = [];
  visit(root, root, values);
  values.sort((left, right) => left.path.localeCompare(right.path));
  return values.map(({ path, bytes }) => ({
    path,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  }));
}

function visit(root, directory, values) {
  const entries = readdirSync(directory, { withFileTypes: true }).toSorted((left, right) =>
    left.name.localeCompare(right.name),
  );
  for (const entry of entries) {
    if (entry.isDirectory() && !IGNORED_DIRECTORIES.has(entry.name)) {
      visit(root, join(directory, entry.name), values);
      continue;
    }
    if (!entry.isFile()) continue;
    const path = join(directory, entry.name);
    const relativePath = relative(root, path).split(sep).join("/");
    if (!isBuildInput(relativePath)) continue;
    values.push({ path: relativePath, bytes: readFileSync(path) });
  }
}

function isBuildInput(path) {
  const extension = extname(path).toLowerCase();
  if (STYLE_SOURCE_EXTENSIONS.has(extension)) return true;
  if (path.startsWith("spec/sytui/") && extension === ".json") return true;
  return (
    path === "Cargo.lock" ||
    path === "Cargo.toml" ||
    path === "clippy.toml" ||
    path === "package-lock.json" ||
    path === "package.json" ||
    path === "release-toolchain.json" ||
    path === "rust-toolchain.toml" ||
    path === "rustfmt.toml"
  );
}

function digestInputs(inputs, sourceGlobs = [], ignoreGlobs = []) {
  const hash = createHash("sha256");
  for (const input of inputs)
    hash.update(input.path).update("\0").update(input.sha256).update("\0");
  for (const glob of sourceGlobs) hash.update("source\0").update(glob).update("\0");
  for (const glob of ignoreGlobs) hash.update("ignore\0").update(glob).update("\0");
  return hash.digest("hex");
}

function readCache(metadataPath, artifactPath, inputDigest) {
  if (!existsSync(metadataPath) || !existsSync(artifactPath)) return null;
  let metadata;
  try {
    metadata = JSON.parse(readFileSync(metadataPath, "utf8"));
  } catch {
    return null;
  }
  if (
    metadata === null ||
    typeof metadata !== "object" ||
    metadata.cacheVersion !== CACHE_VERSION ||
    !Array.isArray(metadata.inputs) ||
    !validGlobs(metadata.sourceGlobs) ||
    !validGlobs(metadata.ignoreGlobs) ||
    !metadata.inputs.every(
      (input) =>
        input !== null &&
        typeof input === "object" &&
        typeof input.path === "string" &&
        typeof input.sha256 === "string" &&
        /^[a-f0-9]{64}$/u.test(input.sha256),
    ) ||
    digestInputs(metadata.inputs, metadata.sourceGlobs, metadata.ignoreGlobs) !== inputDigest
  ) {
    return null;
  }
  try {
    const bytes = readFileSync(artifactPath);
    const bundleMetadata = validateBundle(bytes, inputDigest);
    return { bytes, metadata: bundleMetadata };
  } catch {
    return null;
  }
}

function validGlobs(value) {
  return Array.isArray(value) && value.every((glob) => typeof glob === "string");
}

function validateBundle(bytes, inputDigest) {
  if (bytes.byteLength < 12) throw new Error("generated style bundle is truncated");
  if (bytes.subarray(0, 4).toString("ascii") !== "SYTB") {
    throw new Error("generated style bundle has invalid magic");
  }
  const major = bytes.readUInt16LE(4);
  const minor = bytes.readUInt16LE(6);
  const payloadLength = bytes.byteLength - 8;
  let checksum = HASH_OFFSET;
  for (const byte of bytes.subarray(0, payloadLength)) {
    checksum = ((checksum ^ BigInt(byte)) * HASH_PRIME) & 0xffff_ffff_ffff_ffffn;
  }
  if (bytes.readBigUInt64LE(payloadLength) !== checksum) {
    throw new Error("generated style bundle checksum is invalid");
  }
  return {
    format: "sytui.style-bundle",
    revision: `${major}.${minor}`,
    bytes: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    inputDigest,
  };
}

function writeOutputs(outputPath, metadataPath, bytes, metadata) {
  writeAtomic(outputPath, bytes);
  writeAtomic(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`);
}

function writeAtomic(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, value);
  renameSync(temporary, path);
}

function parseArguments(argumentsList) {
  const options = {
    root: ROOT,
    output: join(ROOT, DEFAULT_OUTPUT),
    metadata: join(ROOT, DEFAULT_METADATA),
    sourceGlobs: [],
    ignoreGlobs: [],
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
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`${argument} requires a value`);
    }
    if (argument === "--source-glob") options.sourceGlobs.push(value);
    else if (argument === "--ignore-glob") options.ignoreGlobs.push(value);
    else options[argument.slice(2)] = resolve(value);
    index += 1;
  }
  return options;
}

function runCli() {
  const options = parseArguments(process.argv.slice(2));
  const build = () => {
    const result = buildStyleBundle(options);
    process.stdout.write(`style: ${result.rebuilt ? "rebuilt" : "reused"} ${result.revision}\n`);
  };
  build();
  if (!options.watch) return;
  let running = false;
  const interval = setInterval(() => {
    if (running) return;
    running = true;
    try {
      build();
    } catch (error) {
      process.stderr.write(`style: ${error instanceof Error ? error.message : String(error)}\n`);
    } finally {
      running = false;
    }
  }, 250);
  const stop = () => {
    clearInterval(interval);
  };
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
