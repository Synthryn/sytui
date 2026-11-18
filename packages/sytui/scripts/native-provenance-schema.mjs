import { join } from "node:path";
import { assertAggregateArtifactChecksums } from "./native-provenance-format.mjs";
import {
  DEFAULT_SCHEMA,
  AGGREGATE_INVARIANT_FIELDS,
  REPRODUCIBILITY_SEMANTIC_FIELDS,
  AGGREGATE_CELL_RECORD_FIELDS,
  isRecord,
  versionParts,
  compareVersions,
  createBuildInputValidator,
  AGGREGATE_FIRST_CELL_FIELDS,
} from "./native-provenance-build-inputs.mjs";
export const SPDX_IDS = Object.freeze([
  "0BSD",
  "Apache-2.0 WITH LLVM-exception",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "MIT",
  "MIT-0",
  "Unicode-3.0",
  "Unlicense",
  "Zlib",
]);

export function expressionLicenseIds(expression) {
  if (typeof expression !== "string" || expression.length === 0) {
    throw new Error("native provenance package has no SPDX license expression");
  }
  const tokens = [];
  const tokenPattern = /\s+|[()]|[A-Za-z0-9.-]+/y;
  for (let offset = 0; offset < expression.length;) {
    tokenPattern.lastIndex = offset;
    const match = tokenPattern.exec(expression);
    if (match === null) {
      throw new Error(`native provenance SPDX license expression is malformed: ${expression}`);
    }
    offset += match[0].length;
    if (!/^\s+$/u.test(match[0])) tokens.push(match[0]);
  }
  const identifiers = new Set();
  let index = 0;
  const identifier = () => {
    const token = tokens[index++];
    if (token === undefined || /^(?:AND|OR|WITH)$/u.test(token) || /[()]/u.test(token)) {
      throw new Error(`native provenance SPDX license expression is malformed: ${expression}`);
    }
    return token;
  };
  const license = () => {
    let value = identifier();
    if (tokens[index] === "WITH") {
      index += 1;
      value = `${value} WITH ${identifier()}`;
    }
    if (!SPDX_IDS.includes(value)) {
      throw new Error(`native provenance unsupported SPDX license identifier ${value}`);
    }
    identifiers.add(value);
  };
  const primary = () => {
    if (tokens[index] === "(") {
      index += 1;
      orExpression();
      if (tokens[index++] !== ")") {
        throw new Error(`native provenance SPDX license expression is malformed: ${expression}`);
      }
      return;
    }
    license();
  };
  const andExpression = () => {
    primary();
    while (tokens[index] === "AND") {
      index += 1;
      primary();
    }
  };
  const orExpression = () => {
    andExpression();
    while (tokens[index] === "OR") {
      index += 1;
      andExpression();
    }
  };
  orExpression();
  if (index !== tokens.length) {
    throw new Error(`native provenance SPDX license expression is malformed: ${expression}`);
  }
  return [...identifiers].toSorted((left, right) => left.localeCompare(right));
}

export function activatedFeatures(value, label) {
  if (!Array.isArray(value) || value.some((feature) => typeof feature !== "string")) {
    throw new Error(`native provenance metadata features are malformed for ${label}`);
  }
  const sorted = value.toSorted((left, right) => left.localeCompare(right));
  if (new Set(value).size !== value.length)
    throw new Error(`native provenance metadata features are duplicated for ${label}`);
  return sorted;
}

export function assertActivatedFeatures(value, label) {
  const sorted = activatedFeatures(value, label);
  if (sorted.some((feature, index) => feature !== value[index]))
    throw new Error(`native provenance metadata features are not canonical for ${label}`);
  return sorted;
}

