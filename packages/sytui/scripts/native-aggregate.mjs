import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import provenanceSchema from "../native-provenance-schema.json" with { type: "json" };
import {
  createAggregatePathHelpers,
  createAggregateRecordHelpers,
} from "./native-aggregate-inputs.mjs";

const BUILD_RECORD_PATHS = provenanceSchema.paths.buildRecords;

function cleanSingleCellNativeOutputs(context, destination, compatibilityPath) {
  const { cells, fail, packedAttestationRelativePath: PACKED_ATTESTATION_RELATIVE_PATH } = context;

  const outputDirectory = dirname(compatibilityPath);
  const generatedPaths = new Set([
    join(outputDirectory, "manifest.json"),
    join(outputDirectory, "checksums.json"),
    join(outputDirectory, "provenance.json"),
    join(outputDirectory, basename(PACKED_ATTESTATION_RELATIVE_PATH)),
  ]);
  for (const artifactPath of cells.map((cell) => join(outputDirectory, basename(cell.artifact)))) {
    generatedPaths.add(artifactPath);
    generatedPaths.add(`${artifactPath}.provenance.json`);
    generatedPaths.add(`${artifactPath}.sha256`);
  }
  generatedPaths.add(destination);
  generatedPaths.add(`${destination}.provenance.json`);
  generatedPaths.add(`${destination}.sha256`);
  generatedPaths.add(compatibilityPath);
  generatedPaths.add(`${compatibilityPath}.provenance.json`);
  generatedPaths.add(`${compatibilityPath}.sha256`);
  for (const path of generatedPaths) rmSync(path, { force: true });
  if (!existsSync(outputDirectory)) return;
  const unexpected = readdirSync(outputDirectory, { withFileTypes: true })
    .map((entry) => entry.name)
    .filter((name) => name !== ".")
    .toSorted();
  if (unexpected.length > 0) {
    fail(
      "SYTUI_NATIVE_OUTPUT_INVALID",
      `dist/native contains unexpected output: ${unexpected.join(", ")}`,
    );
  }
}

function aggregateCellProvenance(record, provenance, inputRecords, profile) {
  return Object.freeze({
    schemaVersion: provenance.schemaVersion,
    packageName: provenance.packageName,
    crate: provenance.crate,
    runtimeAbi: provenance.runtimeAbi,
    cell: record.cell,
    target: record.target,
    profile,
    attestation: record.attestation,
    artifact: Object.freeze({
      path: record.artifact,
      sha256: record.sha256,
      bytes: record.bytes,
    }),
    source: provenance.source,
    toolchain: provenance.toolchain,
    reproducibility: provenance.reproducibility,
    notices: provenance.notices,
    glibc: provenance.glibc,
    symbol: provenance.symbol,
    load: provenance.load,
    build: provenance.build,
    install: provenance.install,
    input: inputRecords,
  });
}

