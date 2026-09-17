#!/usr/bin/env node

import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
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
import {
  archiveDigestRecord,
  assertPackagedClosure,
  packEntry,
  PACKAGED_CLOSURE_EXAMPLE_DIRECTORY,
  PACKAGED_CLOSURE_MANIFEST_DIGEST_NAME,
  PACKAGED_CLOSURE_MANIFEST_NAME,
  PACKAGED_CLOSURE_PACKAGE_DIRECTORY,
  PACKAGED_CLOSURE_SCHEMA_VERSION,
  resolveNpmInvocation,
  sourceRevision,
  writePackagedClosureManifest,
} from "./packaged-closure.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SUPPORTED_NODE_RANGE = "22.x";
const HELP = `Usage: npm run bundle:local -- <directory>

Materialize the built public SyTUI package closure into a new caller-owned directory.
The command is offline, does not build or publish packages, and requires a verified
native artifact plus the repository-source sytui-secure-publish helper.
`;

function supportedNodeVersion(version) {
  const major = Number.parseInt(String(version).split(".", 1)[0] ?? "", 10);
  return major === 22;
}

function assertSupportedNode(version) {
  if (supportedNodeVersion(version)) return;
  throw new Error(
    `local package bundle requires Node.js ${SUPPORTED_NODE_RANGE}; found ${String(version)}. ` +
      "Use Node.js 22 and run the command again.",
  );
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

function assertDestinationAbsent(path) {
  let metadata;
  try {
    metadata = lstatSync(path);
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  const kind = metadata.isSymbolicLink()
    ? "symlink"
    : metadata.isDirectory()
      ? "directory"
      : "file";
  throw new Error(`local package bundle output already exists as a ${kind}: ${path}`);
}

function existingAncestor(path) {
  let current = dirname(path);
  while (true) {
    try {
      return realpathSync(current);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      const parent = dirname(current);
      if (parent === current) throw error;
      current = parent;
    }
  }
}

function assertExternalOutput(root, output) {
  const repository = realpathSync(root);
  const parent = existingAncestor(output);
  const pathFromRepository = relative(repository, parent);
  if (
    pathFromRepository === "" ||
    (pathFromRepository !== ".." &&
      !pathFromRepository.startsWith(`..${sep}`) &&
      !isAbsolute(pathFromRepository))
  ) {
    throw new Error(`local package bundle output must be outside the checkout: ${output}`);
  }
}

function directoryIdentity(path) {
  let metadata;
  try {
    metadata = lstatSync(path, { bigint: true });
  } catch (error) {
    throw new Error(`local package bundle staging changed during publication: ${path}`, {
      cause: error,
    });
  }
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw new Error(`local package bundle staging changed during publication: ${path}`);
  }
  return Object.freeze({ device: metadata.dev, inode: metadata.ino });
}

function bundleInventory(root) {
  const entries = [];
  function visit(directory, prefix) {
    for (const entry of readdirSync(directory, { withFileTypes: true }).toSorted((left, right) =>
      left.name.localeCompare(right.name),
    )) {
      const relativePath = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        entries.push({ path: relativePath, kind: "directory" });
        visit(path, relativePath);
        continue;
      }
      if (!entry.isFile()) {
        throw new Error(`local package bundle staging contains an unsupported entry: ${path}`);
      }
      const bytes = readFileSync(path);
      entries.push({
        path: relativePath,
        kind: "file",
        bytes: bytes.byteLength,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      });
    }
  }
  visit(root, "");
  return Object.freeze({ entries: Object.freeze(entries) });
}

function securePublisherInvocation(root, platform = process.platform) {
  if (platform !== "darwin" && platform !== "linux") {
    throw new Error(
      "local package bundle secure publisher requires macOS or Linux; run the command on a supported host",
    );
  }
  const manifest = join(root, "crates", "sytui-secure-publish", "Cargo.toml");
  let metadata;
  try {
    metadata = lstatSync(manifest);
  } catch (error) {
    if (error?.code === "ENOENT") {
      throw new Error(
        "local package bundle requires the repository sytui-secure-publish manifest; " +
          "run from a complete SyTUI checkout and retry",
        { cause: error },
      );
    }
    throw error;
  }
  if (metadata.isSymbolicLink() || !metadata.isFile()) {
    throw new Error(`local package bundle helper manifest is not a regular file: ${manifest}`);
  }
  const repository = realpathSync(root);
  const resolved = realpathSync(manifest);
  if (resolved !== repository && !resolved.startsWith(`${repository}${sep}`)) {
    throw new Error(`local package bundle helper manifest escaped the repository: ${manifest}`);
  }
  return Object.freeze({
    command: platform === "win32" ? "cargo.exe" : "cargo",
    args: ["run", "--quiet", "--locked", "--offline", "--manifest-path", manifest, "--"],
  });
}

