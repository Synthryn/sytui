import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  assertNativeArtifactAttestation,
  createNativeArtifactAttestation,
  targetDescriptor,
} from "./native-provenance.mjs";

const SCRIPT_ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)));
const REPOSITORY_ROOT = resolve(SCRIPT_ROOT, "../../..");
const INVENTORY_PATH = join(
  REPOSITORY_ROOT,
  "packages/sytui-host-node/native-dependency-inventory.json",
);
const NOTICE_PATH = join(REPOSITORY_ROOT, "THIRD-PARTY-NOTICES");

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

test("native notices enumerate the locked Rust closure and license texts", () => {
  const inventory = readJson(INVENTORY_PATH);
  const notice = readFileSync(NOTICE_PATH, "utf8");
  assert.equal(inventory.packageName, "@sytui/host-node");
  assert.equal(inventory.crate, "sytui-napi");
  for (const name of ["napi", "vte", "unicode-segmentation", "unicode-width"]) {
    assert.ok(
      inventory.packages.some((entry) => entry.name === name),
      name,
    );
    assert.match(notice, new RegExp(`## ${name} `, "u"));
  }
  for (const license of ["Apache-2.0", "ISC", "MIT", "Unicode-3.0", "Unlicense"]) {
    assert.match(notice, new RegExp(`## ${license}`, "u"));
  }
  assert.doesNotMatch(notice, /\b(?:Pi|PyTUI)\b/u);
});

test("native artifact attestation rejects altered bytes and notice text", () => {
  const workspace = mkdtempSync(join(tmpdir(), "sytui-native-provenance-"));
  try {
    const inventory = readJson(INVENTORY_PATH);
    const artifactPath = join(workspace, "sytui-napi.node");
    const metadataPath = join(workspace, "provenance-attestation.json");
    const noticePath = join(workspace, "THIRD-PARTY-NOTICES");
    writeFileSync(artifactPath, Buffer.from("native artifact"));
    writeFileSync(noticePath, readFileSync(NOTICE_PATH));
    const target = targetDescriptor();
    createNativeArtifactAttestation({ artifactPath, metadataPath, inventory, target });
    assertNativeArtifactAttestation({
      artifactPath,
      metadataPath,
      inventory,
      noticePath,
      expectedTarget: target,
    });
    writeFileSync(artifactPath, Buffer.from("altered native artifact"));
    assert.throws(
      () =>
        assertNativeArtifactAttestation({
          artifactPath,
          metadataPath,
          inventory,
          noticePath,
          expectedTarget: target,
        }),
      /artifact bytes do not match attestation/u,
    );
    writeFileSync(artifactPath, Buffer.from("native artifact"));
    writeFileSync(noticePath, `${readFileSync(NOTICE_PATH, "utf8")}altered\n`);
    assert.throws(
      () =>
        assertNativeArtifactAttestation({
          artifactPath,
          metadataPath,
          inventory,
          noticePath,
          expectedTarget: target,
        }),
      /notice binding is stale/u,
    );
  } finally {
    rmSync(workspace, { force: true, recursive: true });
  }
});
