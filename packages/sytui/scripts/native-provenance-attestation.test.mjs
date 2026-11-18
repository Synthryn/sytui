import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import provenanceSchema from "../native-provenance-schema.json" with { type: "json" };
import { pinnedReleaseToolchainIdentity } from "../../../scripts/release/release-toolchain.mjs";
import {
  assertNativeArtifactAttestation,
  assertNativeBuildProvenanceDocument,
  createNativeArtifactAttestation,
  targetDescriptor,
} from "./native-provenance.mjs";
import {
  assertBoundProvenanceMutations,
  fixtureGlibc,
  fixtureWindowsLinker,
} from "./native-provenance-test-helpers.mjs";
import {
  REPOSITORY_ROOT,
  HOST_ROOT,
  INVENTORY_PATH,
  NOTICE_PATH,
  CONFIG,
  digestFileRecord,
  rebindBuildRecord,
  createCommittedSourceFixture,
} from "./native-provenance-test-support.mjs";

function assertAggregateProvenanceMutations({
  provenancePath,
  metadataPath,
  validMetadata,
  validProvenance,
  cell,
}) {
  writeFileSync(metadataPath, validMetadata);
  writeFileSync(provenancePath, validProvenance);
  const singleCell = JSON.parse(validProvenance);
  const attestation = JSON.parse(validMetadata);
  const alternateConfigCell =
    CONFIG.cells.find(
      (candidate) =>
        candidate.id !== cell.id &&
        provenanceSchema.build.cargo.gnuTargetConfigurations[candidate.target] !== undefined,
    ) ?? CONFIG.cells.find((candidate) => candidate.id !== cell.id);
  assert.ok(alternateConfigCell);
  const aggregateCell = {
    ...singleCell,
    input: {
      artifact: { ...singleCell.artifact },
      attestation: {
        path: cell.attestation,
        sha256: attestation.sha256,
        bytes: attestation.size,
      },
      artifactChecksum: {
        path: `${cell.artifact}.sha256`,
        sha256: "f".repeat(64),
        bytes: 1,
      },
      manifest: { ...attestation.buildRecords.manifest },
      checksums: { ...attestation.buildRecords.checksums },
      provenance: { ...attestation.buildRecords.provenance },
      compatibilityAttestation:
        cell.artifact === CONFIG.compatibilityArtifact
          ? {
              path: "dist/native/provenance-attestation.json",
              sha256: "f".repeat(64),
              bytes: 1,
            }
          : null,
    },
  };
  const alternateCell = JSON.parse(JSON.stringify(aggregateCell));
  alternateCell.cell = alternateConfigCell.id;
  alternateCell.target = alternateConfigCell.target;
  alternateCell.glibc = fixtureGlibc(provenanceSchema, alternateConfigCell.target);
  alternateCell.attestation = alternateConfigCell.attestation;
  alternateCell.artifact.path = alternateConfigCell.artifact;
  alternateCell.artifact.sha256 = "b".repeat(64);
  alternateCell.reproducibility.rebuild = { checked: true, sha256: "b".repeat(64) };
  alternateCell.build.target = alternateConfigCell.target;
  alternateCell.build.linker = fixtureWindowsLinker(provenanceSchema, alternateConfigCell.target);
  alternateCell.build.toolchain = provenanceSchema.producerToolchains[alternateConfigCell.target];
  alternateCell.build.cargoArgs = [...provenanceSchema.build.cargoArgs, alternateConfigCell.target];
  alternateCell.input.artifact.path = alternateConfigCell.artifact;
  alternateCell.input.artifact.sha256 = alternateCell.artifact.sha256;
  alternateCell.input.attestation.path = alternateConfigCell.attestation;
  alternateCell.input.artifactChecksum.path = `${alternateConfigCell.artifact}.sha256`;
  alternateCell.input.compatibilityAttestation =
    alternateConfigCell.artifact === CONFIG.compatibilityArtifact
      ? {
          path: "dist/native/provenance-attestation.json",
          sha256: "f".repeat(64),
          bytes: 1,
        }
      : null;
  const aggregate = {
    schemaVersion: singleCell.schemaVersion,
    packageName: singleCell.packageName,
    crate: singleCell.crate,
    runtimeAbi: singleCell.runtimeAbi,
    aggregate: true,
    cell: singleCell.cell,
    target: singleCell.target,
    profile: singleCell.profile,
    source: singleCell.source,
    toolchain: singleCell.toolchain,
    reproducibility: singleCell.reproducibility,
    notices: singleCell.notices,
    glibc: singleCell.glibc,
    artifact: singleCell.artifact,
    cells: [aggregateCell, alternateCell],
    symbol: singleCell.symbol,
    load: singleCell.load,
    install: singleCell.install,
  };
  assertNativeBuildProvenanceDocument(aggregate);
  const aggregateMutations = [
    {
      mutate: (value) => {
        value.runtimeAbi = "node-api-invalid";
      },
      error: /aggregate build metadata identity is invalid/u,
    },
    {
      mutate: (value) => {
        value.notices.files[0].path = "NOTICE";
      },
      error: /aggregate native build provenance notice paths are stale/u,
    },
    {
      mutate: (value) => {
        value.source.config.sha256 = "d".repeat(64);
      },
      error: /aggregate build metadata is stale/u,
    },
    {
      mutate: (value) => {
        value.reproducibility.sourceDateEpoch = "1";
      },
      error: /aggregate build metadata is stale/u,
    },
    {
      mutate: (value) => {
        value.cells[0].reproducibility.rebuild = { checked: true, sha256: "c".repeat(64) };
      },
      error: /does not match artifact/u,
    },
    {
      mutate: (value) => {
        value.cells[0].glibc = { family: "invalid", baseline: "0", maximumRequired: "0" };
      },
      error: /GLIBC ABI is invalid/u,
    },
    {
      mutate: (value) => {
        value.cells[0].source.config.sha256 = "e".repeat(64);
      },
      error: /aggregate build metadata is stale/u,
    },
    {
      mutate: (value) => {
        value.cells[1].source.config.sha256 = "e".repeat(64);
      },
      error: /build metadata source binding is stale/u,
    },
    {
      mutate: (value) => {
        value.cells[1].toolchain.rustc = "";
      },
      error: /build provenance toolchain is invalid/u,
    },
    {
      mutate: (value) => {
        value.cells[1].cell = "linux-x64-rogue";
      },
      error: /no config cell/u,
    },
  ];
  for (const { mutate, error } of aggregateMutations) {
    const mutated = JSON.parse(JSON.stringify(aggregate));
    mutate(mutated);
    assert.throws(() => assertNativeBuildProvenanceDocument(mutated), error);
  }
}