function collectAggregateInputs(
  context,
  inputDirectories,
  inventory,
  expectedSourceTreeSha256,
  recordHelpers,
  pathHelpers,
) {
  const {
    config: CONFIG,
    profile: PROFILE,
    cells,
    fail,
    cellTargetDescriptor,
    assertNativeArtifactAttestationEnvelope,
    assertNativeBuildProvenanceCell,
  } = context;
  const {
    readObject,
    assertInputBuildRecords,
    verifyArtifactChecksumSidecar,
    verifyCompatibilityAttestation,
  } = recordHelpers;
  const { assertAggregateInputFileSet, resolveAggregateInputFile } = pathHelpers;
  const inputAttestations = new Map();
  const inputProvenance = new Map();

  for (const cell of cells) {
    const inputDirectory = inputDirectories.get(cell.id);
    if (inputDirectory === undefined) continue;
    assertAggregateInputFileSet(inputDirectory, cell);
    const inputArtifact = resolveAggregateInputFile(
      inputDirectory,
      cell.artifact,
      `${cell.id} artifact`,
    );
    const inputMetadata = resolveAggregateInputFile(
      inputDirectory,
      cell.attestation,
      `${cell.id} attestation`,
    );
    const inputManifest = resolveAggregateInputFile(
      inputDirectory,
      BUILD_RECORD_PATHS.manifest,
      `${cell.id} manifest`,
    );
    const inputChecksums = resolveAggregateInputFile(
      inputDirectory,
      BUILD_RECORD_PATHS.checksums,
      `${cell.id} checksums`,
    );
    const inputProvenancePath = resolveAggregateInputFile(
      inputDirectory,
      BUILD_RECORD_PATHS.provenance,
      `${cell.id} provenance`,
    );
    const inputArtifactChecksumPath = resolveAggregateInputFile(
      inputDirectory,
      `${cell.artifact}.sha256`,
      `${cell.id} artifact checksum`,
    );
    const inputCompatibilityAttestationPath =
      cell.artifact === CONFIG.compatibilityArtifact
        ? resolveAggregateInputFile(
            inputDirectory,
            provenanceSchema.paths.compatibilityAttestation,
            `${cell.id} compatibility provenance attestation`,
          )
        : null;
    const attestation = assertNativeArtifactAttestationEnvelope({
      artifactPath: inputArtifact,
      metadataPath: inputMetadata,
      inventory,
      expectedSourceTreeSha256,
      expectedTarget: cellTargetDescriptor(cell),
      expectedCell: cell,
    });
    if (inputCompatibilityAttestationPath !== null) {
      verifyCompatibilityAttestation(inputCompatibilityAttestationPath, inputMetadata, cell.id);
    }
    verifyArtifactChecksumSidecar(inputArtifactChecksumPath, cell, attestation);
    if (attestation.build.profile !== PROFILE) {
      fail(
        "SYTUI_NATIVE_AGGREGATE_INPUT_INVALID",
        `cell ${cell.id} uses ${attestation.build.profile} rather than ${PROFILE}`,
      );
    }
    const inputRecords = assertInputBuildRecords({
      artifactPath: inputArtifact,
      artifactChecksumPath: inputArtifactChecksumPath,
      compatibilityAttestationPath: inputCompatibilityAttestationPath,
      metadataPath: inputMetadata,
      manifestPath: inputManifest,
      checksumsPath: inputChecksums,
      provenancePath: inputProvenancePath,
      cell,
      attestation,
    });
    const provenance = readObject(inputProvenancePath, `${cell.id} native build provenance`);
    assertNativeBuildProvenanceCell({ provenance, attestation, expectedCell: cell });
    inputAttestations.set(cell.id, attestation);
    inputProvenance.set(cell.id, { provenance, records: inputRecords });
  }
  return { inputAttestations, inputProvenance };
}

function cleanFailedAggregate(outputDirectory, cells, compatibilityAttestation, removeDirectory) {
  const paths = new Set([
    "manifest.json",
    "checksums.json",
    "provenance.json",
    compatibilityAttestation.split("/").at(-1),
  ]);
  for (const cell of cells) {
    const artifact = cell.artifact.split("/").at(-1);
    const attestation = cell.attestation.split("/").at(-1);
    paths.add(artifact);
    paths.add(`${artifact}.sha256`);
    paths.add(attestation);
  }
  for (const path of paths) {
    if (path !== undefined) rmSync(join(outputDirectory, path), { force: true });
  }
  if (removeDirectory && existsSync(outputDirectory) && readdirSync(outputDirectory).length === 0) {
    rmdirSync(outputDirectory);
  }
}

function prepareEmptyOutputDirectory(outputDirectory, fail) {
  if (existsSync(outputDirectory) && readdirSync(outputDirectory).length > 0) {
    fail(
      "SYTUI_NATIVE_AGGREGATE_OUTPUT_NOT_EMPTY",
      `refusing to merge into a non-empty output directory: ${outputDirectory}`,
    );
  }
  mkdirSync(outputDirectory, { recursive: true });
}

function copyAggregateRecords(context, pathHelpers, inputDirectories) {
  const { cells, packageRoot, packagePath, packageFileRecord } = context;
  return cells.map((cell) => {
    const destination = join(packageRoot, cell.artifact);
    const inputDirectory = inputDirectories.get(cell.id);
    if (inputDirectory === undefined) {
      return Object.freeze({
        cell: cell.id,
        target: cell.target,
        artifact: cell.artifact,
        attestation: cell.attestation,
        sha256: null,
        bytes: null,
        available: false,
      });
    }
    pathHelpers.copyAggregateArtifact(
      inputDirectory,
      cell.artifact,
      destination,
      `${cell.id} artifact`,
    );
    const record = packageFileRecord(destination);
    writeFileSync(`${destination}.sha256`, `${record.sha256}  ${packagePath(cell.artifact)}\n`);
    return Object.freeze({
      cell: cell.id,
      target: cell.target,
      artifact: cell.artifact,
      attestation: cell.attestation,
      sha256: record.sha256,
      bytes: record.bytes,
      available: true,
    });
  });
}