function createAttestationShapeValidator(context, assertNativeBuildInputsShape) {
  const schema = context.provenanceSchema ?? DEFAULT_SCHEMA;
  const {
    repositoryRoot,
    nativePackageName: NATIVE_PACKAGE_NAME,
    nativeCrateName: NATIVE_CRATE_NAME,
    nativeApiVersion: NATIVE_API_VERSION,
    sourceRevisionPattern: SOURCE_REVISION_PATTERN,
    canonicalJson,
    assertRecord,
    assertExactKeys,
    assertSha256,
    assertDigestRecord,
    assertNativeBuildInputRecordsShape,
    configCell,
    cellIdentity,
  } = context;
  function assertAttestationShape(attestation, root = repositoryRoot) {
    assertExactKeys(attestation, schema.fields.attestation, "artifact attestation");
    if (
      attestation?.schemaVersion !== schema.schemaVersion ||
      attestation.packageName !== schema.packageName ||
      attestation.packageName !== NATIVE_PACKAGE_NAME ||
      attestation.crate !== schema.crate ||
      attestation.crate !== NATIVE_CRATE_NAME ||
      typeof attestation.artifact !== "string"
    ) {
      throw new Error("native provenance artifact identity is invalid");
    }
    if (
      typeof attestation.sourceRevision !== "string" ||
      !SOURCE_REVISION_PATTERN.test(attestation.sourceRevision)
    ) {
      throw new Error("native provenance artifact source revision is invalid");
    }
    for (const field of [
      "sha256",
      "dependencyInventorySha256",
      "noticeSha256",
      "manifestSha256",
      "checksumsSha256",
      "nativeBuildProvenanceSha256",
      "sourceTreeSha256",
    ])
      assertSha256(attestation[field], `${field} digest`);
    assertNativeBuildInputsShape(attestation.build, "build inputs");
    if (!Number.isSafeInteger(attestation.size) || attestation.size < 1)
      throw new Error("native provenance artifact size is invalid");
    if (
      attestation.nodeApi?.abi !== schema.runtimeAbi ||
      attestation.nodeApi.version !== schema.nativeApiVersion ||
      attestation.nodeApi.version !== NATIVE_API_VERSION
    )
      throw new Error("native provenance Node-API ABI is invalid");
    const cellRecord = assertRecord(attestation.cell, "artifact cell");
    const configuredCell = configCell(cellRecord.id, root);
    const cell = assertExactKeys(
      cellRecord,
      Object.keys(cellIdentity(configuredCell)),
      "artifact cell",
    );
    if (
      !["id", "os", "arch", "target", "abi", "artifact", "attestation"].every(
        (field) => typeof cell[field] === "string" && cell[field].length > 0,
      )
    )
      throw new Error("native provenance artifact cell is invalid");
    if (cell.abi !== schema.runtimeAbi)
      throw new Error("native provenance artifact cell ABI is invalid");
    const target = assertExactKeys(
      attestation.target,
      schema.fields.attestationTarget,
      "artifact target",
    );
    if (
      typeof target.triple !== "string" ||
      typeof target.platform !== "string" ||
      typeof target.arch !== "string" ||
      (target.libc !== null && typeof target.libc !== "string")
    ) {
      throw new Error("native provenance artifact target is invalid");
    }
    const nodeApi = assertExactKeys(
      attestation.nodeApi,
      schema.fields.attestationNodeApi,
      "Node-API identity",
    );
    if (
      nodeApi.abi !== schema.runtimeAbi ||
      nodeApi.version !== schema.nativeApiVersion ||
      nodeApi.version !== NATIVE_API_VERSION
    ) {
      throw new Error("native provenance Node-API ABI is invalid");
    }
    const source = assertExactKeys(
      attestation.source,
      schema.fields.attestationSource,
      "artifact source",
    );
    for (const field of Object.keys(source)) {
      const record = assertDigestRecord(source[field], `artifact source ${field}`);
      if (record.path !== schema.paths.attestationSource[field]) {
        throw new Error(`native provenance artifact source ${field} path is stale`);
      }
    }
    const spec = assertExactKeys(attestation.spec, schema.fields.attestationSpec, "artifact spec");
    if (
      typeof spec.contractId !== "string" ||
      typeof spec.contractRevision !== "string" ||
      typeof spec.specRevision !== "string"
    ) {
      throw new Error("native provenance artifact spec identity is invalid");
    }
    assertSha256(spec.nativeManifestDigest, "native spec manifest digest");
    assertSha256(spec.specManifestDigest, "spec manifest digest");
    if (
      !Array.isArray(attestation.noticeFiles) ||
      canonicalJson(attestation.noticeFiles.map((record) => record?.path)) !==
        canonicalJson(schema.paths.attestationNoticeFiles)
    )
      throw new Error("native provenance artifact notices are incomplete");
    for (const record of attestation.noticeFiles)
      assertDigestRecord(record, "artifact notice file");
    if (attestation.noticeFiles.some((record) => record.sha256 !== attestation.noticeSha256))
      throw new Error("native provenance artifact notice digest is stale");
    assertNativeBuildInputRecordsShape(attestation.nativeBuildInputs);
    const buildRecords = assertExactKeys(
      attestation.buildRecords,
      schema.fields.attestationBuildRecords,
      "native provenance build records",
    );
    for (const field of schema.fields.attestationBuildRecords) {
      const record = assertDigestRecord(
        buildRecords[field],
        `native provenance build record ${field}`,
      );
      if (record.path !== schema.paths.buildRecords[field]) {
        throw new Error(`native provenance build record ${field} path is stale`);
      }
    }
    if (
      attestation.manifestSha256 !== buildRecords.manifest.sha256 ||
      attestation.checksumsSha256 !== buildRecords.checksums.sha256 ||
      attestation.nativeBuildProvenanceSha256 !== buildRecords.provenance.sha256
    ) {
      throw new Error("native provenance build record digests are stale");
    }
  }

  return { assertAttestationShape };
}

