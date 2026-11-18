import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import provenanceSchema from "../native-provenance-schema.json" with { type: "json" };

const BUILD_RECORD_PATHS = provenanceSchema.paths.buildRecords;

function hasExactArtifactChecksums(manifest, checksums, isRecord) {
  if (!Array.isArray(manifest.artifacts) || !Array.isArray(checksums.artifacts)) return false;
  const expected = new Map();
  for (const value of manifest.artifacts) {
    if (!isRecord(value) || value.available !== true || typeof value.artifact !== "string") {
      if (value?.available === true) return false;
      continue;
    }
    if (expected.has(value.artifact)) return false;
    expected.set(value.artifact, value);
  }
  if (checksums.artifacts.length !== expected.size) return false;
  const seen = new Set();
  for (const value of checksums.artifacts) {
    if (!isRecord(value)) return false;
    const keys = Object.keys(value).toSorted();
    if (JSON.stringify(keys) !== JSON.stringify(["bytes", "path", "sha256"])) return false;
    if (typeof value.path !== "string" || seen.has(value.path)) return false;
    const expectedRecord = expected.get(value.path);
    if (
      expectedRecord === undefined ||
      value.sha256 !== expectedRecord.sha256 ||
      value.bytes !== expectedRecord.bytes
    ) {
      return false;
    }
    seen.add(value.path);
  }
  return seen.size === expected.size;
}