function assertSidecarMutations({
  assertFixtureAttestation,
  manifestPath,
  checksumsPath,
  provenancePath,
  metadataPath,
  validMetadata,
  validManifest,
  validChecksums,
}) {
  const mutatedManifest = JSON.parse(validManifest);
  mutatedManifest.artifacts[0].attestation = "dist/native/other.node.provenance.json";
  writeFileSync(manifestPath, JSON.stringify(mutatedManifest));
  const manifestBoundMetadata = JSON.parse(validMetadata);
  rebindBuildRecord(manifestBoundMetadata, "manifest", manifestPath);
  writeFileSync(metadataPath, JSON.stringify(manifestBoundMetadata));
  assert.throws(assertFixtureAttestation, /manifest cell record does not match attestation/u);
  writeFileSync(manifestPath, validManifest);
  writeFileSync(metadataPath, validMetadata);

  const mutatedChecksums = JSON.parse(validChecksums);
  mutatedChecksums.cells[0].attestation = "dist/native/other.node.provenance.json";
  writeFileSync(checksumsPath, JSON.stringify(mutatedChecksums));
  const checksumsBoundMetadata = JSON.parse(validMetadata);
  rebindBuildRecord(checksumsBoundMetadata, "checksums", checksumsPath);
  writeFileSync(metadataPath, JSON.stringify(checksumsBoundMetadata));
  assert.throws(assertFixtureAttestation, /checksums cell record does not match attestation/u);
  writeFileSync(checksumsPath, validChecksums);
  writeFileSync(metadataPath, validMetadata);

  const corruptedMetadata = JSON.parse(validMetadata);
  corruptedMetadata.buildRecords.provenance.sha256 = "b".repeat(64);
  writeFileSync(metadataPath, JSON.stringify(corruptedMetadata));
  assert.throws(assertFixtureAttestation, /build record digests are stale/u);
  writeFileSync(metadataPath, validMetadata);
  const validProvenance = readFileSync(provenancePath, "utf8");
  const corruptedProvenance = JSON.parse(validProvenance);
  corruptedProvenance.symbol.symbol = "wrong-symbol";
  writeFileSync(provenancePath, JSON.stringify(corruptedProvenance));
  const corruptedProvenanceBytes = readFileSync(provenancePath);
  const corruptedProvenanceDigest = createHash("sha256")
    .update(corruptedProvenanceBytes)
    .digest("hex");
  const provenanceBoundMetadata = JSON.parse(validMetadata);
  provenanceBoundMetadata.nativeBuildProvenanceSha256 = corruptedProvenanceDigest;
  provenanceBoundMetadata.buildRecords.provenance.sha256 = corruptedProvenanceDigest;
  provenanceBoundMetadata.buildRecords.provenance.bytes = corruptedProvenanceBytes.byteLength;
  writeFileSync(metadataPath, JSON.stringify(provenanceBoundMetadata));
  assert.throws(assertFixtureAttestation, /symbol is invalid/u);
  writeFileSync(metadataPath, validMetadata);
  writeFileSync(provenancePath, validProvenance);
}