function assertCellDigest(context, record, label, expectedPath) {
  context.assertDigestRecord(record, label);
  if (expectedPath !== undefined && record.path !== expectedPath)
    throw new Error(`native provenance ${label} path is stale`);
  return record;
}

function createProvenanceMetadataValidator(context) {
  const schema = context.provenanceSchema ?? DEFAULT_SCHEMA;
  const {
    sha256Pattern: SHA256_PATTERN,
    canonicalJson,
    assertExactKeys,
    nativeArtifactConfig,
  } = context;
  return function assertProvenanceMetadata(value, label, expectedArtifactPath, noticeBinding) {
    const artifact = assertCellDigest(
      context,
      value.artifact,
      `${label} artifact`,
      expectedArtifactPath,
    );
    const source = assertExactKeys(
      value.source,
      schema.fields.buildProvenanceSource,
      `${label} source`,
    );
    for (const field of schema.fields.buildProvenanceSource) {
      assertCellDigest(
        context,
        source[field],
        `${label} source ${field}`,
        schema.paths.provenanceSource[field],
      );
    }

    const toolchain = assertExactKeys(
      value.toolchain,
      schema.fields.provenanceToolchain,
      `${label} toolchain`,
    );
    if (toolchain.rustc !== null && (typeof toolchain.rustc !== "string" || toolchain.rustc === ""))
      throw new Error(`native provenance ${label} toolchain is invalid`);

    const reproducibility = assertExactKeys(
      value.reproducibility,
      schema.fields.provenanceReproducibility,
      `${label} reproducibility`,
    );
    const rebuild = assertExactKeys(
      reproducibility.rebuild,
      schema.fields.provenanceRebuild,
      `${label} rebuild`,
    );
    if (
      typeof reproducibility.sourceDateEpoch !== "string" ||
      reproducibility.sourceDateEpoch === "" ||
      reproducibility.incremental !== false ||
      reproducibility.pathRemapPrefix !== "/sytui" ||
      typeof rebuild.checked !== "boolean" ||
      (rebuild.checked ? !SHA256_PATTERN.test(rebuild.sha256) : rebuild.sha256 !== null)
    )
      throw new Error(`native provenance ${label} reproducibility is invalid`);
    if (rebuild.checked && rebuild.sha256 !== artifact.sha256)
      throw new Error(`native provenance ${label} reproducibility does not match artifact`);

    const notices = assertExactKeys(
      value.notices,
      schema.fields.provenanceNotices,
      `${label} notices`,
    );
    if (notices.required !== true || !Array.isArray(notices.files) || notices.files.length === 0)
      throw new Error(`native provenance ${label} notices are incomplete`);
    const noticePaths = notices.files.map(
      (record) => assertCellDigest(context, record, `${label} notice`).path,
    );
    const config = nativeArtifactConfig();
    if (
      canonicalJson(config.noticeFiles) !== canonicalJson(schema.paths.provenanceNoticeFiles) ||
      canonicalJson(noticePaths) !== canonicalJson(schema.paths.provenanceNoticeFiles)
    )
      throw new Error(`native provenance ${label} notice paths are stale`);
    if (
      noticeBinding !== undefined &&
      canonicalJson(notices.files) !== canonicalJson(noticeBinding)
    ) {
      throw new Error(`native provenance ${label} notice binding is stale`);
    }

    const gnuConfiguration = schema.build.cargo.gnuTargetConfigurations?.[value.target];
    if (gnuConfiguration === undefined) {
      if (value.glibc !== null) throw new Error(`native provenance ${label} GLIBC ABI is invalid`);
    } else {
      const glibc = assertExactKeys(
        value.glibc,
        schema.fields.provenanceGlibc,
        `${label} GLIBC ABI`,
      );
      const baseline = versionParts(glibc.baseline);
      const maximumRequired = versionParts(glibc.maximumRequired);
      if (
        glibc.family !== "glibc" ||
        glibc.baseline !== gnuConfiguration.producer.glibcBaseline ||
        baseline === null ||
        maximumRequired === null ||
        compareVersions(maximumRequired, baseline) > 0
      ) {
        throw new Error(`native provenance ${label} GLIBC ABI is invalid`);
      }
    }

    const symbol = assertExactKeys(value.symbol, schema.fields.provenanceSymbol, `${label} symbol`);
    if (
      symbol.symbol !== schema.nativeSymbol ||
      typeof symbol.tool !== "string" ||
      symbol.tool === ""
    )
      throw new Error(`native provenance ${label} symbol is invalid`);
    const load = assertExactKeys(value.load, schema.fields.provenanceLoad, `${label} load`);
    if (
      typeof load.performed !== "boolean" ||
      typeof load.reason !== "string" ||
      load.reason === ""
    )
      throw new Error(`native provenance ${label} load is invalid`);
    if (canonicalJson(value.install) !== canonicalJson(config.install))
      throw new Error(`native provenance ${label} install policy is stale`);

    return {
      artifact,
      source,
      toolchain,
      reproducibility,
      notices,
      glibc: value.glibc,
      symbol,
      load,
      install: value.install,
    };
  };
}

