import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { parseSync, Visitor } from "oxc-parser";
import {
  assertPackageInventory,
  assertRuntimeDependencyGraph,
  packageBuildOrder,
  packageEntries,
  publicExportSubpaths,
  publicExportTargets,
  readPackedArchiveEntries,
} from "../scripts/pack-smoke-support.mjs";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES_ROOT = resolve(PACKAGE_ROOT, "..");
const REPOSITORY_ROOT = resolve(PACKAGE_ROOT, "../..");
const CI_WORKFLOW = join(REPOSITORY_ROOT, ".github/workflows/ci.yml");
const LOCAL_CI_DOCKERFILE = join(REPOSITORY_ROOT, "scripts/local-ci-runner.Dockerfile");
const ROOT_MANIFEST = join(REPOSITORY_ROOT, "package.json");
const NATIVE_CONFIG = join(REPOSITORY_ROOT, "packages/sytui-host-node/native-artifacts.json");
const NATIVE_PROVENANCE_SCHEMA = join(
  REPOSITORY_ROOT,
  "packages/sytui-host-node/native-provenance-schema.json",
);
const PACKED_NATIVE_EXTRACTION = join(
  REPOSITORY_ROOT,
  "packages/sytui/scripts/pack-native-extraction.mjs",
);
const SPEC_MANIFEST = join(REPOSITORY_ROOT, "spec/sytui/manifest.json");
const NATIVE_SLICE_MANIFEST = join(REPOSITORY_ROOT, "spec/sytui/native-slice-manifest.json");
const NPM_COMMAND = process.platform === "win32" ? "npm.cmd" : "npm";
const TAR_COMMAND = process.platform === "win32" ? "tar.exe" : "tar";
const NODE_ENGINE = ">=22.22.1 <23";
const BUN_ENGINE = ">=1.3 <2";
const EXPECTED_BUN_ASSETS = Object.freeze({
  "linux/amd64": "bun-linux-x64-musl-baseline.zip",
  "linux/arm64": "bun-linux-aarch64-musl.zip",
});
const EXPECTED_BUN_SHA256 = Object.freeze({
  "linux/amd64": "56a7d6806cf155536c0178f0ea5fbd098e684fa509ebdb4fc0a7e19fb65382dc",
  "linux/arm64": "b98e0ad3625c5c00d1d5b5ff55605c7adddbfae151861e68ade57b2d3b8703bb",
});
const EXPECTED_PTY_APK_URL = Object.freeze({
  "linux/amd64":
    "https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/util-linux-misc-2.42.3-r1.apk",
  "linux/arm64":
    "https://dl-cdn.alpinelinux.org/alpine/v3.24/main/aarch64/util-linux-misc-2.42.3-r1.apk",
});
const EXPECTED_MUSL_MATRIX = Object.freeze([
  Object.freeze({
    cell: "linux-x64-musl",
    runtime: "node",
    dockerPlatform: "linux/amd64",
    dockerImage:
      "node:22.23.2-alpine3.24@sha256:76789712cd1ae89a1225eac9077010d68987a423588042dac30446f502f1858c",
    ptyApkUrl:
      "https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/util-linux-misc-2.42.3-r1.apk",
    ptyApkSha256: "8cba67c052d9932c61db6b32f3a6042b62cca642f16479ba066c59a5a97ffc55",
    bunAsset: "bun-linux-x64-musl-baseline.zip",
    bunSha256: "56a7d6806cf155536c0178f0ea5fbd098e684fa509ebdb4fc0a7e19fb65382dc",
  }),
  Object.freeze({
    cell: "linux-x64-musl",
    runtime: "bun",
    dockerPlatform: "linux/amd64",
    dockerImage:
      "node:22.23.2-alpine3.24@sha256:76789712cd1ae89a1225eac9077010d68987a423588042dac30446f502f1858c",
    ptyApkUrl:
      "https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/util-linux-misc-2.42.3-r1.apk",
    ptyApkSha256: "8cba67c052d9932c61db6b32f3a6042b62cca642f16479ba066c59a5a97ffc55",
    bunAsset: "bun-linux-x64-musl-baseline.zip",
    bunSha256: "56a7d6806cf155536c0178f0ea5fbd098e684fa509ebdb4fc0a7e19fb65382dc",
  }),
  Object.freeze({
    cell: "linux-arm64-musl",
    runtime: "node",
    dockerPlatform: "linux/arm64",
    dockerImage:
      "node:22.23.2-alpine3.24@sha256:1ef15d33d74602021f35ec64a4e72f4a21e2cfa68ebecd125fbe0c44af8f604a",
    ptyApkUrl:
      "https://dl-cdn.alpinelinux.org/alpine/v3.24/main/aarch64/util-linux-misc-2.42.3-r1.apk",
    ptyApkSha256: "b04d1b39317348f03872bcafb5f5662d0e3f957b44469bef70a688c8a54a7e71",
    bunAsset: "bun-linux-aarch64-musl.zip",
    bunSha256: "b98e0ad3625c5c00d1d5b5ff55605c7adddbfae151861e68ade57b2d3b8703bb",
  }),
  Object.freeze({
    cell: "linux-arm64-musl",
    runtime: "bun",
    dockerPlatform: "linux/arm64",
    dockerImage:
      "node:22.23.2-alpine3.24@sha256:1ef15d33d74602021f35ec64a4e72f4a21e2cfa68ebecd125fbe0c44af8f604a",
    ptyApkUrl:
      "https://dl-cdn.alpinelinux.org/alpine/v3.24/main/aarch64/util-linux-misc-2.42.3-r1.apk",
    ptyApkSha256: "b04d1b39317348f03872bcafb5f5662d0e3f957b44469bef70a688c8a54a7e71",
    bunAsset: "bun-linux-aarch64-musl.zip",
    bunSha256: "b98e0ad3625c5c00d1d5b5ff55605c7adddbfae151861e68ade57b2d3b8703bb",
  }),
]);
const EXPECTED_NATIVE_MATRIX = Object.freeze([
  Object.freeze({
    cell: "darwin-arm64",
    runner: "macos-14",
    target: "aarch64-apple-darwin",
    libc: null,
  }),
  Object.freeze({
    cell: "darwin-x64",
    runner: "macos-15-intel",
    target: "x86_64-apple-darwin",
    libc: null,
  }),
  Object.freeze({
    cell: "linux-arm64-gnu",
    runner: "ubuntu-24.04-arm",
    target: "aarch64-unknown-linux-gnu",
    libc: "gnu",
  }),
  Object.freeze({
    cell: "linux-x64-gnu",
    runner: "ubuntu-24.04",
    target: "x86_64-unknown-linux-gnu",
    libc: "gnu",
  }),
  Object.freeze({
    cell: "linux-arm64-musl",
    runner: "ubuntu-24.04-arm",
    target: "aarch64-unknown-linux-musl",
    libc: "musl",
  }),
  Object.freeze({
    cell: "linux-x64-musl",
    runner: "ubuntu-24.04",
    target: "x86_64-unknown-linux-musl",
    libc: "musl",
  }),
  Object.freeze({
    cell: "win32-arm64",
    runner: "windows-11-arm",
    target: "aarch64-pc-windows-msvc",
    libc: null,
  }),
  Object.freeze({
    cell: "win32-x64",
    runner: "windows-2025",
    target: "x86_64-pc-windows-msvc",
    libc: null,
  }),
]);
const EXPECTED_CROSS_PLATFORM_MATRIX = Object.freeze([
  Object.freeze({ cell: "darwin-arm64", runner: "macos-14", runtime: "node" }),
  Object.freeze({ cell: "darwin-arm64", runner: "macos-14", runtime: "bun" }),
  Object.freeze({ cell: "darwin-x64", runner: "macos-15-intel", runtime: "node" }),
  Object.freeze({ cell: "darwin-x64", runner: "macos-15-intel", runtime: "bun" }),
  Object.freeze({ cell: "linux-arm64-gnu", runner: "ubuntu-24.04-arm", runtime: "node" }),
  Object.freeze({ cell: "linux-arm64-gnu", runner: "ubuntu-24.04-arm", runtime: "bun" }),
  Object.freeze({ cell: "linux-x64-gnu", runner: "ubuntu-24.04", runtime: "node" }),
  Object.freeze({ cell: "linux-x64-gnu", runner: "ubuntu-24.04", runtime: "bun" }),
  Object.freeze({ cell: "win32-arm64", runner: "windows-11-arm", runtime: "node" }),
  Object.freeze({ cell: "win32-arm64", runner: "windows-11-arm", runtime: "bun" }),
  Object.freeze({ cell: "win32-x64", runner: "windows-2025", runtime: "node" }),
  Object.freeze({ cell: "win32-x64", runner: "windows-2025", runtime: "bun" }),
]);
const EXPECTED_PACKAGE_NAMES = Object.freeze([
  "sytui",
  "@sytui/controllers",
  "@sytui/core",
  "@sytui/extension-host",
  "@sytui/extension-sdk",
  "@sytui/host-node",
  "@sytui/jsx",
  "@sytui/primitives",
  "@sytui/spec",
  "@sytui/testing",
  "@sytui/ui",
]);
const EXPECTED_WORKSPACE_PACKAGE_NAMES = Object.freeze([...EXPECTED_PACKAGE_NAMES, "@sytui/react"]);
const EXPECTED_PACKAGE_ENGINES = Object.freeze(
  Object.fromEntries(
    EXPECTED_PACKAGE_NAMES.map((name) => [
      name,
      Object.freeze(
        name === "@sytui/host-node"
          ? { node: NODE_ENGINE, bun: BUN_ENGINE }
          : { node: NODE_ENGINE },
      ),
    ]),
  ),
);

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function packageManifests(packagesRoot = PACKAGES_ROOT) {
  const releaseNames = new Set(EXPECTED_PACKAGE_NAMES);
  const discovered = readdirSync(packagesRoot, { withFileTypes: true })
    .filter(
      (entry) => entry.isDirectory() && existsSync(join(packagesRoot, entry.name, "package.json")),
    )
    .map((entry) => ({
      directory: entry.name,
      manifest: readJson(join(packagesRoot, entry.name, "package.json")),
    }))
    .toSorted((left, right) => left.directory.localeCompare(right.directory));
  assert.deepEqual(
    discovered
      .map(({ manifest }) => manifest.name)
      .toSorted((left, right) => left.localeCompare(right)),
    EXPECTED_WORKSPACE_PACKAGE_NAMES.toSorted((left, right) => left.localeCompare(right)),
    "workspace package set must be canonical",
  );
  const react = discovered.find(({ manifest }) => manifest.name === "@sytui/react");
  assert.equal(react?.manifest.private, true, "@sytui/react must remain private staging");
  return discovered
    .filter(({ manifest }) => releaseNames.has(manifest.name))
    .map(({ manifest }) => manifest);
}