test("native artifact attestation binds Cargo jobs and rejects altered bytes and notice text", () => {
  const fixture = createCommittedSourceFixture("sytui-provenance-attestation-fixture");
  const fixtureHostRoot = join(fixture, "packages/sytui");
  const nativeDistRoot = join(fixtureHostRoot, "dist/native");
  mkdirSync(nativeDistRoot, { recursive: true });
  try {
    const inventory = JSON.parse(readFileSync(INVENTORY_PATH, "utf8"));
    const target = targetDescriptor();
    const configuredCell = CONFIG.cells.find((candidate) => candidate.target === target.triple);
    assert.ok(configuredCell);
    const cell = configuredCell;
    const artifactPath = join(fixtureHostRoot, cell.artifact);
    const metadataPath = join(fixtureHostRoot, cell.attestation);
    const manifestPath = join(nativeDistRoot, "manifest.json");
    const checksumsPath = join(nativeDistRoot, "checksums.json");
    const provenancePath = join(nativeDistRoot, "provenance.json");
    const noticePath = join(fixture, "THIRD-PARTY-NOTICES");
    const artifactBytes = Buffer.from("native artifact");
    const artifactRecord = {
      path: cell.artifact,
      sha256: "".padStart(64, "a"),
      bytes: artifactBytes.byteLength,
    };
    writeFileSync(artifactPath, artifactBytes);
    artifactRecord.sha256 = createHash("sha256").update(artifactBytes).digest("hex");
    writeFileSync(noticePath, readFileSync(NOTICE_PATH));
    const provenanceBuild = {
      producer: "packages/sytui/scripts/build-native.mjs",
      profile: "release",
      sourceDateEpoch: "0",
      incremental: false,
      target: target.triple,
      cargoPackage: "sytui-napi",
      cargoArgs: [...provenanceSchema.build.cargoArgs, target.triple, "--jobs", "1"],
      cargo: { ...provenanceSchema.build.cargo },
      toolchain: pinnedReleaseToolchainIdentity(fixture, target.triple),
      linker: fixtureWindowsLinker(provenanceSchema, target.triple),
    };
    writeFileSync(
      manifestPath,
      JSON.stringify({
        built: { cell: cell.id, target: cell.target, artifact: artifactRecord },
        artifacts: [
          {
            cell: cell.id,
            target: cell.target,
            artifact: cell.artifact,
            attestation: cell.attestation,
            sha256: artifactRecord.sha256,
            bytes: artifactRecord.bytes,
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
            cell: cell.id,
            target: cell.target,
            artifact: cell.artifact,
            attestation: cell.attestation,
            sha256: artifactRecord.sha256,
            bytes: artifactRecord.bytes,
            available: true,
          },
        ],
      }),
    );
    writeFileSync(
      provenancePath,
      JSON.stringify({
        schemaVersion: provenanceSchema.buildProvenanceSchemaVersion,
        packageName: "sytui",
        crate: "sytui-napi",
        runtimeAbi: "node-api-4",
        cell: cell.id,
        target: cell.target,
        profile: "release",
        attestation: cell.attestation,
        source: {
          config: digestFileRecord(
            join(HOST_ROOT, "native-artifacts.json"),
            "packages/sytui/native-artifacts.json",
          ),
          cargoLock: digestFileRecord(join(REPOSITORY_ROOT, "Cargo.lock"), "Cargo.lock"),
        },
        toolchain: { rustc: null },
        reproducibility: {
          sourceDateEpoch: "0",
          incremental: false,
          pathRemapPrefix: "/sytui",
          rebuild: { checked: false, sha256: null },
        },
        notices: {
          required: true,
          files: [
            digestFileRecord(join(REPOSITORY_ROOT, "LICENSE"), "LICENSE"),
            digestFileRecord(NOTICE_PATH, "THIRD-PARTY-NOTICES"),
          ],
        },
        glibc: fixtureGlibc(provenanceSchema, target.triple),
        artifact: artifactRecord,
        symbol: { tool: "fixture", symbol: "napi_register_module_v1" },
        load: { performed: false, reason: "fixture" },
        build: provenanceBuild,
        install: CONFIG.install,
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
      buildInputRoot: fixture,
      buildInputs: provenanceBuild,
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
      buildInputRoot: fixture,
    };
    const assertFixtureAttestation = () => assertNativeArtifactAttestation(options);
    assertFixtureAttestation();
    const validMetadata = readFileSync(metadataPath, "utf8");
    const validManifest = readFileSync(manifestPath, "utf8");
    const validChecksums = readFileSync(checksumsPath, "utf8");
    const validProvenance = readFileSync(provenancePath, "utf8");
    assertSidecarMutations({
      assertFixtureAttestation,
      manifestPath,
      checksumsPath,
      provenancePath,
      metadataPath,
      validMetadata,
      validManifest,
      validChecksums,
    });
    assertBoundProvenanceMutations({
      provenancePath,
      metadataPath,
      options,
      validMetadata,
      validProvenance,
    });
    assertAggregateProvenanceMutations({
      provenancePath,
      metadataPath,
      validMetadata,
      validProvenance,
      cell,
    });
    writeFileSync(artifactPath, Buffer.from("altered native artifact"));
    assert.throws(assertFixtureAttestation, /artifact bytes do not match/u);
    writeFileSync(artifactPath, artifactBytes);
    const corruptedNoticeMetadata = JSON.parse(validMetadata);
    corruptedNoticeMetadata.noticeSha256 = "c".repeat(64);
    corruptedNoticeMetadata.noticeFiles[0].sha256 = "c".repeat(64);
    writeFileSync(metadataPath, JSON.stringify(corruptedNoticeMetadata));
    assert.throws(assertFixtureAttestation, /notice binding is stale/u);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});