function assertProvenanceInvariantBinding(value, binding, label, canonicalJson) {
  for (const field of AGGREGATE_INVARIANT_FIELDS) {
    if (canonicalJson(value[field]) !== canonicalJson(binding[field])) {
      throw new Error(`native provenance ${label} ${field} binding is stale`);
    }
  }
  for (const field of REPRODUCIBILITY_SEMANTIC_FIELDS) {
    if (
      canonicalJson(value.reproducibility?.[field]) !==
      canonicalJson(binding.reproducibility?.[field])
    ) {
      throw new Error(`native provenance ${label} reproducibility binding is stale`);
    }
  }
}

function createCellValidator(context, assertNativeBuildInputsShape, assertProvenanceMetadata) {
  const schema = context.provenanceSchema ?? DEFAULT_SCHEMA;
  const {
    nativePackageName: NATIVE_PACKAGE_NAME,
    nativeCrateName: NATIVE_CRATE_NAME,
    nativeBuildProvenanceSchemaVersion: NATIVE_BUILD_PROVENANCE_SCHEMA_VERSION,
    canonicalJson,
    assertRecord,
    assertExactKeys,
    nativeArtifactConfig,
  } = context;

  function assertNativeBuildProvenanceCell({
    provenance,
    attestation,
    expectedCell = attestation?.cell,
    requireInput = false,
    sourceBinding,
    noticeBinding,
    reproducibilityBinding,
    metadataBinding,
  } = {}) {
    const value = assertRecord(provenance, "native build provenance cell");
    const verifiedAttestation = assertRecord(attestation, "artifact attestation");
    const cell = assertRecord(expectedCell, "native artifact cell");
    const hasInput = value.input !== undefined;
    const fields = schema.fields.buildProvenanceCell;
    assertExactKeys(
      value,
      hasInput ? [...fields, "input"] : fields,
      "native build provenance cell",
    );
    if (
      value.schemaVersion !== NATIVE_BUILD_PROVENANCE_SCHEMA_VERSION ||
      value.schemaVersion !== schema.buildProvenanceSchemaVersion ||
      value.packageName !== NATIVE_PACKAGE_NAME ||
      value.packageName !== schema.packageName ||
      value.crate !== NATIVE_CRATE_NAME ||
      value.crate !== schema.crate ||
      value.runtimeAbi !== schema.runtimeAbi ||
      value.aggregate === true ||
      value.cell !== cell.id ||
      value.target !== cell.target ||
      value.profile !== verifiedAttestation.build?.profile ||
      value.attestation !== cell.attestation ||
      hasInput !== requireInput
    ) {
      throw new Error("native provenance build metadata cell identity is invalid");
    }
    const { artifact, source, reproducibility, notices } = assertProvenanceMetadata(
      value,
      "build provenance",
      cell.artifact,
      Array.isArray(noticeBinding) ? noticeBinding : undefined,
    );
    if (
      artifact.sha256 !== verifiedAttestation.sha256 ||
      artifact.bytes !== verifiedAttestation.size
    )
      throw new Error("native provenance build metadata artifact is stale");

    const build = assertNativeBuildInputsShape(value.build, "build provenance build inputs");
    if (
      build.producer !== schema.build.producer ||
      !schema.build.profiles.includes(build.profile) ||
      typeof build.sourceDateEpoch !== "string" ||
      build.sourceDateEpoch === "" ||
      build.incremental !== false ||
      build.target !== cell.target ||
      build.cargoPackage !== NATIVE_CRATE_NAME ||
      canonicalJson(build) !== canonicalJson(verifiedAttestation.build)
    )
      throw new Error("native provenance build metadata build inputs are invalid");
    if (
      reproducibility.sourceDateEpoch !== build.sourceDateEpoch ||
      reproducibility.incremental !== build.incremental
    )
      throw new Error("native provenance build metadata reproducibility is stale");

    if (sourceBinding !== undefined || verifiedAttestation.source !== undefined) {
      const attestationSource =
        sourceBinding === undefined
          ? assertExactKeys(
              verifiedAttestation.source,
              schema.fields.attestationSource,
              "artifact source",
            )
          : assertExactKeys(
              sourceBinding,
              schema.fields.buildProvenanceSource,
              "provenance source binding",
            );
      for (const field of schema.fields.buildProvenanceSource) {
        if (canonicalJson(source[field]) !== canonicalJson(attestationSource[field])) {
          throw new Error("native provenance build metadata source binding is stale");
        }
      }
    }
    if (reproducibilityBinding !== undefined) {
      for (const field of REPRODUCIBILITY_SEMANTIC_FIELDS) {
        if (
          canonicalJson(reproducibility[field]) !== canonicalJson(reproducibilityBinding[field])
        ) {
          throw new Error("native provenance build metadata reproducibility binding is stale");
        }
      }
    }
    if (
      !Array.isArray(noticeBinding) &&
      (noticeBinding !== undefined ||
        verifiedAttestation.noticeFiles !== undefined ||
        verifiedAttestation.noticeSha256 !== undefined)
    ) {
      const attestationNotice =
        noticeBinding ??
        (Array.isArray(verifiedAttestation.noticeFiles) &&
        verifiedAttestation.noticeFiles.length === 1
          ? verifiedAttestation.noticeFiles[0]
          : undefined);
      if (!isRecord(attestationNotice)) {
        throw new Error("native provenance build metadata notice binding is stale");
      }
      const provenanceNotice = notices.files[notices.files.length - 1];
      if (
        !isRecord(provenanceNotice) ||
        (noticeBinding !== undefined &&
          canonicalJson(provenanceNotice) !== canonicalJson(attestationNotice)) ||
        (noticeBinding === undefined &&
          (provenanceNotice.sha256 !== verifiedAttestation.noticeSha256 ||
            provenanceNotice.bytes !== attestationNotice.bytes))
      ) {
        throw new Error("native provenance build metadata notice binding is stale");
      }
    }
    if (metadataBinding !== undefined)
      assertProvenanceInvariantBinding(value, metadataBinding, "build metadata", canonicalJson);

    if (hasInput) {
      const input = assertExactKeys(
        value.input,
        schema.fields.buildProvenanceInput,
        "build provenance input records",
      );
      const inputArtifact = assertCellDigest(
        context,
        input.artifact,
        "build provenance input artifact",
        cell.artifact,
      );
      if (inputArtifact.sha256 !== artifact.sha256 || inputArtifact.bytes !== artifact.bytes)
        throw new Error("native provenance build metadata input artifact is stale");
      assertCellDigest(
        context,
        input.attestation,
        "build provenance input attestation",
        cell.attestation,
      );
      assertCellDigest(
        context,
        input.artifactChecksum,
        "build provenance input artifact checksum",
        `${cell.artifact}.sha256`,
      );
      for (const field of schema.fields.attestationBuildRecords) {
        assertCellDigest(
          context,
          input[field],
          `build provenance input ${field}`,
          schema.paths.buildRecords[field],
        );
      }
      const compatibilityCell = cell.artifact === nativeArtifactConfig().compatibilityArtifact;
      if (compatibilityCell !== (input.compatibilityAttestation !== null)) {
        throw new Error(
          `native provenance compatibility attestation is ${compatibilityCell ? "missing" : "unexpected"}`,
        );
      }
      if (input.compatibilityAttestation !== null) {
        assertCellDigest(
          context,
          input.compatibilityAttestation,
          "build provenance input compatibility attestation",
          schema.paths.compatibilityAttestation,
        );
      }
    }
  }

  return { assertNativeBuildProvenanceCell, assertProvenanceMetadata };
}