function workspaceManifests() {
  return ["packages", "examples"]
    .flatMap((root) =>
      readdirSync(join(REPOSITORY_ROOT, root), { withFileTypes: true })
        .filter(
          (entry) =>
            entry.isDirectory() &&
            existsSync(join(REPOSITORY_ROOT, root, entry.name, "package.json")),
        )
        .map((entry) => {
          const directory = join(REPOSITORY_ROOT, root, entry.name);
          return Object.freeze({
            directory,
            manifest: readJson(join(directory, "package.json")),
          });
        }),
    )
    .toSorted((left, right) => left.directory.localeCompare(right.directory));
}

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(?:js|mjs|ts|tsx)$/u.test(entry.name) ? [path] : [];
  });
}

function parserLanguage(path) {
  return path.endsWith(".tsx") ? "tsx" : path.endsWith(".ts") ? "ts" : "js";
}

function stringLiteralValue(node) {
  if (node?.type === "Literal" && typeof node.value === "string") return node.value;
  if (node?.type !== "TemplateLiteral" || node.expressions.length !== 0) return null;
  const quasi = node.quasis[0];
  return quasi?.value.cooked ?? quasi?.value.raw ?? null;
}

function sourcePackageImports(directory, packageNames, ignoredName) {
  const imports = new Set();
  const names = packageNames.toSorted((left, right) => right.length - left.length);
  const addImport = (specifier) => {
    if (typeof specifier !== "string") return;
    const packageName = names.find(
      (name) => specifier === name || specifier.startsWith(`${name}/`),
    );
    if (packageName !== undefined && packageName !== ignoredName) imports.add(packageName);
  };
  for (const path of sourceFiles(join(directory, "src"))) {
    const source = readFileSync(path, "utf8");
    const parsed = parseSync(path, source, {
      lang: parserLanguage(path),
      sourceType: "unambiguous",
    });
    for (const declaration of parsed.module.staticImports) {
      addImport(declaration.moduleRequest.value);
    }
    for (const declaration of parsed.module.staticExports) {
      for (const entry of declaration.entries) {
        const specifier = entry.moduleRequest?.value;
        if (specifier !== undefined) addImport(specifier);
      }
    }
    const visitor = new Visitor({
      ImportExpression(node) {
        addImport(stringLiteralValue(node.source));
      },
    });
    visitor.visit(parsed.program);
  }
  return imports;
}

function internalDependencyEntries(manifest) {
  return ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]
    .flatMap((field) => Object.entries(manifest[field] ?? {}))
    .filter(([dependency]) => EXPECTED_PACKAGE_NAMES.includes(dependency));
}

