import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import test from "node:test";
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

test("native source provenance covers workspace inputs and rejects a source tamper", () => {
  const sourcePath = join(REPOSITORY_ROOT, "crates/sytui-napi/src/lib.rs");
  const original = readFileSync(sourcePath);
  const paths = nativeBuildInputPaths();
  assert.ok(paths.includes(join(REPOSITORY_ROOT, "Cargo.toml")));
  assert.ok(paths.includes(sourcePath));
  const originalDigest = sourceTreeSha256();
  try {
    writeFileSync(sourcePath, Buffer.concat([original, Buffer.from("\n")]));
    assert.notEqual(sourceTreeSha256(), originalDigest);
    assert.throws(() => assertNativeBuildInputsClean(), /dirty or untracked/u);
  } finally {
    writeFileSync(sourcePath, original);
  }
  assert.doesNotThrow(() => assertNativeBuildInputsClean());
  assert.equal(sourceTreeSha256(), originalDigest);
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