function createDocumentValidator(
  context,
  assertNativeBuildProvenanceCell,
  assertProvenanceMetadata,
) {
  const schema = context.provenanceSchema ?? DEFAULT_SCHEMA;
  const {
    nativePackageName: NATIVE_PACKAGE_NAME,
    assertRecord,
    assertExactKeys,
    canonicalJson,
    configCell,
    cellIdentity,
  } = context;
  function assertNativeBuildProvenanceDocument(provenance, options = {}) {
    const value = assertRecord(provenance, "native build provenance");
    if (value.aggregate === true) {
      assertExactKeys(
        value,
        schema.fields.buildProvenanceAggregate,
        "aggregate native build provenance",
      );
      if (
        value.schemaVersion !== schema.buildProvenanceSchemaVersion ||
        value.packageName !== schema.packageName ||
        value.packageName !== NATIVE_PACKAGE_NAME ||
        value.crate !== schema.crate ||
        value.runtimeAbi !== schema.runtimeAbi ||
        typeof value.cell !== "string" ||
        typeof value.target !== "string" ||
        typeof value.profile !== "string" ||
        !schema.build.profiles.includes(value.profile)
      ) {
        throw new Error("native provenance aggregate build metadata identity is invalid");
      }
      if (!Array.isArray(value.cells) || value.cells.length === 0) {
        throw new Error("native provenance aggregate build metadata cells are incomplete");
      }
      const firstRecord = assertRecord(
        value.cells[0],
        "aggregate native build provenance first cell",
      );
      const firstConfiguredCell = configCell(firstRecord.cell);
      const topMetadata = assertProvenanceMetadata(
        value,
        "aggregate native build provenance",
        firstConfiguredCell.artifact,
        options.noticeBinding,
      );
      const firstMetadata = assertProvenanceMetadata(
        firstRecord,
        "aggregate native build provenance first cell",
        firstConfiguredCell.artifact,
        options.noticeBinding,
      );
      if (
        value.cell !== firstRecord.cell ||
        value.target !== firstRecord.target ||
        value.profile !== firstRecord.profile ||
        [
          ["artifact", topMetadata.artifact, firstMetadata.artifact],
          ...AGGREGATE_FIRST_CELL_FIELDS.map((field) => [field, value[field], firstRecord[field]]),
        ].some(([, top, first]) => canonicalJson(top) !== canonicalJson(first)) ||
        AGGREGATE_INVARIANT_FIELDS.some(
          (field) => canonicalJson(value[field]) !== canonicalJson(firstRecord[field]),
        ) ||
        REPRODUCIBILITY_SEMANTIC_FIELDS.some(
          (field) =>
            canonicalJson(topMetadata.reproducibility[field]) !==
            canonicalJson(firstMetadata.reproducibility[field]),
        )
      ) {
        throw new Error("native provenance aggregate build metadata is stale");
      }
      const cellIds = new Set();
      for (const cell of value.cells) {
        const record = assertRecord(cell, "aggregate native build provenance cell");
        if (
          typeof record.cell !== "string" ||
          record.cell.length === 0 ||
          cellIds.has(record.cell) ||
          record.profile !== value.profile
        ) {
          throw new Error("native provenance aggregate build metadata cells are invalid");
        }
        const configuredCell = configCell(record.cell);
        const artifact = assertRecord(
          record.artifact,
          "aggregate native build provenance artifact",
        );
        assertNativeBuildProvenanceCell({
          provenance: record,
          attestation: {
            build: record.build,
            cell: cellIdentity(configuredCell),
            sha256: artifact.sha256,
            size: artifact.bytes,
          },
          expectedCell: configuredCell,
          requireInput: true,
          metadataBinding: value,
          noticeBinding: options.noticeBinding,
        });
        cellIds.add(record.cell);
      }
      return value;
    }
    assertExactKeys(value, schema.fields.buildProvenanceCell, "native build provenance");
    return value;
  }

  return { assertNativeBuildProvenanceDocument };
}