function createAggregateRecordHelpers(context) {
  const {
    config: CONFIG,
    sha256Pattern: SHA256_PATTERN,
    fail,
    isRecord,
    packagePath,
    logicalFileRecord,
  } = context;
  function readObject(path, label) {
    let value;
    try {
      value = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      fail("SYTUI_NATIVE_AGGREGATE_INVALID", `unable to read ${label} at ${path}`);
    }
    if (!isRecord(value)) fail("SYTUI_NATIVE_AGGREGATE_INVALID", `${label} is not an object`);
    return value;
  }

  function verifyInputDigest(record, path, expectedPath, label) {
    if (
      !isRecord(record) ||
      Array.isArray(record) ||
      record.path !== expectedPath ||
      !SHA256_PATTERN.test(record.sha256) ||
      !Number.isSafeInteger(record.bytes) ||
      record.bytes < 1
    ) {
      fail("SYTUI_NATIVE_AGGREGATE_INPUT_INVALID", `${label} is malformed`);
    }
    const bytes = readFileSync(path);
    const actual = {
      path: expectedPath,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      bytes: bytes.byteLength,
    };
    if (actual.sha256 !== record.sha256 || actual.bytes !== record.bytes) {
      fail("SYTUI_NATIVE_AGGREGATE_INPUT_INVALID", `${label} bytes are stale`);
    }
    return Object.freeze(actual);
  }

  function verifyArtifactChecksumSidecar(path, cell, attestation) {
    const expected = `${attestation.sha256}  ${packagePath(cell.artifact)}\n`;
    let actual;
    try {
      actual = readFileSync(path, "utf8");
    } catch {
      fail("SYTUI_NATIVE_AGGREGATE_INPUT_INVALID", `${cell.id} artifact checksum is unreadable`);
    }
    if (actual !== expected) {
      fail("SYTUI_NATIVE_AGGREGATE_INPUT_INVALID", `${cell.id} artifact checksum is stale`);
    }
  }

  function verifyCompatibilityAttestation(path, metadataPath, cellId) {
    let compatibility;
    let metadata;
    try {
      compatibility = readFileSync(path);
      metadata = readFileSync(metadataPath);
    } catch {
      fail(
        "SYTUI_NATIVE_AGGREGATE_INPUT_INVALID",
        "compatibility provenance attestation is unreadable",
      );
    }
    if (!compatibility.equals(metadata)) {
      fail(
        "SYTUI_NATIVE_AGGREGATE_INPUT_INVALID",
        `${cellId} compatibility provenance attestation is stale`,
      );
    }
  }

  function assertInputMetadata(manifestPath, checksumsPath, cell, attestation) {
    const manifest = readObject(manifestPath, `${cell.id} manifest`);
    const checksums = readObject(checksumsPath, `${cell.id} checksums`);
    const builtArtifact = manifest.built?.artifact;
    const manifestRecord = Array.isArray(manifest.artifacts)
      ? manifest.artifacts.filter((record) => record?.cell === cell.id)
      : [];
    const checksumRecord = Array.isArray(checksums.cells)
      ? checksums.cells.filter((record) => record?.cell === cell.id)
      : [];
    const exactArtifactChecksums = hasExactArtifactChecksums(manifest, checksums, isRecord);
    if (
      manifest.aggregate === true ||
      manifest.schemaVersion !== CONFIG.schemaVersion ||
      manifest.packageName !== CONFIG.packageName ||
      manifest.crate !== CONFIG.crate ||
      manifest.runtimeAbi !== CONFIG.runtimeAbi ||
      !isRecord(builtArtifact) ||
      manifest.built?.cell !== cell.id ||
      manifest.built?.target !== cell.target ||
      builtArtifact.path !== cell.artifact ||
      builtArtifact.sha256 !== attestation.sha256 ||
      builtArtifact.bytes !== attestation.size ||
      manifestRecord.length !== 1 ||
      !isRecord(manifestRecord[0]) ||
      manifestRecord[0].target !== cell.target ||
      manifestRecord[0].artifact !== cell.artifact ||
      manifestRecord[0].sha256 !== attestation.sha256 ||
      manifestRecord[0].bytes !== attestation.size ||
      manifestRecord[0].available !== true ||
      checksums.schemaVersion !== CONFIG.schemaVersion ||
      checksums.algorithm !== "sha256" ||
      checksumRecord.length !== 1 ||
      !isRecord(checksumRecord[0]) ||
      checksumRecord[0].target !== cell.target ||
      checksumRecord[0].artifact !== cell.artifact ||
      checksumRecord[0].sha256 !== attestation.sha256 ||
      checksumRecord[0].bytes !== attestation.size ||
      checksumRecord[0].available !== true ||
      !Array.isArray(checksums.artifacts) ||
      !exactArtifactChecksums
    ) {
      fail("SYTUI_NATIVE_AGGREGATE_INPUT_INVALID", `${cell.id} manifest/checksums are stale`);
    }
  }

  function assertInputBuildRecords({
    artifactPath,
    artifactChecksumPath,
    compatibilityAttestationPath,
    metadataPath,
    manifestPath,
    checksumsPath,
    provenancePath,
    cell,
    attestation,
  }) {
    const compatibilityCell = cell.artifact === CONFIG.compatibilityArtifact;
    if (artifactChecksumPath === null) {
      fail("SYTUI_NATIVE_AGGREGATE_INPUT_INCOMPLETE", `${cell.id} artifact checksum is missing`);
    }
    if (compatibilityCell !== (compatibilityAttestationPath !== null)) {
      fail(
        "SYTUI_NATIVE_AGGREGATE_INPUT_INCOMPLETE",
        `${cell.id} compatibility provenance attestation is ${compatibilityCell ? "missing" : "unexpected"}`,
      );
    }
    const buildRecords = attestation.buildRecords;
    const manifest = verifyInputDigest(
      buildRecords.manifest,
      manifestPath,
      BUILD_RECORD_PATHS.manifest,
      `${cell.id} manifest`,
    );
    const checksums = verifyInputDigest(
      buildRecords.checksums,
      checksumsPath,
      BUILD_RECORD_PATHS.checksums,
      `${cell.id} checksums`,
    );
    const provenance = verifyInputDigest(
      buildRecords.provenance,
      provenancePath,
      BUILD_RECORD_PATHS.provenance,
      `${cell.id} provenance`,
    );
    if (
      attestation.manifestSha256 !== manifest.sha256 ||
      attestation.checksumsSha256 !== checksums.sha256 ||
      attestation.nativeBuildProvenanceSha256 !== provenance.sha256 ||
      buildRecords.provenance.sha256 !== provenance.sha256 ||
      buildRecords.provenance.bytes !== provenance.bytes
    ) {
      fail("SYTUI_NATIVE_AGGREGATE_INPUT_INVALID", `${cell.id} build record digests are stale`);
    }
    const artifact = logicalFileRecord(artifactPath, cell.artifact);
    if (artifact.sha256 !== attestation.sha256 || artifact.bytes !== attestation.size) {
      fail("SYTUI_NATIVE_AGGREGATE_INPUT_INVALID", `${cell.id} artifact bytes are stale`);
    }
    assertInputMetadata(manifestPath, checksumsPath, cell, attestation);
    return Object.freeze({
      artifact,
      attestation: logicalFileRecord(metadataPath, cell.attestation),
      artifactChecksum:
        artifactChecksumPath === null
          ? null
          : logicalFileRecord(artifactChecksumPath, `${cell.artifact}.sha256`),
      manifest,
      checksums,
      provenance,
      compatibilityAttestation: compatibilityCell
        ? logicalFileRecord(
            compatibilityAttestationPath,
            provenanceSchema.paths.compatibilityAttestation,
          )
        : null,
    });
  }

  return {
    readObject,
    verifyInputDigest,
    verifyArtifactChecksumSidecar,
    verifyCompatibilityAttestation,
    assertInputBuildRecords,
  };
}