export function runSecurePublisher(
  staging,
  output,
  {
    root = ROOT,
    platform = process.platform,
    execute = runCommand,
    stagingParent = realpathSync(dirname(staging)),
    outputParent = realpathSync(dirname(output)),
    stagingIdentity = directoryIdentity(staging),
    outputParentIdentity = directoryIdentity(outputParent),
    inventory = bundleInventory(staging),
  } = {},
) {
  const invocation = securePublisherInvocation(root, platform);
  const options = {
    cwd: root,
    env: process.env,
    label: "running the locked repository secure publisher",
  };
  const stagingPath = join(stagingParent, basename(staging));
  const outputPath = join(outputParent, basename(output));
  const expectedIdentityArgs = [
    String(stagingIdentity.device),
    String(stagingIdentity.inode),
    String(outputParentIdentity.device),
    String(outputParentIdentity.inode),
  ];
  try {
    execute(
      invocation.command,
      [
        ...invocation.args,
        "publish",
        stagingPath,
        outputPath,
        ...expectedIdentityArgs,
        JSON.stringify(inventory),
      ],
      {
        ...options,
        label: "publishing the local bundle with retained descriptors",
      },
    );
    return Object.freeze({ stagingRetained: staging });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/offline|no matching package|failed to download|could not find/iu.test(message)) {
      throw new Error(
        "local package bundle secure publisher cache is unavailable; run `cargo fetch --locked` with network access, then retry; " +
          `staging retained at ${staging}`,
        { cause: error },
      );
    }
    throw new Error(`${message}; staging retained at ${staging}`, { cause: error });
  }
}

let activePublication = false;

export function publishBundle(
  staging,
  output,
  {
    publisher = runSecurePublisher,
    stagingParent = realpathSync(dirname(staging)),
    outputParent = realpathSync(dirname(output)),
    stagingIdentity = directoryIdentity(staging),
    outputParentIdentity = directoryIdentity(outputParent),
    inventory = bundleInventory(staging),
  } = {},
) {
  if (activePublication) {
    throw new Error("local package bundle publication is already running in this process");
  }
  activePublication = true;
  try {
    return publisher(staging, output, {
      stagingParent,
      outputParent,
      stagingIdentity,
      outputParentIdentity,
      inventory,
    });
  } finally {
    activePublication = false;
  }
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

function runLocalPackageBundleUnchecked({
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
  validateClosure = assertPackagedClosure,
  publish = publishBundle,
} = {}) {
  assertSupportedNode(nodeVersion);
  if (typeof outputDirectory !== "string" || outputDirectory.length === 0) {
    throw new Error("local package bundle requires one output directory");
  }
  const output = resolve(outputDirectory);
  assertExternalOutput(root, output);
  assertDestinationAbsent(output);
  mkdirSync(dirname(output), { recursive: true });
  const outputParent = realpathSync(dirname(output));
  const staging = mkdtempSync(join(dirname(output), `.${basename(output)}.tmp-`));
  const stagingIdentity = directoryIdentity(staging);
  const outputParentIdentity = directoryIdentity(outputParent);
  let cacheDirectory = mkdtempSync(join(tmpdir(), "sytui-local-bundle-npm-"));
  const packageOutput = join(staging, PACKAGED_CLOSURE_PACKAGE_DIRECTORY);
  const exampleOutput = join(staging, PACKAGED_CLOSURE_EXAMPLE_DIRECTORY);
  mkdirSync(packageOutput);
  mkdirSync(exampleOutput);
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
    assertVersionConsistency(names, entries);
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
      const archive = pack(entry, packageOutput, environment, npmInvocation);
      validateArchive(name, entry.manifest, archive, environment);
      return archiveDigestRecord(entry, archive, staging);
    });
    const revision = sourceRevisionReader(root);
    const manifest = {
      schemaVersion: PACKAGED_CLOSURE_SCHEMA_VERSION,
      sourceRevision: revision,
      packages: records,
      examples: [],
    };
    smoke(staging, records, { npm: npmInvocation, environment });
    writePackagedClosureManifest(staging, manifest);
    const expected = new Set([
      PACKAGED_CLOSURE_MANIFEST_NAME,
      PACKAGED_CLOSURE_MANIFEST_DIGEST_NAME,
      PACKAGED_CLOSURE_PACKAGE_DIRECTORY,
      PACKAGED_CLOSURE_EXAMPLE_DIRECTORY,
    ]);
    const actual = new Set(readdirSync(staging));
    if (actual.size !== expected.size || [...actual].some((entry) => !expected.has(entry))) {
      throw new Error("local package bundle output contains unexpected files");
    }
    const inventory = bundleInventory(staging);
    validateClosure(staging, { expectedSourceRevision: revision, expectedInventory: inventory });
    rmSync(cacheDirectory, { force: true, recursive: true });
    cacheDirectory = undefined;
    const publication = publish(staging, output, {
      stagingParent: outputParent,
      outputParent,
      stagingIdentity,
      outputParentIdentity,
      inventory,
    });
    return Object.freeze({
      directory: output,
      manifest: Object.freeze(manifest),
      stagingRetained: publication?.stagingRetained ?? staging,
    });
  } finally {
    if (cacheDirectory !== undefined) {
      rmSync(cacheDirectory, { force: true, recursive: true });
    }
  }
}

let activeBundle = false;

export function runLocalPackageBundle(options = {}) {
  if (activeBundle) {
    throw new Error("local package bundle is already running in this process");
  }
  activeBundle = true;
  try {
    return runLocalPackageBundleUnchecked(options);
  } finally {
    activeBundle = false;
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
        `sytui-local-bundle: ${String(bundle.manifest.packages.length)} packages in ${bundle.directory}; ` +
          `staging retained at ${bundle.stagingRetained}\n`,
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`sytui-local-bundle: ${message}\n`);
    process.exitCode = 1;
  }
}