function createAggregateCandidateValidator(context) {
  const schema = context.provenanceSchema ?? DEFAULT_SCHEMA;
  const { canonicalJson, assertRecord, assertExactKeys, sha256Pattern: SHA256_PATTERN } = context;
  function recordsByCell(records, cells, label, fields) {
    if (!Array.isArray(records)) {
      throw new Error(`native provenance aggregate ${label} are missing`);
    }
    const byCell = new Map();
    for (const record of records) {
      if (!isRecord(record)) {
        throw new Error(`native provenance aggregate ${label} are malformed or duplicated`);
      }
      const verified =
        fields === undefined
          ? record
          : assertExactKeys(record, fields, `aggregate ${label} record`);
      if (typeof verified.cell !== "string" || byCell.has(verified.cell)) {
        throw new Error(`native provenance aggregate ${label} are malformed or duplicated`);
      }
      byCell.set(verified.cell, verified);
    }
    if (byCell.size !== cells.length || cells.some((cell) => !byCell.has(cell.id))) {
      throw new Error(`native provenance aggregate ${label} do not describe every declared cell`);
    }
    return byCell;
  }

  const assertExactArtifactChecksums = (manifest, checksums) =>
    assertAggregateArtifactChecksums(context, manifest, checksums, AGGREGATE_CELL_RECORD_FIELDS);

  function assertReproducibility(value, label) {
    const reproducibility = isRecord(value) ? value.reproducibility : undefined;
    const rebuild = isRecord(reproducibility) ? reproducibility.rebuild : undefined;
    if (
      !isRecord(reproducibility) ||
      reproducibility.sourceDateEpoch !== "0" ||
      reproducibility.incremental !== false ||
      reproducibility.pathRemapPrefix !== "/sytui" ||
      !isRecord(rebuild) ||
      rebuild.checked !== true ||
      typeof rebuild.sha256 !== "string" ||
      !SHA256_PATTERN.test(rebuild.sha256)
    ) {
      throw new Error(`native provenance aggregate ${label} reproducibility is incomplete`);
    }
    if (rebuild.sha256 !== value.artifact?.sha256) {
      throw new Error(
        `native provenance aggregate ${label} reproducibility does not match artifact`,
      );
    }
  }

  function assertNativeAggregateRecords({ config, manifest, checksums, provenance } = {}) {
    if (
      !isRecord(config) ||
      config.schemaVersion !== "0.2" ||
      !Array.isArray(config.cells) ||
      config.cells.length === 0
    ) {
      throw new Error("native provenance aggregate configuration is incomplete");
    }
    if (!isRecord(manifest) || manifest.aggregate !== true) {
      throw new Error("native provenance aggregate manifest is required");
    }
    if (!isRecord(provenance) || provenance.aggregate !== true) {
      throw new Error("native provenance aggregate build metadata is required");
    }
    const cells = config.cells.map((cell) => assertRecord(cell, "native artifact cell"));
    const cellIds = new Set();
    const artifactPaths = new Set();
    for (const cell of cells) {
      if (
        typeof cell.id !== "string" ||
        cell.id.length === 0 ||
        cellIds.has(cell.id) ||
        typeof cell.artifact !== "string" ||
        cell.artifact.length === 0 ||
        artifactPaths.has(cell.artifact)
      ) {
        throw new Error(
          "native provenance aggregate configuration cells are duplicated or malformed",
        );
      }
      cellIds.add(cell.id);
      artifactPaths.add(cell.artifact);
    }
    const required = config.requiredReleaseCells;
    if (
      !Array.isArray(required) ||
      required.length === 0 ||
      required.length > cells.length ||
      new Set(required).size !== required.length ||
      required.some((id) => typeof id !== "string" || !cellIds.has(id))
    ) {
      throw new Error(
        "native provenance required release cells are missing, unknown or duplicated",
      );
    }
    const requiredIds = new Set(required);
    if (
      manifest.schemaVersion !== config.schemaVersion ||
      manifest.packageName !== config.packageName ||
      manifest.crate !== config.crate ||
      manifest.runtimeAbi !== config.runtimeAbi ||
      canonicalJson(manifest.cells) !== canonicalJson(config.cells)
    ) {
      throw new Error("native provenance aggregate manifest identity is stale");
    }
    if (
      !isRecord(checksums) ||
      checksums.schemaVersion !== config.schemaVersion ||
      checksums.algorithm !== "sha256" ||
      provenance.schemaVersion !== schema.buildProvenanceSchemaVersion ||
      provenance.packageName !== config.packageName ||
      provenance.crate !== config.crate ||
      provenance.runtimeAbi !== config.runtimeAbi
    ) {
      throw new Error("native provenance aggregate identity is stale");
    }
    assertReproducibility(provenance, "build metadata");
    const manifestRecords = recordsByCell(
      manifest.artifacts,
      cells,
      "manifest records",
      AGGREGATE_CELL_RECORD_FIELDS,
    );
    const checksumRecords = recordsByCell(
      checksums.cells,
      cells,
      "checksum records",
      AGGREGATE_CELL_RECORD_FIELDS,
    );
    const includedCells = cells.filter((cell) => manifestRecords.get(cell.id)?.available === true);
    const provenanceRecords = recordsByCell(
      provenance.cells,
      includedCells,
      "build metadata cells",
    );
    assertExactArtifactChecksums(manifest, checksums);
    for (const cell of cells) {
      const manifestRecord = manifestRecords.get(cell.id);
      const checksumRecord = checksumRecords.get(cell.id);
      if (
        typeof manifestRecord?.available !== "boolean" ||
        manifestRecord.target !== cell.target ||
        manifestRecord.artifact !== cell.artifact ||
        manifestRecord.attestation !== cell.attestation ||
        checksumRecord?.available !== manifestRecord.available ||
        checksumRecord.target !== cell.target ||
        checksumRecord.artifact !== cell.artifact ||
        checksumRecord.attestation !== cell.attestation ||
        checksumRecord.sha256 !== manifestRecord.sha256 ||
        checksumRecord.bytes !== manifestRecord.bytes
      ) {
        throw new Error(`native provenance aggregate cell ${cell.id} is incomplete`);
      }
      if (!manifestRecord.available) {
        if (
          requiredIds.has(cell.id) ||
          manifestRecord.sha256 !== null ||
          manifestRecord.bytes !== null
        ) {
          throw new Error(`native provenance aggregate cell ${cell.id} is incomplete`);
        }
        continue;
      }
      const provenanceRecord = provenanceRecords.get(cell.id);
      if (
        provenanceRecord?.target !== cell.target ||
        provenanceRecord.attestation !== cell.attestation ||
        provenanceRecord.artifact?.path !== cell.artifact ||
        provenanceRecord.artifact.sha256 !== manifestRecord.sha256 ||
        provenanceRecord.artifact.bytes !== manifestRecord.bytes
      ) {
        throw new Error(`native provenance aggregate cell ${cell.id} is incomplete`);
      }
      assertReproducibility(provenanceRecord, `${cell.id} build metadata`);
    }
    return Object.freeze(includedCells);
  }

  return { assertNativeAggregateRecords, assertExactArtifactChecksums };
}

