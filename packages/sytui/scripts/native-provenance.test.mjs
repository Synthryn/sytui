import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import {
  assertHermeticBuildEnvironment,
  copyAggregateArtifact,
  cleanSingleCellNativeOutputs,
  resolveAggregateInputFile,
} from "../../sytui-host-node/scripts/build-native.mjs";
import {
  assertNativeArtifactAttestation,
  assertNativeBuildInputsClean,
  assertNativeDependencyInventory,
  createNativeArtifactAttestation,
  nativeBuildInputPaths,
  sourceTreeSha256,
  targetDescriptor,
} from "./native-provenance.mjs";

const REPOSITORY_ROOT = resolve(import.meta.dirname, "../../..");
const HOST_ROOT = join(REPOSITORY_ROOT, "packages/sytui-host-node");
const INVENTORY_PATH = join(HOST_ROOT, "native-dependency-inventory.json");
const NOTICE_PATH = join(REPOSITORY_ROOT, "THIRD-PARTY-NOTICES");
const CONFIG = JSON.parse(readFileSync(join(HOST_ROOT, "native-artifacts.json"), "utf8"));

test("native builds reject artifact-affecting environment overrides", () => {
  assert.doesNotThrow(() =>
    assertHermeticBuildEnvironment({ ...process.env, CARGO_TARGET_DIR: "/tmp/sytui-target" }),
  );
  assert.throws(
    () => assertHermeticBuildEnvironment({ ...process.env, RUSTFLAGS: "-C opt-level=0" }),
    /RUSTFLAGS must be unset/u,
  );
  assert.throws(
    () =>
      assertHermeticBuildEnvironment({
        ...process.env,
        CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER: "cc",
      }),
    /CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER must be unset/u,
  );
});

