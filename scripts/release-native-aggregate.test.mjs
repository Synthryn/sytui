import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { assertNativeAggregateCandidate } from "./release-check.mjs";
import { writeAggregateCandidate, writeMinimalReleaseFixture } from "./release-check-fixture.mjs";

const ROOT = resolve(import.meta.dirname, "..");

void test("rejects stale aggregate checksum records and checksum files", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const outputDirectory = join(fixture, "packages/sytui-host-node/dist/native");
    const checksumsPath = join(outputDirectory, "checksums.json");
    const checksums = JSON.parse(readFileSync(checksumsPath, "utf8"));
    checksums.cells[0].sha256 = "b".repeat(64);
    writeFileSync(checksumsPath, `${JSON.stringify(checksums)}\n`);
    assert.throws(() => assertNativeAggregateCandidate(fixture), /checksum is stale/u);

    const config = JSON.parse(
      readFileSync(join(ROOT, "packages/sytui-host-node/native-artifacts.json"), "utf8"),
    );
    assert.equal(config.cells.length > 0, true);
    writeAggregateCandidate(fixture);
    const cell = config.cells[0];
    assert.ok(cell);
    const checksumPath = join(fixture, "packages/sytui-host-node", cell.artifact) + ".sha256";
    writeFileSync(checksumPath, "stale\n");
    assert.throws(() => assertNativeAggregateCandidate(fixture), /checksum file is stale/u);
  } finally {
    rmSync(fixture, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
  }
});

void test("rejects duplicate canonical artifact digests", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const packageRoot = join(fixture, "packages/sytui-host-node");
    const outputDirectory = join(packageRoot, "dist/native");
    const manifestPath = join(outputDirectory, "manifest.json");
    const checksumsPath = join(outputDirectory, "checksums.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const checksums = JSON.parse(readFileSync(checksumsPath, "utf8"));
    const first = manifest.artifacts[0];
    const second = manifest.artifacts[1];
    assert.ok(first);
    assert.ok(second);
    const firstBytes = readFileSync(join(packageRoot, first.artifact));
    const digest = createHash("sha256").update(firstBytes).digest("hex");
    writeFileSync(join(packageRoot, second.artifact), firstBytes);
    writeFileSync(
      `${join(packageRoot, second.artifact)}.sha256`,
      `${digest}  ${second.artifact}\n`,
    );
    second.sha256 = digest;
    second.bytes = firstBytes.byteLength;
    const checksum = checksums.cells[1];
    const checksumArtifact = checksums.artifacts[1];
    assert.ok(checksum);
    assert.ok(checksumArtifact);
    checksum.sha256 = digest;
    checksum.bytes = firstBytes.byteLength;
    checksumArtifact.sha256 = digest;
    checksumArtifact.bytes = firstBytes.byteLength;
    writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
    writeFileSync(checksumsPath, `${JSON.stringify(checksums)}\n`);
    assert.throws(() => assertNativeAggregateCandidate(fixture), /reuse an artifact digest/u);
  } finally {
    rmSync(fixture, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
  }
});

void test("binds cell attestations and compatibility attestation bytes", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const packageRoot = join(fixture, "packages/sytui-host-node");
    const outputDirectory = join(packageRoot, "dist/native");
    const firstCell = JSON.parse(readFileSync(join(outputDirectory, "manifest.json"), "utf8"))
      .cells[0];
    assert.ok(firstCell);
    const attestationPath = join(packageRoot, firstCell.attestation);
    const attestation = JSON.parse(readFileSync(attestationPath, "utf8"));
    attestation.target.arch = "x64";
    writeFileSync(attestationPath, `${JSON.stringify(attestation)}\n`);
    assert.throws(() => assertNativeAggregateCandidate(fixture), /attestation is stale/u);

    const correctedAttestation = {
      ...attestation,
      target: { ...attestation.target, arch: firstCell.arch },
    };
    writeFileSync(attestationPath, `${JSON.stringify(correctedAttestation)}\n`);
    const compatibilityPath = join(outputDirectory, "provenance-attestation.json");
    const compatibility = JSON.parse(readFileSync(compatibilityPath, "utf8"));
    writeFileSync(
      compatibilityPath,
      `${JSON.stringify(Object.fromEntries(Object.entries(compatibility).toReversed()))}\n`,
    );
    assert.throws(
      () => assertNativeAggregateCandidate(fixture),
      /compatibility attestation is not equal/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
  }
});

void test("rejects simultaneous forged cell provenance and attestation", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const packageRoot = join(fixture, "packages/sytui-host-node");
    const outputDirectory = join(packageRoot, "dist/native");
    const manifestPath = join(outputDirectory, "manifest.json");
    const provenancePath = join(outputDirectory, "provenance.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const provenance = JSON.parse(readFileSync(provenancePath, "utf8"));
    const first = manifest.artifacts[0];
    const firstProvenance = provenance.cells[0];
    assert.ok(first);
    assert.ok(firstProvenance);
    first.sha256 = "c".repeat(64);
    firstProvenance.input.artifact.sha256 = first.sha256;
    writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
    writeFileSync(provenancePath, `${JSON.stringify(provenance)}\n`);
    assert.throws(
      () => assertNativeAggregateCandidate(fixture),
      /checksum is stale|artifact bytes are not preserved/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
  }
});

void test("rejects an attested producer identity outside the pinned release cell", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const packageRoot = join(fixture, "packages/sytui-host-node");
    const manifest = JSON.parse(
      readFileSync(join(packageRoot, "dist/native/manifest.json"), "utf8"),
    );
    const cell = manifest.cells[0];
    assert.ok(cell);
    const attestationPath = join(packageRoot, cell.attestation);
    const attestation = JSON.parse(readFileSync(attestationPath, "utf8"));
    attestation.build.toolchain.cargoSha256 = "d".repeat(64);
    writeFileSync(attestationPath, `${JSON.stringify(attestation)}\n`);
    assert.throws(
      () => assertNativeAggregateCandidate(fixture),
      /producer toolchain does not match the pinned target/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
  }
});