const LOCKFILE_WORKSPACE_FIELDS = Object.freeze([
  "name",
  "version",
  "license",
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
  "peerDependenciesMeta",
  "engines",
]);

function assertRuntimeDependencyDeclarations(entries) {
  const packageNames = [...entries.keys()];
  for (const [name, entry] of entries) {
    const imports = sourcePackageImports(entry.directory, packageNames, name);
    const declared = new Set(Object.keys(entry.manifest.dependencies || {}));
    for (const imported of imports) {
      assert.equal(
        declared.has(imported),
        true,
        `${name} imports ${imported} without a runtime dependency`,
      );
    }
    for (const dependency of declared) {
      assert.equal(
        imports.has(dependency),
        true,
        `${name} declares an unused runtime dependency ${dependency}`,
      );
    }
  }
}

function assertWorkspaceLockEntry(lockEntry, manifest, workspacePath) {
  for (const field of LOCKFILE_WORKSPACE_FIELDS) {
    if (field === "name" && lockEntry[field] === undefined) continue;
    assert.deepEqual(lockEntry[field] || {}, manifest[field] || {}, `${workspacePath} ${field}`);
  }
}

function assertWorkspaceManifestLockfile({
  rootManifest = readJson(ROOT_MANIFEST),
  lockfile = readJson(join(REPOSITORY_ROOT, "package-lock.json")),
  manifests = workspaceManifests(),
} = {}) {
  assert.equal(lockfile.lockfileVersion, 3);
  assert.deepEqual(lockfile.packages[""].workspaces, rootManifest.workspaces);
  assert.deepEqual(lockfile.packages[""].devDependencies, rootManifest.devDependencies);

  const names = manifests.map(({ manifest }) => manifest.name);
  assert.equal(new Set(names).size, names.length, "workspace package names must be unique");
  for (const { directory, manifest } of manifests) {
    const workspacePath = relative(REPOSITORY_ROOT, directory).split(sep).join("/");
    const lockEntry = lockfile.packages[workspacePath];
    assert.ok(lockEntry, `lockfile is missing ${workspacePath}`);
    assertWorkspaceLockEntry(lockEntry, manifest, workspacePath);
    const link = lockfile.packages[`node_modules/${manifest.name}`];
    assert.deepEqual(link, { resolved: workspacePath, link: true }, `${manifest.name} link`);
  }

  const workspaceNames = new Set(names);
  for (const path of Object.keys(lockfile.packages)) {
    if (!path.startsWith("node_modules/") || lockfile.packages[path]?.link !== true) continue;
    const name = path.slice("node_modules/".length);
    assert.equal(workspaceNames.has(name), true, `stale internal package link: ${name}`);
  }
}