test("native aggregate resolves and copies flat downloaded artifact contents", () => {
  const fixture = mkdtempSync(join(HOST_ROOT, "dist/native/provenance-aggregate-fixture-"));
  try {
    const input = join(fixture, "sytui-native-linux-x64-gnu");
    const artifact = join(input, "sytui-napi-linux-x64-gnu.node");
    const destination = join(fixture, "output", "sytui-napi-linux-x64-gnu.node");
    mkdirSync(input, { recursive: true });
    writeFileSync(artifact, "flat artifact");
    assert.equal(
      resolveAggregateInputFile(
        input,
        "dist/native/sytui-napi-linux-x64-gnu.node",
        "linux-x64-gnu artifact",
      ),
      artifact,
    );
    copyAggregateArtifact(
      input,
      "dist/native/sytui-napi-linux-x64-gnu.node",
      destination,
      "linux-x64-gnu artifact",
    );
    assert.deepEqual(readFileSync(destination), readFileSync(artifact));
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

test("native single-cell builds leave no stale compatibility or metadata residue", () => {
  const fixture = mkdtempSync(join(HOST_ROOT, "dist/native/provenance-compatibility-fixture-"));
  const compatibilityPath = join(fixture, "sytui-napi.node");
  const destination = join(fixture, "sytui-napi-linux-x64-gnu.node");
  const residue = [
    destination,
    `${destination}.provenance.json`,
    `${destination}.sha256`,
    compatibilityPath,
    `${compatibilityPath}.provenance.json`,
    `${compatibilityPath}.sha256`,
    join(fixture, "manifest.json"),
    join(fixture, "checksums.json"),
    join(fixture, "provenance.json"),
    join(fixture, "provenance-attestation.json"),
  ];
  try {
    for (const path of residue) writeFileSync(path, "stale native output");
    cleanSingleCellNativeOutputs(destination, compatibilityPath);
    for (const path of residue) assert.equal(existsSync(path), false, path);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

test("native notices enumerate the locked closure with exact per-crate files", () => {
  const inventory = JSON.parse(readFileSync(INVENTORY_PATH, "utf8"));
  const notice = readFileSync(NOTICE_PATH, "utf8");
  assert.equal(inventory.packageName, "@sytui/host-node");
  assert.equal(inventory.crate, "sytui-napi");
  for (const name of ["napi", "vte", "unicode-segmentation", "unicode-width"]) {
    const entry = inventory.packages.find((candidate) => candidate.name === name);
    assert.ok(entry, name);
    for (const file of entry.licenseFiles) {
      assert.match(notice, new RegExp(`#### ${file.path}`, "u"));
      assert.ok(notice.includes(file.text.trimEnd()), `${name}/${file.path}`);
    }
  }
  assert.doesNotMatch(notice, /\b(?:Pi|PyTUI)\b/u);
  assert.doesNotThrow(() => assertNativeDependencyInventory());
});

test("native source provenance covers workspace inputs and rejects an isolated source tamper", () => {
  const fixture = mkdtempSync(join(HOST_ROOT, "dist/native/provenance-source-fixture-"));
  try {
    const fixedInputs = [
      "packages/sytui-host-node/native-artifacts.json",
      "packages/sytui-host-node/native-dependency-inventory.json",
      "packages/sytui-host-node/native-license-sources.json",
      "packages/sytui-host-node/THIRD-PARTY-NOTICES",
      "packages/sytui-host-node/scripts/build-native.mjs",
      "packages/sytui/scripts/native-provenance.mjs",
      "spec/sytui/native-slice-manifest.json",
      "spec/sytui/manifest.json",
      "LICENSE",
      "THIRD-PARTY-NOTICES",
    ];
    const inputPaths = [
      ...nativeBuildInputPaths().map((path) => relative(REPOSITORY_ROOT, path)),
      ...fixedInputs,
    ];
    for (const inputPath of new Set(inputPaths)) {
      const sourcePath = join(REPOSITORY_ROOT, inputPath);
      if (!existsSync(sourcePath)) continue;
      const fixturePath = join(fixture, inputPath);
      mkdirSync(dirname(fixturePath), { recursive: true });
      cpSync(sourcePath, fixturePath, { recursive: true });
    }
    const sourcePath = join(fixture, "crates/sytui-napi/src/lib.rs");
    const original = readFileSync(sourcePath);
    const paths = nativeBuildInputPaths(fixture);
    assert.ok(paths.includes(sourcePath));
    execFileSync("git", ["init", "--quiet"], { cwd: fixture, stdio: "ignore" });
    execFileSync("git", ["add", "--all"], { cwd: fixture, stdio: "ignore" });
    execFileSync(
      "git",
      [
        "-c",
        "user.email=sytui-test@example.invalid",
        "-c",
        "user.name=SyTUI test fixture",
        "commit",
        "--quiet",
        "-m",
        "fixture",
      ],
      { cwd: fixture, stdio: "ignore" },
    );
    const originalDigest = sourceTreeSha256(fixture);
    assert.doesNotThrow(() => assertNativeBuildInputsClean({ root: fixture }));
    writeFileSync(sourcePath, Buffer.concat([original, Buffer.from("\n")]));
    assert.notEqual(sourceTreeSha256(fixture), originalDigest);
    assert.throws(() => assertNativeBuildInputsClean({ root: fixture }), /dirty or untracked/u);
    writeFileSync(sourcePath, original);
    assert.doesNotThrow(() => assertNativeBuildInputsClean({ root: fixture }));
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

test("native artifact attestation rejects altered bytes and notice text before packing", () => {
  const workspace = mkdtempSync(join(HOST_ROOT, "dist/native/provenance-test-"));
  try {
    const inventory = JSON.parse(readFileSync(INVENTORY_PATH, "utf8"));
    const target = targetDescriptor();
    const configuredCell = CONFIG.cells.find((candidate) => candidate.target === target.triple);
    assert.ok(configuredCell);
    const workspaceName = basename(workspace);
    const cell = {
      ...configuredCell,
      artifact: `dist/native/${workspaceName}/sytui-napi.node`,
      attestation: `dist/native/${workspaceName}/sytui-napi.node.provenance.json`,
    };
    const artifactPath = join(workspace, "sytui-napi.node");
    const metadataPath = join(workspace, "sytui-napi.node.provenance.json");
    const manifestPath = join(workspace, "manifest.json");
    const checksumsPath = join(workspace, "checksums.json");
    const provenancePath = join(workspace, "provenance.json");
    const noticePath = join(workspace, "THIRD-PARTY-NOTICES");
    const artifactBytes = Buffer.from("native artifact");
    const artifactRecord = {
      path: cell.artifact,
      sha256: "".padStart(64, "a"),
      bytes: artifactBytes.byteLength,
    };
    writeFileSync(artifactPath, artifactBytes);
    artifactRecord.sha256 = createHash("sha256").update(artifactBytes).digest("hex");
    writeFileSync(noticePath, readFileSync(NOTICE_PATH));
    writeFileSync(
      manifestPath,
      JSON.stringify({
        built: { cell: cell.id, target: cell.target, artifact: artifactRecord },
        artifacts: [
          {
            ...artifactRecord,
            cell: cell.id,
            artifact: cell.artifact,
            target: cell.target,
            available: true,
          },
        ],
      }),
    );
    writeFileSync(
      checksumsPath,
      JSON.stringify({
        artifacts: [artifactRecord],
        cells: [
          {
            ...artifactRecord,
            cell: cell.id,
            artifact: cell.artifact,
            target: cell.target,
            available: true,
          },
        ],
      }),
    );
    writeFileSync(
      provenancePath,
      JSON.stringify({
        cell: cell.id,
        target: cell.target,
        artifact: artifactRecord,
      }),
    );
    createNativeArtifactAttestation({
      artifactPath,
      metadataPath,
      manifestPath,
      checksumsPath,
      provenancePath,
      inventory,
      target,
      cell,
      noticePath,
    });
    const options = {
      artifactPath,
      artifactRelativePath: cell.artifact,
      metadataPath,
      manifestPath,
      checksumsPath,
      provenancePath,
      inventory,
      expectedTarget: target,
      expectedCell: cell,
      noticePath,
    };
    assertNativeArtifactAttestation(options);
    writeFileSync(artifactPath, Buffer.from("altered native artifact"));
    assert.throws(() => assertNativeArtifactAttestation(options), /artifact bytes do not match/u);
    writeFileSync(artifactPath, artifactBytes);
    writeFileSync(noticePath, `${readFileSync(NOTICE_PATH, "utf8")}altered\n`);
    assert.throws(() => assertNativeArtifactAttestation(options), /notice binding is stale/u);
  } finally {
    rmSync(workspace, { force: true, recursive: true });
  }
});