function writeAggregateRecords(context, aggregate) {
  const { config, profile, packageRoot, assertNativeBuildProvenanceDocument, writeJson } = context;
  const { records, built, artifactRecords, source, notices, cellProvenance, first } = aggregate;
  const nativeDirectory = join(packageRoot, "dist", "native");
  writeJson(join(nativeDirectory, "manifest.json"), {
    schemaVersion: config.schemaVersion,
    packageName: config.packageName,
    crate: config.crate,
    runtimeAbi: config.runtimeAbi,
    artifactDirectory: config.artifactDirectory,
    compatibilityArtifact: config.compatibilityArtifact,
    install: config.install,
    cells: config.cells,
    aggregate: true,
    artifacts: records,
    built,
  });
  writeJson(join(nativeDirectory, "checksums.json"), {
    schemaVersion: config.schemaVersion,
    algorithm: "sha256",
    artifacts: artifactRecords,
    cells: records,
  });
  const aggregateProvenance = {
    schemaVersion: provenanceSchema.buildProvenanceSchemaVersion,
    packageName: config.packageName,
    crate: config.crate,
    runtimeAbi: config.runtimeAbi,
    aggregate: true,
    cell: first.cell.id,
    target: first.cell.target,
    profile,
    source,
    toolchain: first.provenance.toolchain ?? { rustc: null },
    reproducibility: first.provenance.reproducibility ?? { checked: false, sha256: null },
    notices: { required: true, files: notices },
    glibc: first.provenance.glibc ?? null,
    artifact: {
      path: first.record.artifact,
      sha256: first.record.sha256,
      bytes: first.record.bytes,
    },
    cells: cellProvenance,
    symbol: first.provenance.symbol,
    load: first.provenance.load ?? { performed: false, reason: "aggregate" },
    install: config.install,
  };
  assertNativeBuildProvenanceDocument(aggregateProvenance);
  writeJson(join(nativeDirectory, "provenance.json"), aggregateProvenance);
  return aggregateProvenance;
}

function writeCellAttestations(context, input) {
  const { includedCells, inputAttestations, inventory, compatibilityCell } = input;
  const { packageRoot, fail, cellTargetDescriptor, createNativeArtifactAttestation } = context;
  const nativeDirectory = join(packageRoot, "dist", "native");
  for (const cell of includedCells) {
    const attestation = inputAttestations.get(cell.id);
    if (attestation === undefined) {
      fail("SYTUI_NATIVE_AGGREGATE_INPUT_INCOMPLETE", `missing attestation ${cell.id}`);
    }
    createNativeArtifactAttestation({
      artifactPath: join(packageRoot, cell.artifact),
      metadataPath: join(packageRoot, cell.attestation),
      manifestPath: join(nativeDirectory, "manifest.json"),
      checksumsPath: join(nativeDirectory, "checksums.json"),
      provenancePath: join(nativeDirectory, "provenance.json"),
      inventory,
      target: cellTargetDescriptor(cell),
      cell,
      buildInputs: attestation.build,
    });
  }
  if (compatibilityCell !== undefined) {
    copyFileSync(
      join(packageRoot, compatibilityCell.attestation),
      join(packageRoot, provenanceSchema.paths.compatibilityAttestation),
    );
  }
}