function createAggregatePathHelpers(context) {
  const { config: CONFIG, cellsById, packagePath, fail } = context;
  function aggregateInputDirectories(inputRoot) {
    if (!existsSync(inputRoot)) {
      fail("SYTUI_NATIVE_AGGREGATE_INPUT_MISSING", `input directory does not exist: ${inputRoot}`);
    }
    const directories = readdirSync(inputRoot, { withFileTypes: true }).filter((entry) =>
      entry.isDirectory(),
    );
    const byCell = new Map();
    for (const directory of directories) {
      const prefix = "sytui-native-";
      if (!directory.name.startsWith(prefix)) {
        fail(
          "SYTUI_NATIVE_AGGREGATE_INPUT_INVALID",
          `input directory is not a native cell artifact: ${directory.name}`,
        );
      }
      const cellId = directory.name.slice(prefix.length);
      if (!cellsById.has(cellId)) {
        fail("SYTUI_NATIVE_AGGREGATE_INPUT_INVALID", `input has no declared cell ${cellId}`);
      }
      if (byCell.has(cellId)) {
        fail("SYTUI_NATIVE_AGGREGATE_INPUT_INVALID", `duplicate input for cell ${cellId}`);
      }
      byCell.set(cellId, join(inputRoot, directory.name));
    }
    const required = CONFIG.requiredReleaseCells;
    if (
      CONFIG.schemaVersion !== "0.2" ||
      !Array.isArray(required) ||
      required.length === 0 ||
      required.length > cellsById.size ||
      new Set(required).size !== required.length ||
      required.some((id) => typeof id !== "string" || !cellsById.has(id))
    ) {
      fail(
        "SYTUI_NATIVE_AGGREGATE_INPUT_INVALID",
        "required release cells are missing, unknown or duplicated",
      );
    }
    for (const id of required) {
      if (!byCell.has(id)) {
        fail("SYTUI_NATIVE_AGGREGATE_INPUT_INCOMPLETE", `missing native cell artifact ${id}`);
      }
    }
    return byCell;
  }

  function resolveAggregateInputFile(inputDirectory, relativePath, label = relativePath) {
    const candidates = [
      join(inputDirectory, relativePath),
      join(inputDirectory, basename(relativePath)),
    ];
    const existing = candidates.filter((path) => existsSync(path));
    if (existing.length !== 1) {
      fail(
        "SYTUI_NATIVE_AGGREGATE_INPUT_INCOMPLETE",
        `${label} must have exactly one packed path in ${inputDirectory}`,
      );
    }
    const path = existing[0];
    if (path === undefined || !statSync(path).isFile()) {
      fail("SYTUI_NATIVE_AGGREGATE_INPUT_INVALID", `${label} is not a regular file`);
    }
    return path;
  }

  function resolveOptionalAggregateInputFile(inputDirectory, relativePath, label = relativePath) {
    const candidates = [
      join(inputDirectory, relativePath),
      join(inputDirectory, basename(relativePath)),
    ];
    const existing = candidates.filter((path) => existsSync(path));
    if (existing.length > 1) {
      fail(
        "SYTUI_NATIVE_AGGREGATE_INPUT_INVALID",
        `${label} must have exactly one packed path in ${inputDirectory}`,
      );
    }
    const path = existing[0];
    if (path === undefined) return null;
    if (!statSync(path).isFile()) {
      fail("SYTUI_NATIVE_AGGREGATE_INPUT_INVALID", `${label} is not a regular file`);
    }
    return path;
  }

  function copyAggregateArtifact(inputDirectory, relativePath, destination, label = relativePath) {
    const source = resolveAggregateInputFile(inputDirectory, relativePath, label);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(source, destination);
    return source;
  }

  function aggregateInputFiles(inputDirectory) {
    const entries = readdirSync(inputDirectory, { withFileTypes: true });
    return entries.flatMap((entry) => {
      const path = join(inputDirectory, entry.name);
      if (entry.isDirectory()) return aggregateInputFiles(path);
      if (entry.isFile()) return [path];
      return fail("SYTUI_NATIVE_AGGREGATE_INPUT_INVALID", `input is not a regular file: ${path}`);
    });
  }

  function assertAggregateInputFileSet(inputDirectory, cell) {
    const expected = [
      cell.artifact,
      cell.attestation,
      `${cell.artifact}.sha256`,
      BUILD_RECORD_PATHS.manifest,
      BUILD_RECORD_PATHS.checksums,
      BUILD_RECORD_PATHS.provenance,
    ];
    if (cell.artifact === CONFIG.compatibilityArtifact) {
      expected.push(provenanceSchema.paths.compatibilityAttestation);
    }
    const allowed = new Set(expected.flatMap((path) => [path, basename(path)]));
    for (const path of aggregateInputFiles(inputDirectory)) {
      const relativePath = packagePath(relative(inputDirectory, path));
      if (!allowed.has(relativePath)) {
        fail(
          "SYTUI_NATIVE_AGGREGATE_INPUT_INVALID",
          `input contains unexpected file ${relativePath} for ${cell.id}`,
        );
      }
    }
  }

  return {
    aggregateInputDirectories,
    resolveAggregateInputFile,
    resolveOptionalAggregateInputFile,
    copyAggregateArtifact,
    assertAggregateInputFileSet,
  };
}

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

