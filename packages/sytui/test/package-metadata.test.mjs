import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES_ROOT = resolve(PACKAGE_ROOT, "..");
const REPOSITORY_ROOT = resolve(PACKAGE_ROOT, "../..");
const CI_WORKFLOW = join(REPOSITORY_ROOT, ".github/workflows/ci.yml");
const ROOT_MANIFEST = join(REPOSITORY_ROOT, "package.json");
const SPEC_MANIFEST = join(REPOSITORY_ROOT, "spec/sytui/manifest.json");
const NATIVE_SLICE_MANIFEST = join(REPOSITORY_ROOT, "spec/sytui/native-slice-manifest.json");
const NPM_COMMAND = process.platform === "win32" ? "npm.cmd" : "npm";
const TAR_COMMAND = process.platform === "win32" ? "tar.exe" : "tar";
const NODE_ENGINE = ">=22 <25";
const BUN_ENGINE = ">=1.3 <2";
const EXPECTED_BUN_ASSETS = Object.freeze({
  "linux/amd64": "bun-linux-x64-musl-baseline.zip",
  "linux/arm64": "bun-linux-aarch64-musl.zip",
});
const EXPECTED_BUN_SHA256 = Object.freeze({
  "linux/amd64": "56a7d6806cf155536c0178f0ea5fbd098e684fa509ebdb4fc0a7e19fb65382dc",
  "linux/arm64": "b98e0ad3625c5c00d1d5b5ff55605c7adddbfae151861e68ade57b2d3b8703bb",
});
const EXPECTED_MUSL_MATRIX = Object.freeze([
  Object.freeze({
    cell: "linux-x64-musl",
    runtime: "node",
    dockerPlatform: "linux/amd64",
    dockerImage:
      "node:22.23.2-alpine3.24@sha256:76789712cd1ae89a1225eac9077010d68987a423588042dac30446f502f1858c",
    bunAsset: "bun-linux-x64-musl-baseline.zip",
    bunSha256: "56a7d6806cf155536c0178f0ea5fbd098e684fa509ebdb4fc0a7e19fb65382dc",
  }),
  Object.freeze({
    cell: "linux-x64-musl",
    runtime: "bun",
    dockerPlatform: "linux/amd64",
    dockerImage:
      "node:22.23.2-alpine3.24@sha256:76789712cd1ae89a1225eac9077010d68987a423588042dac30446f502f1858c",
    bunAsset: "bun-linux-x64-musl-baseline.zip",
    bunSha256: "56a7d6806cf155536c0178f0ea5fbd098e684fa509ebdb4fc0a7e19fb65382dc",
  }),
  Object.freeze({
    cell: "linux-arm64-musl",
    runtime: "node",
    dockerPlatform: "linux/arm64",
    dockerImage:
      "node:22.23.2-alpine3.24@sha256:1ef15d33d74602021f35ec64a4e72f4a21e2cfa68ebecd125fbe0c44af8f604a",
    bunAsset: "bun-linux-aarch64-musl.zip",
    bunSha256: "b98e0ad3625c5c00d1d5b5ff55605c7adddbfae151861e68ade57b2d3b8703bb",
  }),
  Object.freeze({
    cell: "linux-arm64-musl",
    runtime: "bun",
    dockerPlatform: "linux/arm64",
    dockerImage:
      "node:22.23.2-alpine3.24@sha256:1ef15d33d74602021f35ec64a4e72f4a21e2cfa68ebecd125fbe0c44af8f604a",
    bunAsset: "bun-linux-aarch64-musl.zip",
    bunSha256: "b98e0ad3625c5c00d1d5b5ff55605c7adddbfae151861e68ade57b2d3b8703bb",
  }),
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

function packageManifests() {
  return readdirSync(PACKAGES_ROOT, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        /^sytui(?:-|$)/u.test(entry.name) &&
        existsSync(join(PACKAGES_ROOT, entry.name, "package.json")),
    )
    .toSorted((left, right) => left.name.localeCompare(right.name))
    .map((entry) => readJson(join(PACKAGES_ROOT, entry.name, "package.json")));
}

function internalDependencyEntries(manifest) {
  return ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]
    .flatMap((field) => Object.entries(manifest[field] ?? {}))
    .filter(([dependency]) => EXPECTED_PACKAGE_NAMES.includes(dependency));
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
      versions: ["22.x"],
      required: true,
      workflow: ".github/workflows/ci.yml",
      job: "check",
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
  assert.match(workflow, /\n  check:\n/u);
  assert.match(workflow, /node-version: 22\s*$/mu);
  assert.match(workflow, /run: npm run check/u);
});

test("requires the aggregate gate to consume packed Node and Bun candidates", () => {
  const workflow = readFileSync(CI_WORKFLOW, "utf8");
  const rootManifest = readJson(ROOT_MANIFEST);
  assert.match(workflow, /\n  native-artifact-aggregate:\n/u);
  assert.match(workflow, /run: npm run pack:aggregate-candidate/u);
  assert.match(workflow, /run: npm run pack:aggregate-candidate:bun/u);
  assert.equal(
    rootManifest.scripts?.["pack:aggregate-candidate:bun"],
    "bun packages/sytui/scripts/pack-check.mjs --aggregate-candidate",
  );
  assert.doesNotMatch(workflow, /run: bun packages\/sytui\/scripts\/pack-check\.mjs/u);
});

test("requires host runtime contracts to consume the verified packaged closure", () => {
  const workflow = readFileSync(CI_WORKFLOW, "utf8");
  const hostRuntime = workflow.match(/\n  host-runtime:\n[\s\S]*?(?=\n  native-artifacts:)/u)?.[0];
  assert.ok(hostRuntime, "host runtime job is missing");
  assert.match(hostRuntime, /SYTUI_PACKAGED_CLOSURE_DIR: dist\/packaged-closure/u);
  assert.match(hostRuntime, /name: sytui-native-aggregate/u);
  assert.match(hostRuntime, /name: sytui-packaged-closure/u);
  assert.match(hostRuntime, /assertPackagedClosure\("dist\/packaged-closure"\)/u);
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
      bunAsset: workflowMatrixField(entry, "bun_asset"),
      bunSha256: workflowMatrixField(entry, "bun_sha256"),
    })),
    EXPECTED_MUSL_MATRIX,
  );

  for (const entry of EXPECTED_MUSL_MATRIX) {
    assert.match(entry.dockerImage, /^node:\d+\.\d+\.\d+-alpine\d+\.\d+@sha256:[0-9a-f]{64}$/u);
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
  assert.match(muslJob, /SYTUI_NATIVE_EXPECTED_CELL=\$\{\{ matrix\.cell \}\}/u);
  assert.match(muslJob, /--verify-aggregate/u);
  assert.match(muslJob, /assertPackagedClosure\("dist\/packaged-closure"\)/u);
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
    /- name: Check out source\s+uses: actions\/checkout@v4\s+with:\s+persist-credentials: false/u,
  );
});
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

function workflowMatrixField(entry, field) {
  const value = entry.match(new RegExp(`^\\s+(?:-\\s+)?${field}: (.+)$`, "mu"))?.[1];
  assert.equal(typeof value, "string", `musl matrix field is missing: ${field}`);
  return value;
}