function writeNativeAggregate(inputRoot, context, recordHelpers, pathHelpers) {
  const {
    config: CONFIG,
    profile: PROFILE,
    configPath: CONFIG_PATH,
    packageRoot: PACKAGE_ROOT,
    repositoryRoot: REPOSITORY_ROOT,
    cells,
    fail,
    assertNativeBuildInputsClean,
    assertNativeDependencyInventory,
    sourceTreeSha256,
    noticeRecords,
    fileRecord,
    packageFileRecord,
  } = context;
  const { aggregateInputDirectories } = pathHelpers;
  assertNativeBuildInputsClean();
  const inventory = assertNativeDependencyInventory({ verifyLockedMetadata: false });
  const expectedSourceTreeSha256 = sourceTreeSha256();
  const inputDirectories = aggregateInputDirectories(resolve(inputRoot));
  const includedCells = cells.filter((cell) => inputDirectories.has(cell.id));
  const outputDirectory = join(PACKAGE_ROOT, CONFIG.artifactDirectory);
  prepareEmptyOutputDirectory(outputDirectory, fail);
  const { inputAttestations, inputProvenance } = collectAggregateInputs(
    context,
    inputDirectories,
    inventory,
    expectedSourceTreeSha256,
    recordHelpers,
    pathHelpers,
  );

  const records = copyAggregateRecords(context, pathHelpers, inputDirectories);
  const firstCell = includedCells[0];
  const firstRecord = records.find((record) => record.cell === firstCell?.id);
  const firstAttestation =
    firstCell === undefined ? undefined : inputAttestations.get(firstCell.id);
  const firstInput = firstCell === undefined ? undefined : inputProvenance.get(firstCell.id);
  const firstProvenance = firstInput?.provenance;
  if (
    firstCell === undefined ||
    firstRecord === undefined ||
    firstAttestation === undefined ||
    firstProvenance === undefined
  ) {
    fail("SYTUI_NATIVE_AGGREGATE_INPUT_INCOMPLETE", "native aggregate has no first cell");
  }
  const compatibilityCell = includedCells.find(
    (cell) => cell.artifact === CONFIG.compatibilityArtifact,
  );
  const compatibilityPath =
    compatibilityCell === undefined ? undefined : join(PACKAGE_ROOT, compatibilityCell.artifact);
  const artifactRecords = [];
  const seenArtifacts = new Set();
  for (const record of records) {
    if (!record.available || seenArtifacts.has(record.artifact)) continue;
    seenArtifacts.add(record.artifact);
    artifactRecords.push({
      path: record.artifact,
      sha256: record.sha256,
      bytes: record.bytes,
    });
  }
  const notices = noticeRecords();
  const source = Object.freeze({
    config: fileRecord(CONFIG_PATH),
    cargoLock: fileRecord(join(REPOSITORY_ROOT, "Cargo.lock")),
  });
  const cellProvenance = records
    .filter((record) => record.available)
    .map((record) => {
      const input = inputProvenance.get(record.cell);
      if (input === undefined) {
        fail("SYTUI_NATIVE_AGGREGATE_INPUT_INCOMPLETE", `missing provenance ${record.cell}`);
      }
      return aggregateCellProvenance(record, input.provenance, input.records, PROFILE);
    });
  const built = Object.freeze({
    cell: firstCell.id,
    target: firstCell.target,
    profile: PROFILE,
    artifact: Object.freeze({
      path: firstRecord.artifact,
      sha256: firstRecord.sha256,
      bytes: firstRecord.bytes,
    }),
    compatibilityArtifact:
      compatibilityPath === undefined ? null : packageFileRecord(compatibilityPath),
    symbol: firstProvenance.symbol,
    reproducibility:
      firstProvenance.reproducibility?.rebuild ?? Object.freeze({ checked: false, sha256: null }),
    load: firstProvenance.load ?? Object.freeze({ performed: false, reason: "aggregate" }),
  });
  writeAggregateRecords(context, {
    records,
    built,
    artifactRecords,
    source,
    notices,
    cellProvenance,
    first: { cell: firstCell, record: firstRecord, provenance: firstProvenance },
  });
  writeCellAttestations(context, {
    includedCells,
    inputAttestations,
    inventory,
    compatibilityCell,
  });
  process.stdout.write(`native: aggregate ${includedCells.length} available cells\n`);
  return Object.freeze({ cells: includedCells.length, directory: outputDirectory });
}

function aggregateNativeArtifacts(inputRoot, context, recordHelpers, pathHelpers) {
  const outputDirectory = join(context.packageRoot, context.config.artifactDirectory);
  const removeOutputDirectory = !existsSync(outputDirectory);
  if (!removeOutputDirectory) {
    const metadata = lstatSync(outputDirectory);
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      context.fail(
        "SYTUI_NATIVE_AGGREGATE_OUTPUT_INVALID",
        `aggregate output is not a real directory: ${outputDirectory}`,
      );
    }
  }
  const cleanOnFailure =
    removeOutputDirectory || readdirSync(outputDirectory, { withFileTypes: true }).length === 0;
  try {
    return writeNativeAggregate(inputRoot, context, recordHelpers, pathHelpers);
  } catch (error) {
    if (cleanOnFailure) {
      cleanFailedAggregate(
        outputDirectory,
        context.cells,
        provenanceSchema.paths.compatibilityAttestation,
        removeOutputDirectory,
      );
    }
    throw error;
  }
}

export function createNativeAggregateHelpers(context) {
  const recordHelpers = createAggregateRecordHelpers(context);
  const pathHelpers = createAggregatePathHelpers(context);
  return {
    aggregateNativeArtifacts: (inputRoot) =>
      aggregateNativeArtifacts(inputRoot, context, recordHelpers, pathHelpers),
    cleanSingleCellNativeOutputs: (destination, compatibilityPath) =>
      cleanSingleCellNativeOutputs(context, destination, compatibilityPath),
    resolveAggregateInputFile: pathHelpers.resolveAggregateInputFile,
    resolveOptionalAggregateInputFile: pathHelpers.resolveOptionalAggregateInputFile,
    copyAggregateArtifact: pathHelpers.copyAggregateArtifact,
    assertAggregateInputFileSet: pathHelpers.assertAggregateInputFileSet,
    verifyArtifactChecksumSidecar: recordHelpers.verifyArtifactChecksumSidecar,
    verifyCompatibilityAttestation: recordHelpers.verifyCompatibilityAttestation,
  };
}
