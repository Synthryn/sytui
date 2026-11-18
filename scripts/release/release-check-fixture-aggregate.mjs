import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import nativeProvenanceSchema from "../../packages/sytui/native-provenance-schema.json" with { type: "json" };
import {
  fixtureDigestBytes,
  fixtureFileRecord,
  writeFixtureSourceFile,
  fixtureSourceManifest,
} from "./release-check-fixture-digests.mjs";

function compareOrdinal(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function fixtureSourceChecksums(config, cell, artifact) {
  return {
    schemaVersion: config.schemaVersion,
    algorithm: "sha256",
    artifacts: [artifact],
    cells: [
      {
        cell: cell.id,
        target: cell.target,
        artifact: cell.artifact,
        attestation: cell.attestation,
        sha256: artifact.sha256,
        bytes: artifact.bytes,
        available: true,
      },
    ],
  };
}

function fixtureSourceProvenance({
  fixture,
  config,
  cell,
  artifact,
  sourceNotices,
  symbol,
  load,
  cellBuild,
  reproducibility,
}) {
  return {
    schemaVersion: nativeProvenanceSchema.buildProvenanceSchemaVersion,
    packageName: nativeProvenanceSchema.packageName,
    crate: nativeProvenanceSchema.crate,
    runtimeAbi: nativeProvenanceSchema.runtimeAbi,
    cell: cell.id,
    target: cell.target,
    profile: "release",
    attestation: cell.attestation,
    artifact,
    source: {
      config: fixtureFileRecord(fixture, "packages/sytui/native-artifacts.json"),
      cargoLock: fixtureFileRecord(fixture, "Cargo.lock"),
    },
    toolchain: { rustc: null },
    reproducibility,
    notices: sourceNotices,
    glibc: fixtureGlibc(cell.target),
    symbol,
    load,
    build: cellBuild,
    install: config.install,
  };
}

function fixtureSourceAttestation({
  fixture,
  cell,
  bytes,
  artifact,
  source,
  sourceManifestRecord,
  sourceChecksumsRecord,
  sourceProvenanceRecord,
  cellBuild,
  sourceRevision,
  sourceTreeSha256,
  nativeBuildInputs,
}) {
  const nativeManifest = JSON.parse(
    readFileSync(join(fixture, "spec/sytui/native-slice-manifest.json"), "utf8"),
  );
  const specManifest = JSON.parse(readFileSync(join(fixture, "spec/sytui/manifest.json"), "utf8"));
  return {
    schemaVersion: nativeProvenanceSchema.schemaVersion,
    packageName: nativeProvenanceSchema.packageName,
    crate: nativeProvenanceSchema.crate,
    artifact: cell.artifact,
    size: bytes.byteLength,
    sha256: artifact.sha256,
    cell,
    target: { triple: cell.target, platform: cell.os, arch: cell.arch, libc: cell.libc },
    nodeApi: {
      abi: nativeProvenanceSchema.runtimeAbi,
      version: nativeProvenanceSchema.nativeApiVersion,
    },
    sourceRevision,
    sourceTreeSha256,
    nativeBuildInputs,
    source,
    spec: {
      contractId: nativeManifest.contractId,
      contractRevision: nativeManifest.revision,
      specRevision: nativeManifest.specRevision,
      nativeManifestDigest: nativeManifest.manifestDigest,
      specManifestDigest: specManifest.manifestDigest,
    },
    dependencyInventorySha256: JSON.parse(
      readFileSync(join(fixture, "packages/sytui/native-dependency-inventory.json"), "utf8"),
    ).inventorySha256,
    noticeSha256: fixtureFileRecord(fixture, "THIRD-PARTY-NOTICES").sha256,
    noticeFiles: [fixtureFileRecord(fixture, "THIRD-PARTY-NOTICES")],
    manifestSha256: sourceManifestRecord.sha256,
    checksumsSha256: sourceChecksumsRecord.sha256,
    nativeBuildProvenanceSha256: sourceProvenanceRecord.sha256,
    build: cellBuild,
    buildRecords: {
      manifest: sourceManifestRecord,
      checksums: sourceChecksumsRecord,
      provenance: sourceProvenanceRecord,
    },
  };
}

function writeFixtureInputFiles(inputDirectory, config, bytes) {
  writeFixtureSourceFile(inputDirectory, config.cell.artifact, config.bytes);
  writeFixtureSourceFile(
    inputDirectory,
    `${config.cell.artifact}.sha256`,
    Buffer.from(`${config.artifact.sha256}  ${config.cell.artifact}\n`),
  );
  writeFixtureSourceFile(inputDirectory, config.cell.attestation, bytes.attestation);
  const { manifest, checksums, provenance } = nativeProvenanceSchema.paths.buildRecords;
  writeFixtureSourceFile(inputDirectory, manifest, bytes.manifest);
  writeFixtureSourceFile(inputDirectory, checksums, bytes.checksums);
  writeFixtureSourceFile(inputDirectory, provenance, bytes.provenance);
}

function fixtureProvenanceCell({
  fixture,
  config,
  sourceNotices,
  symbol,
  load,
  cellBuild,
  reproducibility,
  input,
}) {
  return {
    schemaVersion: nativeProvenanceSchema.buildProvenanceSchemaVersion,
    packageName: nativeProvenanceSchema.packageName,
    crate: nativeProvenanceSchema.crate,
    runtimeAbi: nativeProvenanceSchema.runtimeAbi,
    cell: config.cell.id,
    target: config.cell.target,
    profile: "release",
    attestation: config.cell.attestation,
    artifact: config.artifact,
    source: {
      config: fixtureFileRecord(fixture, "packages/sytui/native-artifacts.json"),
      cargoLock: fixtureFileRecord(fixture, "Cargo.lock"),
    },
    toolchain: { rustc: null },
    reproducibility,
    notices: sourceNotices,
    glibc: fixtureGlibc(config.cell.target),
    symbol,
    load,
    build: cellBuild,
    install: config.config.install,
    input,
  };
}

function writeFixtureCellInput({
  fixture,
  config,
  sourceRoot,
  sourceRevision,
  source,
  sourceNotices,
  symbol,
  load,
  sourceTreeSha256,
  nativeBuildInputs,
}) {
  const cellBuild = fixtureBuild(fixture, config.cell.target);
  const reproducibility = fixtureReproducibility(config.sha256);
  const sourceManifest = fixtureSourceManifest(
    config.config,
    config.cell,
    config.artifact,
    symbol,
    load,
    reproducibility,
  );
  const sourceManifestBytes = Buffer.from(`${JSON.stringify(sourceManifest)}\n`);
  const sourceManifestRecord = fixtureDigestBytes(
    nativeProvenanceSchema.paths.buildRecords.manifest,
    sourceManifestBytes,
  );
  const sourceChecksums = fixtureSourceChecksums(config.config, config.cell, config.artifact);
  const sourceChecksumsBytes = Buffer.from(`${JSON.stringify(sourceChecksums)}\n`);
  const sourceChecksumsRecord = fixtureDigestBytes(
    nativeProvenanceSchema.paths.buildRecords.checksums,
    sourceChecksumsBytes,
  );
  const sourceProvenance = fixtureSourceProvenance({
    fixture,
    config: config.config,
    cell: config.cell,
    artifact: config.artifact,
    sourceNotices,
    symbol,
    load,
    cellBuild,
    reproducibility,
  });
  const sourceProvenanceBytes = Buffer.from(`${JSON.stringify(sourceProvenance)}\n`);
  const sourceProvenanceRecord = fixtureDigestBytes(
    nativeProvenanceSchema.paths.buildRecords.provenance,
    sourceProvenanceBytes,
  );
  const sourceAttestation = fixtureSourceAttestation({
    fixture,
    cell: config.cell,
    bytes: config.bytes,
    artifact: config.artifact,
    source,
    sourceManifestRecord,
    sourceChecksumsRecord,
    sourceProvenanceRecord,
    cellBuild,
    sourceRevision,
    sourceTreeSha256,
    nativeBuildInputs,
  });
  const sourceAttestationBytes = Buffer.from(`${JSON.stringify(sourceAttestation)}\n`);
  const inputDirectory = join(sourceRoot, `sytui-native-${config.cell.id}`);
  writeFixtureInputFiles(inputDirectory, config, {
    attestation: sourceAttestationBytes,
    manifest: sourceManifestBytes,
    checksums: sourceChecksumsBytes,
    provenance: sourceProvenanceBytes,
  });
  const compatibilityAttestation =
    config.cell.artifact === config.config.compatibilityArtifact
      ? fixtureDigestBytes(
          nativeProvenanceSchema.paths.compatibilityAttestation,
          sourceAttestationBytes,
        )
      : null;
  if (compatibilityAttestation !== null) {
    writeFixtureSourceFile(
      inputDirectory,
      nativeProvenanceSchema.paths.compatibilityAttestation,
      sourceAttestationBytes,
    );
  }
  const input = {
    artifact: fixtureDigestBytes(config.cell.artifact, config.bytes),
    attestation: fixtureDigestBytes(config.cell.attestation, sourceAttestationBytes),
    artifactChecksum: fixtureDigestBytes(
      `${config.cell.artifact}.sha256`,
      Buffer.from(`${config.artifact.sha256}  ${config.cell.artifact}\n`),
    ),
    manifest: sourceManifestRecord,
    checksums: sourceChecksumsRecord,
    provenance: sourceProvenanceRecord,
    compatibilityAttestation,
  };
  const finalRecord = {
    cell: config.cell.id,
    target: config.cell.target,
    artifact: config.cell.artifact,
    attestation: config.cell.attestation,
    sha256: config.artifact.sha256,
    bytes: config.artifact.bytes,
    available: true,
  };
  const provenanceCell = fixtureProvenanceCell({
    fixture,
    config,
    sourceNotices,
    symbol,
    load,
    cellBuild,
    reproducibility,
    input,
  });
  return { artifact: config.artifact, finalRecord, input, provenanceCell };
}

function writeFixtureAggregateOutput({
  config,
  packageRoot,
  outputDirectory,
  sourceRoot,
  artifacts,
  checksums,
  provenanceCells,
  source,
  sourceNotices,
  symbol,
  load,
  install,
}) {
  const includedCells = config.cells.filter((cell) =>
    artifacts.some((record) => record.cell === cell.id && record.available),
  );
  const firstCell = includedCells[0];
  const firstArtifact = artifacts.find((record) => record.cell === firstCell?.id);
  if (firstCell === undefined || firstArtifact === undefined) {
    throw new Error("fixture native aggregate has no first cell");
  }
  const manifest = {
    schemaVersion: config.schemaVersion,
    packageName: config.packageName,
    crate: config.crate,
    runtimeAbi: config.runtimeAbi,
    artifactDirectory: config.artifactDirectory,
    compatibilityArtifact: config.compatibilityArtifact,
    install: config.install,
    aggregate: true,
    cells: config.cells,
    artifacts,
  };
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest)}\n`);
  const checksumsDocument = {
    schemaVersion: config.schemaVersion,
    algorithm: "sha256",
    artifacts: artifacts
      .filter((record) => record.available)
      .map(({ artifact, sha256, bytes }) => ({ path: artifact, sha256, bytes })),
    cells: checksums,
  };
  const checksumsBytes = Buffer.from(`${JSON.stringify(checksumsDocument)}\n`);
  const aggregateProvenance = {
    schemaVersion: nativeProvenanceSchema.buildProvenanceSchemaVersion,
    packageName: nativeProvenanceSchema.packageName,
    crate: nativeProvenanceSchema.crate,
    runtimeAbi: nativeProvenanceSchema.runtimeAbi,
    aggregate: true,
    cell: firstCell.id,
    target: firstCell.target,
    profile: "release",
    source,
    toolchain: { rustc: null },
    reproducibility: fixtureReproducibility(firstArtifact.sha256),
    notices: sourceNotices,
    glibc: fixtureGlibc(firstCell.target),
    artifact: {
      path: firstArtifact.artifact,
      sha256: firstArtifact.sha256,
      bytes: firstArtifact.bytes,
    },
    cells: provenanceCells,
    symbol,
    load,
    install,
  };
  const provenanceBytes = Buffer.from(`${JSON.stringify(aggregateProvenance)}\n`);
  for (const cell of includedCells) {
    const artifactPath = join(packageRoot, cell.artifact);
    writeFileSync(
      artifactPath,
      readFileSync(join(sourceRoot, `sytui-native-${cell.id}`, cell.artifact)),
    );
    writeFileSync(
      `${artifactPath}.sha256`,
      `${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}  ${cell.artifact}\n`,
    );
  }
  writeFileSync(join(outputDirectory, "manifest.json"), manifestBytes);
  writeFileSync(join(outputDirectory, "checksums.json"), checksumsBytes);
  writeFileSync(join(outputDirectory, "provenance.json"), provenanceBytes);
  for (const cell of includedCells) {
    const sourceAttestationPath = join(sourceRoot, `sytui-native-${cell.id}`, cell.attestation);
    const attestation = {
      ...JSON.parse(readFileSync(sourceAttestationPath, "utf8")),
      buildRecords: {
        manifest: fixtureDigestBytes(
          nativeProvenanceSchema.paths.buildRecords.manifest,
          manifestBytes,
        ),
        checksums: fixtureDigestBytes(
          nativeProvenanceSchema.paths.buildRecords.checksums,
          checksumsBytes,
        ),
        provenance: fixtureDigestBytes(
          nativeProvenanceSchema.paths.buildRecords.provenance,
          provenanceBytes,
        ),
      },
      manifestSha256: createHash("sha256").update(manifestBytes).digest("hex"),
      checksumsSha256: createHash("sha256").update(checksumsBytes).digest("hex"),
      nativeBuildProvenanceSha256: createHash("sha256").update(provenanceBytes).digest("hex"),
    };
    writeFileSync(join(packageRoot, cell.attestation), `${JSON.stringify(attestation)}\n`);
  }
  const compatibilityCell = includedCells.find(
    (cell) => cell.artifact === config.compatibilityArtifact,
  );
  if (compatibilityCell !== undefined) {
    writeFileSync(
      join(outputDirectory, "provenance-attestation.json"),
      readFileSync(join(packageRoot, compatibilityCell.attestation)),
    );
  }
}

export function writeAggregateCandidate(
  fixture,
  {
    availableCellIds,
    sourceRevision = "a".repeat(40),
    sourceTreeSha256 = "a".repeat(64),
    nativeBuildInputs = nativeProvenanceSchema.paths.requiredNativeBuildInputs.map((path) =>
      fixtureFileRecord(fixture, path),
    ),
  } = {},
) {
  const config = JSON.parse(
    readFileSync(join(fixture, "packages/sytui/native-artifacts.json"), "utf8"),
  );
  const selectedIds = new Set(availableCellIds ?? config.cells.map((cell) => cell.id));
  const includedCells = config.cells.filter((cell) => selectedIds.has(cell.id));
  if (
    includedCells.length === 0 ||
    includedCells.length !== selectedIds.size ||
    (availableCellIds !== undefined && availableCellIds.length !== selectedIds.size)
  ) {
    throw new Error("fixture available cells must be distinct declared catalog entries");
  }
  const packageRoot = join(fixture, "packages/sytui");
  const outputDirectory = join(packageRoot, config.artifactDirectory);
  mkdirSync(outputDirectory, { recursive: true });
  const sourceRoot = join(packageRoot, ".native-cells");
  const source = Object.fromEntries(
    Object.entries(nativeProvenanceSchema.paths.attestationSource).map(([field, path]) => [
      field,
      fixtureFileRecord(fixture, path),
    ]),
  );
  const sourceNotices = {
    required: true,
    files: nativeProvenanceSchema.paths.provenanceNoticeFiles.map((path) =>
      fixtureFileRecord(fixture, path),
    ),
  };
  const symbol = { tool: "fixture", symbol: nativeProvenanceSchema.nativeSymbol };
  const load = { performed: false, reason: "fixture" };
  const install = { ...config.install };
  const cellResults = includedCells.map((cell) => {
    const bytes = Buffer.from(`fixture-${cell.id}`);
    const artifact = fixtureDigestBytes(cell.artifact, bytes);
    return writeFixtureCellInput({
      fixture,
      config: { config, cell, artifact, bytes, sha256: artifact.sha256 },
      sourceRoot,
      sourceRevision,
      sourceTreeSha256,
      nativeBuildInputs,
      source,
      sourceNotices,
      symbol,
      load,
    });
  });
  const includedRecords = new Map(
    cellResults.map(({ finalRecord }) => [finalRecord.cell, finalRecord]),
  );
  const artifacts = config.cells.map(
    (cell) =>
      includedRecords.get(cell.id) ?? {
        cell: cell.id,
        target: cell.target,
        artifact: cell.artifact,
        attestation: cell.attestation,
        sha256: null,
        bytes: null,
        available: false,
      },
  );
  const checksums = artifacts.map((record) => ({ ...record }));
  const provenanceCells = cellResults.map(({ provenanceCell }) => provenanceCell);
  writeFixtureAggregateOutput({
    config,
    packageRoot,
    outputDirectory,
    sourceRoot,
    artifacts,
    checksums,
    provenanceCells,
    source: {
      config: fixtureFileRecord(fixture, "packages/sytui/native-artifacts.json"),
      cargoLock: fixtureFileRecord(fixture, "Cargo.lock"),
    },
    sourceNotices,
    symbol,
    load,
    install,
  });
}

function fixtureBuild(fixture, target) {
  const schema = JSON.parse(
    readFileSync(join(fixture, "packages/sytui/native-provenance-schema.json"), "utf8"),
  );
  const toolchain = schema.producerToolchains[target];
  assert.ok(toolchain);
  return {
    producer: nativeProvenanceSchema.build.producer,
    profile: "release",
    sourceDateEpoch: "0",
    incremental: false,
    target,
    cargoPackage: nativeProvenanceSchema.crate,
    cargoArgs: [...nativeProvenanceSchema.build.cargoArgs, target],
    cargo: { ...nativeProvenanceSchema.build.cargo },
    toolchain,
    linker: fixtureLinker(target),
  };
}

function fixtureLinker(target) {
  const windowsTarget = nativeProvenanceSchema.build.windowsMsvc.targets[target];
  if (windowsTarget === undefined) {
    const darwinConfiguration = nativeProvenanceSchema.build.darwinApple;
    const darwinTargetArch =
      target === "aarch64-apple-darwin" ? "arm64" : target === "x86_64-apple-darwin" ? "x64" : null;
    if (darwinTargetArch !== null) {
      const files = darwinConfiguration.requiredFiles.map((path) => ({
        path,
        sha256: "a".repeat(64),
        bytes: 1,
      }));
      const hash = createHash("sha256");
      for (const file of files)
        hash.update(`${file.path}\0${file.sha256}\0${String(file.bytes)}\0`);
      const signatures = darwinConfiguration.signatureFiles.map((path) => ({
        path,
        identifier: "com.apple.fixture",
        teamIdentifier: "not set",
        cdhash: "b".repeat(40),
        authority: "Software Signing",
      }));
      return {
        kind: "apple-clang",
        targetArch: darwinTargetArch,
        xcode: { kind: "xcode", version: "16.4", build: "16F6" },
        sdk: { name: darwinConfiguration.sdk, version: "15.5", build: "24F74" },
        signatures,
        files,
        sha256: hash.digest("hex"),
      };
    }
    return (
      nativeProvenanceSchema.build.cargo.gnuTargetConfigurations[target] ??
      nativeProvenanceSchema.build.cargo.targetConfigurations[target] ??
      null
    );
  }
  const files = [
    ...nativeProvenanceSchema.build.windowsMsvc.driverFiles.map((name) => `bin/${name}`),
    ...nativeProvenanceSchema.build.windowsMsvc.msvcLibraries.map((name) => `lib/msvc/${name}`),
    ...nativeProvenanceSchema.build.windowsMsvc.sdkUmLibraries.map((name) => `lib/um/${name}`),
    ...nativeProvenanceSchema.build.windowsMsvc.sdkUcrtLibraries.map((name) => `lib/ucrt/${name}`),
  ]
    .toSorted(compareOrdinal)
    .map((path) => ({ path, sha256: "a".repeat(64), bytes: 1 }));
  const hash = createHash("sha256");
  for (const file of files) hash.update(`${file.path}\0${file.sha256}\0${String(file.bytes)}\0`);
  const signatures = nativeProvenanceSchema.build.windowsMsvc.driverFiles
    .map((name) => ({
      path: `bin/${name}`,
      subject: "CN=Microsoft Corporation, O=Microsoft Corporation, C=US",
      signerSha256: "b".repeat(64),
      rootSha256: nativeProvenanceSchema.build.windowsMsvc.codeSigning.rootSha256[0],
    }))
    .toSorted(({ path: left }, { path: right }) => compareOrdinal(left, right));
  return {
    kind: "windows-msvc",
    targetArch: windowsTarget.arch,
    toolsetVersion: "14.40.33807",
    sdkVersion: "10.0.26100.0",
    signatures,
    files,
    sha256: hash.digest("hex"),
  };
}

function fixtureGlibc(target) {
  const configuration = nativeProvenanceSchema.build.cargo.gnuTargetConfigurations[target];
  return configuration === undefined
    ? null
    : {
        family: "glibc",
        baseline: configuration.producer.glibcBaseline,
        maximumRequired: configuration.producer.glibcBaseline,
      };
}

function fixtureReproducibility(sha256) {
  return {
    sourceDateEpoch: "0",
    incremental: false,
    pathRemapPrefix: "/sytui",
    rebuild: { checked: true, sha256 },
  };
}