function assertExportAndArchivePaths() {
  for (const manifest of packageManifests()) {
    const subpaths = publicExportSubpaths(manifest.exports);
    assert.equal(new Set(subpaths).size, subpaths.length, `${manifest.name} export subpaths`);
    const targets = publicExportTargets(manifest.exports);
    const targetPaths = targets.map(({ target }) => target);
    assert.equal(new Set(targetPaths).size, targetPaths.length, `${manifest.name} export targets`);
    for (const target of targetPaths) {
      assert.match(target, /^\.\//u, `${manifest.name} export target`);
      assert.doesNotMatch(target, /(?:^|\/)\.\.(?:\/|$)/u, `${manifest.name} export target`);
      assert.doesNotMatch(target, /\\/u, `${manifest.name} export target`);
    }
    assert.equal(
      new Set(manifest.files).size,
      manifest.files.length,
      `${manifest.name} files allowlist contains duplicate paths`,
    );
  }
}

function duplicateArchiveListing() {
  return readPackedArchiveEntries("unused.tgz", "@sytui/core", {}, (_command, args) =>
    args[0] === "-tf"
      ? "package/dist/index.js\npackage/dist/index.js\n"
      : "-rw-r--r-- user/group 1 2026-01-01 package/dist/index.js\n-rw-r--r-- user/group 1 2026-01-01 package/dist/index.js\n",
  );
}

function assertPackedGraph() {
  const entries = packageEntries();
  assertPackageInventory(EXPECTED_PACKAGE_NAMES, entries);
  assertRuntimeDependencyGraph(EXPECTED_PACKAGE_NAMES, entries);
  const buildOrder = packageBuildOrder(EXPECTED_PACKAGE_NAMES, entries);
  assert.equal(new Set(buildOrder).size, buildOrder.length, "package build order is duplicated");
  const positions = new Map(buildOrder.map((name, index) => [name, index]));
  for (const name of EXPECTED_PACKAGE_NAMES) {
    const position = positions.get(name);
    assert.notEqual(position, undefined);
    for (const dependency of Object.keys(entries.get(name)?.manifest.dependencies || {})) {
      const dependencyPosition = positions.get(dependency);
      assert.notEqual(dependencyPosition, undefined);
      assert.ok(dependencyPosition < position, `${dependency} must build before ${name}`);
    }
  }
  assert.throws(duplicateArchiveListing, /duplicate entry/u);
}

test("keeps the private package set on one release metadata contract", () => {
  const metadata = readJson(join(PACKAGE_ROOT, "release-metadata.json"));
  const manifests = packageManifests();

  assert.equal(metadata.schemaVersion, 1);
  assert.equal(metadata.currentChannel, "incubation-alpha");
  assert.deepEqual(metadata.packageSet.packageNames, EXPECTED_PACKAGE_NAMES);
  assert.equal(metadata.packageSet.version, "0.0.0");
  assert.equal(metadata.packageSet.private, true);
  assert.equal(metadata.packageSet.nodeEngine, NODE_ENGINE);
  assert.equal(metadata.packageSet.bunEngine, BUN_ENGINE);
  assert.equal(metadata.packageSet.internalDependencyPins, "exact");
  assert.deepEqual(
    manifests.map((manifest) => manifest.name),
    EXPECTED_PACKAGE_NAMES,
  );

  for (const manifest of manifests) {
    assert.equal(manifest.version, metadata.packageSet.version, manifest.name);
    assert.equal(manifest.private, metadata.packageSet.private, manifest.name);
    assert.deepEqual(manifest.engines, EXPECTED_PACKAGE_ENGINES[manifest.name], manifest.name);
    for (const [dependency, version] of internalDependencyEntries(manifest)) {
      assert.equal(version, metadata.packageSet.version, `${manifest.name} ${dependency}`);
    }
  }
});

test("keeps the facade export map on its canonical public roots", () => {
  const facade = packageManifests().find((manifest) => manifest.name === "sytui");

  assert.ok(facade);
  assert.deepEqual(Object.keys(facade.exports), [
    ".",
    "./starter",
    "./jsx-runtime",
    "./jsx-dev-runtime",
    "./ui",
    "./package.json",
  ]);
  assert.deepEqual(facade.exports["."], {
    types: "./dist/index.d.ts",
    import: "./dist/index.js",
  });
  assert.deepEqual(facade.exports["./ui"], {
    types: "./dist/ui.d.ts",
    import: "./dist/ui.js",
  });
});

test("documents the current incubation-alpha contract", () => {
  const metadata = readJson(join(PACKAGE_ROOT, "release-metadata.json"));
  const specManifest = readJson(SPEC_MANIFEST);

  assert.deepEqual(metadata.runtimeEvidence, {
    node: {
      versions: ["22.22.1", "22.23.2"],
      required: true,
      workflow: ".github/workflows/ci.yml",
      job: "unicode-contract",
    },
    bun: {
      versions: ["1.3.x"],
      required: true,
      workflow: ".github/workflows/ci.yml",
      job: "host-runtime",
    },
  });
  assert.deepEqual(metadata.contract, {
    id: specManifest.contractId,
    revision: specManifest.revision,
    manifest: "spec/sytui/manifest.json",
    manifestDigest: specManifest.manifestDigest,
    migrationKey: "contract-major-minor",
  });
  const nativeSliceManifest = readJson(NATIVE_SLICE_MANIFEST);
  assert.deepEqual(metadata.nativeContract, {
    id: nativeSliceManifest.contractId,
    revision: nativeSliceManifest.revision,
    specRevision: nativeSliceManifest.specRevision,
    protocolRevision: nativeSliceManifest.protocolRevision,
    manifest: "spec/sytui/native-slice-manifest.json",
    manifestDigest: nativeSliceManifest.manifestDigest,
    migrationKey: "contract-major-minor",
  });
  assert.equal(metadata.nativeContract.specRevision, metadata.contract.revision);
  const childVtSurfaceManifest = readJson(
    join(REPOSITORY_ROOT, "spec/sytui/child-vt-surface-manifest.json"),
  );
  assert.deepEqual(metadata.childVtSurfaceContract, {
    id: childVtSurfaceManifest.contractId,
    revision: childVtSurfaceManifest.revision,
    manifest: "spec/sytui/child-vt-surface-manifest.json",
    manifestDigest: childVtSurfaceManifest.manifestDigest,
    migrationKey: "contract-major-minor",
  });
  const tailwindContractManifest = readJson(
    join(REPOSITORY_ROOT, "spec/tailwind-compatibility-contract.json"),
  );
  assert.deepEqual(metadata.tailwindContract, {
    id: tailwindContractManifest.contractId,
    revision: tailwindContractManifest.revision,
    manifest: "spec/tailwind-compatibility-contract.json",
    manifestDigest: tailwindContractManifest.manifestDigest,
    migrationKey: "contract-major-minor",
  });
  assert.deepEqual(Object.keys(metadata.channels), ["incubation-alpha"]);
  assert.deepEqual(metadata.channels["incubation-alpha"], {
    version: "0.0.0",
    publication: "private-only",
    releaseAuthorization: "not-authorized",
    breakingChanges: "allowed-with-notice",
    deprecation: "document-before-removal",
    migration: "contract-major-minor",
  });
});

test("requires the declared Node evidence cell in standalone CI", () => {
  const workflow = readFileSync(CI_WORKFLOW, "utf8");
  const checkJob = workflowSection(workflow, "check", "docs");
  assert.match(checkJob, /node-version: "22\.22\.1"\s*$/mu);
  assert.match(
    checkJob,
    /- name: Run checks\n        run: \|\n          unset CARGO_INCREMENTAL CARGO_NET_OFFLINE CARGO_TERM_COLOR\n          npm run check/u,
  );
  assert.doesNotMatch(checkJob, /CARGO_(?:INCREMENTAL|TERM_COLOR):/u);

  const unicodeJob = workflowSection(workflow, "unicode-contract", "rust");
  assert.match(unicodeJob, /node-version: \["22\.22\.1", "22\.23\.2"\]/u);
  assert.match(unicodeJob, /node-version: \$\{\{ matrix\.node-version \}\}/u);
  assert.match(
    unicodeJob,
    /npm run build --workspace=@sytui\/spec\s+npm run build --workspace=@sytui\/core\s+npm run build --workspace=@sytui\/controllers/u,
  );
  assert.doesNotMatch(unicodeJob, /npm run build:typescript/u);
  assert.match(
    unicodeJob,
    /npm run test:fast --workspace=@sytui\/controllers -- test\/unicode-grapheme-contract\.test\.ts/u,
  );
});

test("pins the local CI runner to the minimum Unicode Node cell", () => {
  const minimumNodeVersion = NODE_ENGINE.match(/^>=(\d+\.\d+\.\d+) <\d+$/u)?.[1];
  assert.ok(minimumNodeVersion);

  const workflow = readFileSync(CI_WORKFLOW, "utf8");
  const unicodeJob = workflowSection(workflow, "unicode-contract", "rust");
  assert.ok(unicodeJob.includes(`node-version: ["${minimumNodeVersion}", "22.23.2"]`));

  const minimumNodePath = `/opt/hostedtoolcache/node/${minimumNodeVersion}`;
  const dockerfile = readFileSync(LOCAL_CI_DOCKERFILE, "utf8");
  assert.ok(dockerfile.includes(`RUN mkdir -p ${minimumNodePath}`));
  assert.ok(dockerfile.includes(`&& chown ubuntu:1000 ${minimumNodePath}`));
  assert.ok(!dockerfile.includes("/opt/hostedtoolcache/node/22.23.2"));
});

test("requires the aggregate gate to consume packed Node and Bun candidates", () => {
  const workflow = readFileSync(CI_WORKFLOW, "utf8");
  const rootManifest = readJson(ROOT_MANIFEST);
  const aggregateJob = workflowSection(
    workflow,
    "native-artifact-aggregate",
    "cross-platform-runtime",
  );
  assert.match(aggregateJob, /SYTUI_SOURCE_REVISION: \$\{\{ github\.sha \}\}/u);
  assert.match(aggregateJob, /run: npm run pack:aggregate-candidate/u);
  assert.match(aggregateJob, /run: npm run pack:aggregate-candidate:bun/u);
  assert.equal(
    rootManifest.scripts?.["pack:aggregate-candidate:bun"],
    "bun packages/sytui/scripts/pack-check.mjs --aggregate-candidate",
  );
  assert.doesNotMatch(workflow, /run: bun packages\/sytui\/scripts\/pack-check\.mjs/u);
});

test("keeps native artifact selection and uploads safe across job reruns", () => {
  const workflow = readFileSync(CI_WORKFLOW, "utf8");
  const nativeJob = workflowSection(workflow, "native-artifacts", "native-artifact-aggregate");
  const aggregateJob = workflowSection(
    workflow,
    "native-artifact-aggregate",
    "cross-platform-runtime",
  );
  const cellPattern = aggregateJob.match(/pattern: (sytui-native-\*)/u)?.[1];
  const aggregateName = aggregateJob.match(/name: (sytui-aggregate-native)/u)?.[1];

  assert.equal(cellPattern, "sytui-native-*");
  assert.equal(aggregateName, "sytui-aggregate-native");
  assert.equal(aggregateName.startsWith(cellPattern.slice(0, -1)), false);
  assert.match(
    nativeJob,
    /name: sytui-native-\$\{\{ matrix\.cell \}\}[\s\S]*?if-no-files-found: error\s+overwrite: true/u,
  );
  assert.match(
    aggregateJob,
    /name: sytui-aggregate-native\s+path: packages\/sytui-host-node\/dist\/native\s+if-no-files-found: error\s+overwrite: true/u,
  );
  assert.match(
    aggregateJob,
    /name: sytui-packaged-closure\s+path: dist\/packaged-closure\s+if-no-files-found: error\s+overwrite: true/u,
  );
});

test("covers every configured native cell with the immutable runtime matrix", () => {
  const workflow = readFileSync(CI_WORKFLOW, "utf8");
  const config = readJson(NATIVE_CONFIG);
  const provenanceSchema = readJson(NATIVE_PROVENANCE_SCHEMA);
  const nativeJob = workflowSection(workflow, "native-artifacts", "native-artifact-aggregate");
  const nativeEntries = workflowMatrixEntries(nativeJob);
  assert.deepEqual(nativeEntries.map(workflowNativeMatrixEntry), EXPECTED_NATIVE_MATRIX);
  assert.deepEqual(
    nativeEntries.map((entry) => workflowMatrixField(entry, "cell")),
    config.cells.map((cell) => cell.id),
  );
  assert.deepEqual(
    nativeEntries.map((entry) => workflowMatrixField(entry, "target")),
    config.cells.map((cell) => cell.target),
  );
  assert.match(nativeJob, /CARGO_BUILD_TARGET: \$\{\{ matrix\.target \}\}/u);
  assert.match(nativeJob, /SYTUI_NATIVE_CELL: \$\{\{ matrix\.cell \}\}/u);
  assert.match(nativeJob, /SYTUI_NATIVE_VERIFY_REPRODUCIBLE: "1"/u);
  assert.match(
    nativeJob,
    /run: \|\n          unset CARGO_INCREMENTAL CARGO_TERM_COLOR\n          npm run build/u,
  );
  assert.doesNotMatch(nativeJob, /apt-get install/u);
  assert.match(nativeJob, /docker pull "\$PRODUCER_IMAGE"/u);
  assert.match(
    nativeJob,
    /docker cp "\$CONTAINER_ID:\/usr\/local\/musl\/\." "\$SYTUI_MUSL_TOOLCHAIN_ROOT"/u,
  );
  for (const matrixEntry of nativeEntries.filter((candidate) => candidate.includes("libc: musl"))) {
    const target = workflowMatrixField(matrixEntry, "target");
    assert.equal(
      workflowMatrixField(matrixEntry, "producer_image"),
      provenanceSchema.build.cargo.targetConfigurations[target].producer.image,
    );
  }
  assert.doesNotMatch(nativeJob, /run: npm run pack:closure/u);
});

test("unsets Cargo variables before the native reproducible build", () => {
  const workflow = readFileSync(CI_WORKFLOW, "utf8");
  const nativeJob = workflowSection(workflow, "native-artifacts", "native-artifact-aggregate");
  const buildStart = nativeJob.indexOf(
    "\n      - name: Build native artifact and package closure\n",
  );
  assert.notEqual(buildStart, -1);
  const buildEnd = nativeJob.indexOf(
    "\n      - name: Smoke direct Cargo Python extension\n",
    buildStart,
  );
  assert.notEqual(buildEnd, -1);
  const gnuStepStart = nativeJob.indexOf(
    "\n      - name: Run GNU producer and GLIBC regressions\n",
    buildEnd,
  );
  assert.notEqual(gnuStepStart, -1);
  const buildStep = nativeJob.slice(buildStart, buildEnd);
  assert.match(buildStep, /\n        shell: bash\n/u);
  const runStart = buildStep.indexOf("\n        run: |\n");
  assert.notEqual(runStart, -1);
  const runScript = buildStep
    .slice(runStart + "\n        run: |\n".length)
    .split("\n")
    .map((line) => {
      assert.match(line, /^ {10}/u);
      return line.slice(10);
    })
    .join("\n");

  assert.match(runScript, /^unset CARGO_INCREMENTAL CARGO_TERM_COLOR\nnpm run build$/u);
  assert.doesNotMatch(buildStep, /^\s+CARGO_(?:INCREMENTAL|TERM_COLOR):/mu);

  const emptyEnvironment = {
    ...process.env,
    CARGO_INCREMENTAL: "",
    CARGO_TERM_COLOR: "",
  };
  const presenceProbe = 'printf \'%s\\n\' "${CARGO_INCREMENTAL+x}" "${CARGO_TERM_COLOR+x}"';
  const beforeUnset = execFileSync("sh", ["-eu", "-c", presenceProbe], {
    env: emptyEnvironment,
    encoding: "utf8",
  });
  assert.equal(beforeUnset, "x\nx\n");

  const afterUnset = execFileSync(
    "sh",
    ["-eu", "-c", runScript.replace("npm run build", presenceProbe)],
    { env: emptyEnvironment, encoding: "utf8" },
  );
  assert.equal(afterUnset, "\n\n");
});

test("runs Node and Bun against the same aggregate closure on every non-musl cell", () => {
  const workflow = readFileSync(CI_WORKFLOW, "utf8");
  const runtimeJob = workflowSection(workflow, "cross-platform-runtime", "musl-runtime");
  const entries = workflowMatrixEntries(runtimeJob);
  assert.deepEqual(
    entries.map((entry) => ({
      cell: workflowMatrixField(entry, "cell"),
      runner: workflowMatrixField(entry, "runner"),
      runtime: workflowMatrixField(entry, "runtime"),
    })),
    EXPECTED_CROSS_PLATFORM_MATRIX,
  );
  assert.deepEqual(
    entries.map((entry) => workflowMatrixField(entry, "cell")),
    EXPECTED_NATIVE_MATRIX.filter(({ cell }) => !cell.endsWith("-musl")).flatMap(({ cell }) => [
      cell,
      cell,
    ]),
  );
  assert.match(runtimeJob, /needs: native-artifact-aggregate/u);
  assert.match(runtimeJob, /name: sytui-aggregate-native/u);
  assert.match(runtimeJob, /name: sytui-packaged-closure/u);
  assert.match(runtimeJob, /SYTUI_SOURCE_REVISION: \$\{\{ github\.sha \}\}/u);
  assert.match(
    runtimeJob,
    /assertPackagedClosure\("dist\/packaged-closure", \{ expectedSourceRevision: process\.env\.SYTUI_SOURCE_REVISION \}\)/u,
  );
  assert.match(runtimeJob, /SYTUI_NATIVE_EXPECTED_CELL: \$\{\{ matrix\.cell \}\}/u);
  assert.match(runtimeJob, /if: matrix\.runtime == 'bun'/u);
  assert.match(runtimeJob, /bun-version: 1\.3\.14/u);
  assert.doesNotMatch(runtimeJob, /linux-(?:x64|arm64)-musl/u);
  assert.doesNotMatch(runtimeJob, /\b(?:npm|bun)\s+(?:pack|run\s+pack:closure)/u);
  assert.doesNotMatch(runtimeJob, /^\s+run:\s+.*\brun\s+build(?:\s|$)/mu);
});

test("does not rebuild or repack the downloaded closure in runtime jobs", () => {
  const workflow = readFileSync(CI_WORKFLOW, "utf8");
  for (const [job, nextJob] of [
    ["host-runtime", "native-artifacts"],
    ["cross-platform-runtime", "musl-runtime"],
    ["musl-runtime", undefined],
  ]) {
    const section = workflowSection(workflow, job, nextJob);
    assert.match(section, /needs: native-artifact-aggregate/u, job);
    assert.match(section, /name: sytui-aggregate-native/u, job);
    assert.match(section, /name: sytui-packaged-closure/u, job);
    assert.match(section, /SYTUI_SOURCE_REVISION: \$\{\{ github\.sha \}\}/u, job);
    assert.match(
      section,
      /assertPackagedClosure\("dist\/packaged-closure", \{ expectedSourceRevision: process\.env\.SYTUI_SOURCE_REVISION \}\)/u,
      job,
    );
    assert.doesNotMatch(
      section,
      /^\s+run:\s+(?:npm(?:\s+--prefix\s+\S+)?\s+run\s+(?:build\S*|pack:closure)|npm\s+pack\b)/mu,
      job,
    );
  }
});

test("executes Windows packed controls and ConPTY for both runtimes", () => {
  const workflow = readFileSync(CI_WORKFLOW, "utf8");
  const runtimeJob = workflowSection(workflow, "cross-platform-runtime", "musl-runtime");
  assert.match(
    runtimeJob,
    /- name: Run packed native failure controls\s+if: runner\.os == 'Windows'\s+run: npm --prefix examples\/sytui-pty-smoke run pack:install:\$\{\{ matrix\.runtime \}\}/u,
  );
  assert.match(
    runtimeJob,
    /- name: Run packed Windows ConPTY consumer smoke\s+if: runner\.os == 'Windows'\s+run: npm --prefix examples\/sytui-pty-smoke run pack:conpty:\$\{\{ matrix\.runtime \}\}/u,
  );
  assert.doesNotMatch(
    runtimeJob,
    /Run packed Windows ConPTY consumer smoke[\s\S]*?if: runner\.os != 'Windows'/u,
  );
  assert.match(runtimeJob, /SYTUI_PACKAGED_CLOSURE_DIR: dist\/packaged-closure/u);
  assert.match(runtimeJob, /Run packed showcase consumer smoke/u);
  assert.match(runtimeJob, /Run packed agent console consumer smoke/u);
});

test("binds packed native config and schema checks to archive-local copies", () => {
  const source = readFileSync(PACKED_NATIVE_EXTRACTION, "utf8");
  assert.match(
    source,
    /extractPackedFile\(tarball, "package\/native-artifacts\.json", configPath, environment\)/u,
  );
  assert.match(
    source,
    /extractPackedFile\(tarball, "package\/native-provenance-schema\.json", schemaPath, environment\)/u,
  );
  assert.match(source, /parseJson\(configPath, "native artifact config"\)/u);
  assert.match(source, /parseJson\(schemaPath, "native provenance schema"\)/u);
  assert.match(source, /assertPackagedSchema\(schema\)/u);
  assert.match(source, /assertPackagedConfig\(config, schema\)/u);
  assert.doesNotMatch(
    source,
    /readFileSync\(join\(REPOSITORY_ROOT, "packages\/sytui-host-node\/native-(?:artifacts|provenance-schema)\.json"/u,
  );
});

test("requires host runtime contracts to consume the verified packaged closure", () => {
  const workflow = readFileSync(CI_WORKFLOW, "utf8");
  const hostRuntime = workflow.match(/\n  host-runtime:\n[\s\S]*?(?=\n  native-artifacts:)/u)?.[0];
  assert.ok(hostRuntime, "host runtime job is missing");
  assert.match(hostRuntime, /SYTUI_PACKAGED_CLOSURE_DIR: dist\/packaged-closure/u);
  assert.match(hostRuntime, /SYTUI_SOURCE_REVISION: \$\{\{ github\.sha \}\}/u);
  assert.match(hostRuntime, /name: sytui-aggregate-native/u);
  assert.match(hostRuntime, /name: sytui-packaged-closure/u);
  assert.match(
    hostRuntime,
    /assertPackagedClosure\("dist\/packaged-closure", \{ expectedSourceRevision: process\.env\.SYTUI_SOURCE_REVISION \}\)/u,
  );
  assert.match(
    hostRuntime,
    /npm --prefix packages\/sytui-extension-host run pack:check:\$\{\{ matrix\.runtime \}\}/u,
  );
  assert.doesNotMatch(hostRuntime, /Build packed host closure/u);
  assert.doesNotMatch(hostRuntime, /npm --prefix packages\/sytui-host-node run build/u);
});

test("pins every musl runtime cell to immutable architecture-specific inputs", () => {
  const workflow = readFileSync(CI_WORKFLOW, "utf8");
  const muslJob = workflow.match(/\n  musl-runtime:\n[\s\S]*$/u)?.[0];
  assert.ok(muslJob, "musl runtime job is missing");
  const matrix = muslJob.match(/      matrix:\n        include:\n([\s\S]*?)    steps:/u)?.[1];
  assert.ok(matrix, "musl runtime matrix is missing");
  const entries = matrix
    .split(/(?=^          - cell:)/mu)
    .filter((entry) => entry.trim().length > 0);
  assert.deepEqual(
    entries.map((entry) => ({
      cell: workflowMatrixField(entry, "cell"),
      runtime: workflowMatrixField(entry, "runtime"),
      dockerPlatform: workflowMatrixField(entry, "docker_platform"),
      dockerImage: workflowMatrixField(entry, "docker_image"),
      ptyApkUrl: workflowMatrixField(entry, "pty_apk_url"),
      ptyApkSha256: workflowMatrixField(entry, "pty_apk_sha256"),
      bunAsset: workflowMatrixField(entry, "bun_asset"),
      bunSha256: workflowMatrixField(entry, "bun_sha256"),
    })),
    EXPECTED_MUSL_MATRIX,
  );

  for (const entry of EXPECTED_MUSL_MATRIX) {
    assert.match(entry.dockerImage, /^node:\d+\.\d+\.\d+-alpine\d+\.\d+@sha256:[0-9a-f]{64}$/u);
    assert.match(
      entry.ptyApkUrl,
      /^https:\/\/dl-cdn\.alpinelinux\.org\/alpine\/v3\.24\/main\/(?:x86_64|aarch64)\/util-linux-misc-2\.42\.3-r1\.apk$/u,
    );
    assert.equal(entry.ptyApkUrl, EXPECTED_PTY_APK_URL[entry.dockerPlatform]);
    assert.match(entry.ptyApkSha256, /^[0-9a-f]{64}$/u);
    assert.match(entry.bunSha256, /^[0-9a-f]{64}$/u);
    assert.equal(entry.bunAsset, EXPECTED_BUN_ASSETS[entry.dockerPlatform]);
    assert.equal(entry.bunSha256, EXPECTED_BUN_SHA256[entry.dockerPlatform]);
    assert.match(entry.bunAsset, /-musl(?:-baseline)?\.zip$/u);
    assert.doesNotMatch(entry.bunAsset, /^bun-linux-(?:x64-baseline|aarch64)\.zip$/u);
  }
  assert.match(muslJob, /--platform "\$\{\{ matrix\.docker_platform \}\}"/u);
  assert.match(muslJob, /"\$\{\{ matrix\.docker_image \}\}"/u);
  assert.match(muslJob, /sha256sum -c -/u);
  assert.match(
    muslJob,
    /https:\/\/github\.com\/oven-sh\/bun\/releases\/download\/bun-v1\.3\.14\//u,
  );
  assert.match(muslJob, /test "\$\(bun --version\)" = 1\.3\.14/u);
  assert.match(muslJob, /SYTUI_MUSL_PTY_APK_URL: \$\{\{ matrix\.pty_apk_url \}\}/u);
  assert.match(muslJob, /SYTUI_MUSL_PTY_APK_SHA256: \$\{\{ matrix\.pty_apk_sha256 \}\}/u);
  assert.match(muslJob, /-e SYTUI_MUSL_PTY_APK_URL/u);
  assert.match(muslJob, /-e SYTUI_MUSL_PTY_APK_SHA256/u);
  assertOrderedWorkflowSteps(muslJob, [
    "PTY_APK=/tmp/util-linux-misc.apk",
    'wget -q -O "$PTY_APK" "$SYTUI_MUSL_PTY_APK_URL"',
    'printf "%s  %s\\\\n" "$SYTUI_MUSL_PTY_APK_SHA256" "$PTY_APK" | sha256sum -c -',
    'tar -xzf "$PTY_APK" -O usr/bin/script > /usr/local/bin/script',
    "chmod 0755 /usr/local/bin/script",
    "test -x /usr/local/bin/script",
    "script -q -c true /dev/null",
  ]);
  assert.doesNotMatch(muslJob, /\bapk\s+(?:add|update|upgrade)\b/u);
  assert.doesNotMatch(muslJob, /\bnpm\s+(?:install\s+--global|i\s+-g)\b/u);
});

test("keeps musl architecture, libc, and packed provenance controls", () => {
  const workflow = readFileSync(CI_WORKFLOW, "utf8");
  const muslJob = workflow.match(/\n  musl-runtime:\n[\s\S]*$/u)?.[0];
  assert.ok(muslJob, "musl runtime job is missing");
  assert.match(muslJob, /test "\$\(uname -m\)" = x86_64/u);
  assert.match(muslJob, /test "\$\(uname -m\)" = aarch64/u);
  assert.match(muslJob, /ldd --version 2>&1 \| grep -qi musl/u);
  assert.match(muslJob, /glibcVersionRuntime !== undefined/u);
  assert.match(muslJob, /musl smoke unexpectedly reported a glibc runtime/u);
  assert.match(muslJob, /SYTUI_NATIVE_EXPECTED_CELL=\$\{\{ matrix\.cell \}\}/u);
  assert.match(muslJob, /-e SYTUI_SOURCE_REVISION/u);
  assert.match(muslJob, /! command -v git/u);
  assert.match(muslJob, /CLOSURE_CHECK_ROOT="\$\(mktemp -d\)"/u);
  assert.match(
    muslJob,
    /assertPackagedClosure\(\\"\$CLOSURE_CHECK_ROOT\/dist\/packaged-closure\\", \{ expectedSourceRevision: process\.env\.SYTUI_SOURCE_REVISION \}\)/u,
  );
  assert.match(muslJob, /--verify-aggregate/u);
  assert.match(
    muslJob,
    /assertPackagedClosure\("dist\/packaged-closure", \{ expectedSourceRevision: process\.env\.SYTUI_SOURCE_REVISION \}\)/u,
  );
  assert.match(muslJob, /runtime:smoke:\$SYTUI_MUSL_RUNTIME/u);
  assert.match(muslJob, /runtime:smoke:packed-slice:\$SYTUI_MUSL_RUNTIME/u);
  assert.match(muslJob, /pack:install:\$SYTUI_MUSL_RUNTIME/u);
  assert.match(muslJob, /SYTUI_PACKAGED_CLOSURE_DIR=\/workspace\/dist\/packaged-closure/u);
});

test("disables persisted checkout credentials for the aggregate release gate", () => {
  const workflow = readFileSync(CI_WORKFLOW, "utf8");
  const start = workflow.indexOf("\n  native-artifact-aggregate:\n");
  const end = workflow.indexOf("\n  cross-platform-runtime:\n", start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const aggregateJob = workflow.slice(start, end);
  assert.match(
    aggregateJob,
    /- name: Check out source\s+uses: actions\/checkout@[0-9a-f]{40}(?: # v4\.2\.2)?\s+with:\s+persist-credentials: false/u,
  );
});
test("scans executable imports without matching generated source text", () => {
  const directory = mkdtempSync(join(tmpdir(), "sytui-import-scan-"));
  try {
    const sourceDirectory = join(directory, "src");
    mkdirSync(sourceDirectory);
    writeFileSync(
      join(sourceDirectory, "fixture.ts"),
      [
        'const generatedStatic = `import { ignored } from "@sytui/testing"`;',
        'const generatedDynamic = "import(\\"@sytui/testing\\")";',
        'import { runtime } from "@sytui/core";',
        'const lazy = import("@sytui/controllers");',
        "void generatedStatic; void generatedDynamic; void runtime; void lazy;",
      ].join("\n"),
    );

    assert.deepEqual(
      sourcePackageImports(
        directory,
        ["@sytui/testing", "@sytui/core", "@sytui/controllers"],
        "fixture",
      ),
      new Set(["@sytui/core", "@sytui/controllers"]),
    );
    assert.throws(
      () =>
        assertRuntimeDependencyDeclarations(
          new Map([
            ["fixture", { directory, manifest: { name: "fixture", dependencies: {} } }],
            [
              "@sytui/controllers",
              { directory, manifest: { name: "@sytui/controllers", dependencies: {} } },
            ],
          ]),
        ),
      /fixture imports @sytui\/controllers without a runtime dependency/u,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
test("keeps runtime dependency declarations aligned with package source", () =>
  assertRuntimeDependencyDeclarations(packageEntries()));

test("keeps workspace manifests, lockfile entries, and package links synchronized", () =>
  assertWorkspaceManifestLockfile());

test("rejects a missing release package from the packed inventory", () => {
  const entries = packageEntries(EXPECTED_PACKAGE_NAMES);
  entries.delete("@sytui/core");
  entries.set("@sytui/unknown", { directory: "unused", manifest: { name: "@sytui/unknown" } });
  assert.throws(
    () => assertPackageInventory(EXPECTED_PACKAGE_NAMES, entries),
    /missing extraction package manifest for @sytui\/core/u,
  );
});

test("rejects an unknown workspace package link", () => {
  const lockfile = readJson(join(REPOSITORY_ROOT, "package-lock.json"));
  lockfile.packages["node_modules/@example/unknown"] = {
    resolved: "examples/sytui-showcase",
    link: true,
  };
  assert.throws(
    () => assertWorkspaceManifestLockfile({ lockfile }),
    /stale internal package link: @example\/unknown/u,
  );
});

test("rejects an unexpected package before deriving the release subset", () => {
  const directory = mkdtempSync(join(tmpdir(), "sytui-package-discovery-"));
  try {
    for (const name of EXPECTED_WORKSPACE_PACKAGE_NAMES) {
      const packageDirectory = join(directory, name.replace("@sytui/", "sytui-"));
      mkdirSync(packageDirectory);
      writeFileSync(
        join(packageDirectory, "package.json"),
        `${JSON.stringify({ name, private: name === "@sytui/react" })}\n`,
      );
    }
    const unexpectedDirectory = join(directory, "extra");
    mkdirSync(unexpectedDirectory);
    writeFileSync(
      join(unexpectedDirectory, "package.json"),
      `${JSON.stringify({ name: "@sytui/extra", private: true })}\n`,
    );
    assert.throws(() => packageManifests(directory), /workspace package set must be canonical/u);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("keeps public export and declared archive paths unique and safe", () =>
  assertExportAndArchivePaths());

test("runs the packed graph and rejects duplicate archive paths", () => assertPackedGraph());

test("preserves release metadata in the packed manifest without publishing it", () => {
  const workspace = mkdtempSync(join(tmpdir(), "sytui-metadata-pack-"));
  const cache = mkdtempSync(join(tmpdir(), "sytui-metadata-cache-"));
  try {
    const records = JSON.parse(
      execFileSync(
        NPM_COMMAND,
        [
          "pack",
          "--ignore-scripts",
          "--pack-destination",
          workspace,
          "--cache",
          cache,
          "--json",
          "--loglevel=error",
        ],
        {
          cwd: PACKAGE_ROOT,
          encoding: "utf8",
        },
      ),
    );
    const filename = records[0]?.filename;
    assert.equal(typeof filename, "string");
    const tarball = join(workspace, filename);
    const packedManifest = readJsonFromTar(tarball, "package/package.json");
    const sourceManifest = readJson(join(PACKAGE_ROOT, "package.json"));
    const packedFiles = listTar(tarball);

    assert.equal(packedManifest.private, true);
    assert.equal(packedManifest.version, "0.0.0");
    assert.deepEqual(packedManifest.engines, sourceManifest.engines);
    assert.equal(sourceManifest.files.includes("STABILITY.md"), true);
    assert.equal(packedFiles.includes("package/STABILITY.md"), true);
    for (const documentation of [
      "docs/api.md",
      "docs/product-guide.md",
      "docs/migration-guide.md",
      "docs/quickstart.md",
    ]) {
      assert.equal(
        packedFiles.includes(`package/${documentation}`),
        true,
        `packed package must include ${documentation}`,
      );
    }
    assert.equal(
      packedFiles.includes("package/release-metadata.json"),
      false,
      "repository-only release metadata must not be advertised as a package asset",
    );
  } finally {
    rmSync(workspace, { force: true, recursive: true });
    rmSync(cache, { force: true, recursive: true });
  }
});

function readJsonFromTar(tarball, path) {
  return JSON.parse(execFileSync(TAR_COMMAND, ["-xOf", tarball, path], { encoding: "utf8" }));
}

function listTar(tarball) {
  return execFileSync(TAR_COMMAND, ["-tf", tarball], { encoding: "utf8" })
    .split(/\r?\n/u)
    .filter(Boolean);
}

function workflowSection(workflow, job, nextJob) {
  const start = workflow.indexOf(`\n  ${job}:\n`);
  assert.notEqual(start, -1, `${job} job is missing`);
  const end =
    nextJob === undefined ? workflow.length : workflow.indexOf(`\n  ${nextJob}:\n`, start);
  assert.notEqual(end, -1, `${nextJob} job is missing after ${job}`);
  return workflow.slice(start, end);
}

function workflowMatrixEntries(section) {
  const matrix = section.match(/      matrix:\n        include:\n([\s\S]*?)    steps:/u)?.[1];
  assert.ok(matrix, "workflow matrix is missing");
  return matrix.split(/(?=^          - cell:)/mu).filter((entry) => entry.trim().length > 0);
}

function workflowMatrixField(entry, field) {
  const value = entry.match(new RegExp(`^\\s+(?:-\\s+)?${field}: (.+)$`, "mu"))?.[1];
  assert.equal(typeof value, "string", `musl matrix field is missing: ${field}`);
  return value;
}

function workflowOptionalMatrixField(entry, field) {
  return entry.match(new RegExp(`^\\s+(?:-\\s+)?${field}: (.+)$`, "mu"))?.[1];
}

function assertOrderedWorkflowSteps(workflow, steps) {
  let previous = -1;
  for (const step of steps) {
    const position = workflow.indexOf(step, previous + 1);
    assert.ok(position > previous, `workflow is missing ordered step: ${step}`);
    previous = position;
  }
}

function workflowNativeMatrixEntry(entry) {
  return {
    cell: workflowMatrixField(entry, "cell"),
    runner: workflowMatrixField(entry, "runner"),
    target: workflowMatrixField(entry, "target"),
    libc: workflowOptionalMatrixField(entry, "libc") ?? null,
  };
}