function noticeRecords(context, schema, root) {
  return schema.paths.provenanceNoticeFiles.map((path) =>
    context.assertDigestRecord(
      context.digestRecord(join(root, path), root),
      `canonical notice ${path}`,
    ),
  );
}

function createNoticeBindingValidator(context) {
  const schema = context.provenanceSchema ?? DEFAULT_SCHEMA;
  const { canonicalJson } = context;
  return function canonicalNoticeBinding(noticeRoot, canonicalRoot) {
    const canonical = noticeRecords(context, schema, canonicalRoot);
    const actual = noticeRecords(context, schema, noticeRoot);
    if (canonicalJson(actual) !== canonicalJson(canonical))
      throw new Error("native provenance notice bytes differ from canonical attribution");
    return canonical;
  };
}

export function createNativeProvenanceSchema(context) {
  const assertNativeBuildInputsShape = createBuildInputValidator(context);
  const attestation = createAttestationShapeValidator(context, assertNativeBuildInputsShape);
  const metadata = createProvenanceMetadataValidator(context);
  const cell = createCellValidator(context, assertNativeBuildInputsShape, metadata);
  const document = createDocumentValidator(context, cell.assertNativeBuildProvenanceCell, metadata);
  const aggregate = createAggregateCandidateValidator(context);
  const noticeBinding = createNoticeBindingValidator(context);
  return {
    ...attestation,
    ...cell,
    ...document,
    ...aggregate,
    canonicalNoticeBinding: noticeBinding,
  };
}