function writeNativeAggregate(inputRoot, context, recordHelpers, pathHelpers) {
  const {
    config: CONFIG,
    profile: PROFILE,
    configPath: CONFIG_PATH,
    packageRoot: PACKAGE_ROOT,
    repositoryRoot: REPOSITORY_ROOT,
    cells,
    fail,
    packagePath,
    assertNativeBuildInputsClean,
    assertNativeDependencyInventory,
    sourceTreeSha256,
    cellTargetDescriptor,
    createNativeArtifactAttestation,
    assertNativeBuildProvenanceDocument,
    noticeRecords,
    fileRecord,
    packageFileRecord,
    writeJson,
  } = context;
  const { aggregateInputDirectories, copyAggregateArtifact } = pathHelpers;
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

  const records = cells.map((cell) => {
    const destination = join(PACKAGE_ROOT, cell.artifact);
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
    copyAggregateArtifact(inputDirectory, cell.artifact, destination, `${cell.id} artifact`);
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
  writeJson(join(PACKAGE_ROOT, "dist", "native", "manifest.json"), {
    schemaVersion: CONFIG.schemaVersion,
    packageName: CONFIG.packageName,
    crate: CONFIG.crate,
    runtimeAbi: CONFIG.runtimeAbi,
    artifactDirectory: CONFIG.artifactDirectory,
    compatibilityArtifact: CONFIG.compatibilityArtifact,
    install: CONFIG.install,
    cells: CONFIG.cells,
    aggregate: true,
    artifacts: records,
    built,
  });
  writeJson(join(PACKAGE_ROOT, "dist", "native", "checksums.json"), {
    schemaVersion: CONFIG.schemaVersion,
    algorithm: "sha256",
    artifacts: artifactRecords,
    cells: records,
  });
  const aggregateProvenance = {
    schemaVersion: provenanceSchema.buildProvenanceSchemaVersion,
    packageName: CONFIG.packageName,
    crate: CONFIG.crate,
    runtimeAbi: CONFIG.runtimeAbi,
    aggregate: true,
    cell: firstCell.id,
    target: firstCell.target,
    profile: PROFILE,
    source,
    toolchain: firstProvenance.toolchain ?? { rustc: null },
    reproducibility: firstProvenance.reproducibility ?? { checked: false, sha256: null },
    notices: { required: true, files: notices },
    glibc: firstProvenance.glibc ?? null,
    artifact: {
      path: firstRecord.artifact,
      sha256: firstRecord.sha256,
      bytes: firstRecord.bytes,
    },
    cells: cellProvenance,
    symbol: firstProvenance.symbol,
    load: firstProvenance.load ?? { performed: false, reason: "aggregate" },
    install: CONFIG.install,
  };
  assertNativeBuildProvenanceDocument(aggregateProvenance);
  writeJson(join(PACKAGE_ROOT, "dist", "native", "provenance.json"), aggregateProvenance);
  for (const cell of includedCells) {
    const attestation = inputAttestations.get(cell.id);
    if (attestation === undefined) {
      fail("SYTUI_NATIVE_AGGREGATE_INPUT_INCOMPLETE", `missing attestation ${cell.id}`);
    }
    createNativeArtifactAttestation({
      artifactPath: join(PACKAGE_ROOT, cell.artifact),
      metadataPath: join(PACKAGE_ROOT, cell.attestation),
      manifestPath: join(PACKAGE_ROOT, "dist", "native", "manifest.json"),
      checksumsPath: join(PACKAGE_ROOT, "dist", "native", "checksums.json"),
      provenancePath: join(PACKAGE_ROOT, "dist", "native", "provenance.json"),
      inventory,
      target: cellTargetDescriptor(cell),
      cell,
      buildInputs: attestation.build,
    });
  }
  if (compatibilityCell !== undefined) {
    copyFileSync(
      join(PACKAGE_ROOT, compatibilityCell.attestation),
      join(PACKAGE_ROOT, provenanceSchema.paths.compatibilityAttestation),
    );
  }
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
