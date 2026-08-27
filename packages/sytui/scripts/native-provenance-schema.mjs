import provenanceSchema from "../../sytui-host-node/native-provenance-schema.json" with { type: "json" };

const SCHEMA = provenanceSchema;

function createBuildInputValidator(context) {
  const { nativeCrateName: NATIVE_CRATE_NAME, canonicalJson, assertExactKeys } = context;
  return function assertNativeBuildInputsShape(value, label) {
    const build = assertExactKeys(value, SCHEMA.fields.buildInputs, label);
    if (
      typeof build.producer !== "string" ||
      build.producer !== SCHEMA.build.producer ||
      typeof build.profile !== "string" ||
      !SCHEMA.build.profiles.includes(build.profile) ||
      typeof build.sourceDateEpoch !== "string" ||
      build.sourceDateEpoch === "" ||
      build.incremental !== false ||
      typeof build.target !== "string" ||
      build.target === "" ||
      typeof build.cargoPackage !== "string" ||
      build.cargoPackage !== SCHEMA.crate ||
      build.cargoPackage !== NATIVE_CRATE_NAME ||
      !Array.isArray(build.cargoArgs) ||
      build.cargoArgs.length === 0 ||
      build.cargoArgs.some((argument) => typeof argument !== "string" || argument === "") ||
      canonicalJson(build.cargoArgs) !== canonicalJson([...SCHEMA.build.cargoArgs, build.target])
    ) {
      throw new Error(`native provenance ${label} values are invalid`);
    }
    const cargo = assertExactKeys(build.cargo, Object.keys(SCHEMA.build.cargo), `${label} cargo`);
    if (canonicalJson(cargo) !== canonicalJson(SCHEMA.build.cargo)) {
      throw new Error(`native provenance ${label} cargo source is invalid`);
    }
    return build;
  };
}

function createAttestationShapeValidator(context, assertNativeBuildInputsShape) {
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
    assertExactKeys(attestation, SCHEMA.fields.attestation, "artifact attestation");
    if (
      attestation?.schemaVersion !== SCHEMA.schemaVersion ||
      attestation.packageName !== SCHEMA.packageName ||
      attestation.packageName !== NATIVE_PACKAGE_NAME ||
      attestation.crate !== SCHEMA.crate ||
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
      attestation.nodeApi?.abi !== SCHEMA.runtimeAbi ||
      attestation.nodeApi.version !== SCHEMA.nativeApiVersion ||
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
    if (cell.abi !== SCHEMA.runtimeAbi)
      throw new Error("native provenance artifact cell ABI is invalid");
    const target = assertExactKeys(
      attestation.target,
      SCHEMA.fields.attestationTarget,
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
      SCHEMA.fields.attestationNodeApi,
      "Node-API identity",
    );
    if (
      nodeApi.abi !== SCHEMA.runtimeAbi ||
      nodeApi.version !== SCHEMA.nativeApiVersion ||
      nodeApi.version !== NATIVE_API_VERSION
    ) {
      throw new Error("native provenance Node-API ABI is invalid");
    }
    const source = assertExactKeys(
      attestation.source,
      SCHEMA.fields.attestationSource,
      "artifact source",
    );
    for (const field of Object.keys(source)) {
      const record = assertDigestRecord(source[field], `artifact source ${field}`);
      if (record.path !== SCHEMA.paths.attestationSource[field]) {
        throw new Error(`native provenance artifact source ${field} path is stale`);
      }
    }
    const spec = assertExactKeys(attestation.spec, SCHEMA.fields.attestationSpec, "artifact spec");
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
        canonicalJson(SCHEMA.paths.attestationNoticeFiles)
    )
      throw new Error("native provenance artifact notices are incomplete");
    for (const record of attestation.noticeFiles)
      assertDigestRecord(record, "artifact notice file");
    if (attestation.noticeFiles.some((record) => record.sha256 !== attestation.noticeSha256))
      throw new Error("native provenance artifact notice digest is stale");
    assertNativeBuildInputRecordsShape(attestation.nativeBuildInputs);
    const buildRecords = assertExactKeys(
      attestation.buildRecords,
      SCHEMA.fields.attestationBuildRecords,
      "native provenance build records",
    );
    for (const field of SCHEMA.fields.attestationBuildRecords) {
      const record = assertDigestRecord(
        buildRecords[field],
        `native provenance build record ${field}`,
      );
      if (record.path !== SCHEMA.paths.buildRecords[field]) {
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

function createCellValidator(context, assertNativeBuildInputsShape) {
  const {
    nativePackageName: NATIVE_PACKAGE_NAME,
    nativeCrateName: NATIVE_CRATE_NAME,
    nativeBuildProvenanceSchemaVersion: NATIVE_BUILD_PROVENANCE_SCHEMA_VERSION,
    sha256Pattern: SHA256_PATTERN,
    canonicalJson,
    assertRecord,
    assertExactKeys,
    assertDigestRecord,
    nativeArtifactConfig,
  } = context;
  function assertCellDigest(record, label, expectedPath) {
    assertDigestRecord(record, label);
    if (expectedPath !== undefined && record.path !== expectedPath)
      throw new Error(`native provenance ${label} path is stale`);
    return record;
  }

  function assertNativeBuildProvenanceCell({
    provenance,
    attestation,
    expectedCell = attestation?.cell,
    requireInput = false,
  } = {}) {
    const value = assertRecord(provenance, "native build provenance cell");
    const verifiedAttestation = assertRecord(attestation, "artifact attestation");
    const cell = assertRecord(expectedCell, "native artifact cell");
    const hasInput = value.input !== undefined;
    const fields = SCHEMA.fields.buildProvenanceCell;
    assertExactKeys(
      value,
      hasInput ? [...fields, "input"] : fields,
      "native build provenance cell",
    );
    if (
      value.schemaVersion !== NATIVE_BUILD_PROVENANCE_SCHEMA_VERSION ||
      value.schemaVersion !== SCHEMA.buildProvenanceSchemaVersion ||
      value.packageName !== NATIVE_PACKAGE_NAME ||
      value.packageName !== SCHEMA.packageName ||
      value.crate !== NATIVE_CRATE_NAME ||
      value.crate !== SCHEMA.crate ||
      value.runtimeAbi !== SCHEMA.runtimeAbi ||
      value.aggregate === true ||
      value.cell !== cell.id ||
      value.target !== cell.target ||
      value.profile !== verifiedAttestation.build?.profile ||
      value.attestation !== cell.attestation ||
      hasInput !== requireInput
    ) {
      throw new Error("native provenance build metadata cell identity is invalid");
    }
    const artifact = assertCellDigest(value.artifact, "build provenance artifact", cell.artifact);
    if (
      artifact.sha256 !== verifiedAttestation.sha256 ||
      artifact.bytes !== verifiedAttestation.size
    )
      throw new Error("native provenance build metadata artifact is stale");

    const source = assertExactKeys(
      value.source,
      SCHEMA.fields.buildProvenanceSource,
      "build provenance source",
    );
    for (const field of SCHEMA.fields.buildProvenanceSource) {
      assertCellDigest(
        source[field],
        `build provenance source ${field}`,
        SCHEMA.paths.provenanceSource[field],
      );
    }

    const toolchain = assertExactKeys(
      value.toolchain,
      SCHEMA.fields.provenanceToolchain,
      "build provenance toolchain",
    );
    if (toolchain.rustc !== null && (typeof toolchain.rustc !== "string" || toolchain.rustc === ""))
      throw new Error("native provenance build metadata toolchain is invalid");

    const reproducibility = assertExactKeys(
      value.reproducibility,
      SCHEMA.fields.provenanceReproducibility,
      "build provenance reproducibility",
    );
    const rebuild = assertExactKeys(
      reproducibility.rebuild,
      SCHEMA.fields.provenanceRebuild,
      "build provenance rebuild",
    );
    if (
      typeof reproducibility.sourceDateEpoch !== "string" ||
      reproducibility.sourceDateEpoch === "" ||
      reproducibility.incremental !== false ||
      reproducibility.pathRemapPrefix !== "/sytui" ||
      typeof rebuild.checked !== "boolean" ||
      (rebuild.checked ? !SHA256_PATTERN.test(rebuild.sha256) : rebuild.sha256 !== null)
    )
      throw new Error("native provenance build metadata reproducibility is invalid");

    const notices = assertExactKeys(
      value.notices,
      SCHEMA.fields.provenanceNotices,
      "build provenance notices",
    );
    if (notices.required !== true || !Array.isArray(notices.files) || notices.files.length === 0)
      throw new Error("native provenance build metadata notices are incomplete");
    const noticePaths = notices.files.map(
      (record) => assertCellDigest(record, "build provenance notice").path,
    );
    const config = nativeArtifactConfig();
    if (
      canonicalJson(config.noticeFiles) !== canonicalJson(SCHEMA.paths.provenanceNoticeFiles) ||
      canonicalJson(noticePaths) !== canonicalJson(SCHEMA.paths.provenanceNoticeFiles)
    )
      throw new Error("native provenance build metadata notice paths are stale");

    const symbol = assertExactKeys(
      value.symbol,
      SCHEMA.fields.provenanceSymbol,
      "build provenance symbol",
    );
    if (
      symbol.symbol !== SCHEMA.nativeSymbol ||
      typeof symbol.tool !== "string" ||
      symbol.tool === ""
    )
      throw new Error("native provenance build metadata symbol is invalid");
    const load = assertExactKeys(value.load, SCHEMA.fields.provenanceLoad, "build provenance load");
    if (
      typeof load.performed !== "boolean" ||
      typeof load.reason !== "string" ||
      load.reason === ""
    )
      throw new Error("native provenance build metadata load is invalid");
    if (canonicalJson(value.install) !== canonicalJson(config.install))
      throw new Error("native provenance build metadata install policy is stale");

    const build = assertNativeBuildInputsShape(value.build, "build provenance build inputs");
    if (
      build.producer !== SCHEMA.build.producer ||
      !SCHEMA.build.profiles.includes(build.profile) ||
      typeof build.sourceDateEpoch !== "string" ||
      build.sourceDateEpoch === "" ||
      build.incremental !== false ||
      build.target !== cell.target ||
      build.cargoPackage !== NATIVE_CRATE_NAME ||
      canonicalJson(build.cargoArgs) !== canonicalJson([...SCHEMA.build.cargoArgs, cell.target]) ||
      canonicalJson(build) !== canonicalJson(verifiedAttestation.build)
    )
      throw new Error("native provenance build metadata build inputs are invalid");

    if (hasInput) {
      const input = assertExactKeys(
        value.input,
        SCHEMA.fields.buildProvenanceInput,
        "build provenance input records",
      );
      const inputArtifact = assertCellDigest(
        input.artifact,
        "build provenance input artifact",
        cell.artifact,
      );
      if (inputArtifact.sha256 !== artifact.sha256 || inputArtifact.bytes !== artifact.bytes)
        throw new Error("native provenance build metadata input artifact is stale");
      assertCellDigest(input.attestation, "build provenance input attestation", cell.attestation);
      assertCellDigest(
        input.artifactChecksum,
        "build provenance input artifact checksum",
        `${cell.artifact}.sha256`,
      );
      for (const field of SCHEMA.fields.attestationBuildRecords) {
        assertCellDigest(
          input[field],
          `build provenance input ${field}`,
          SCHEMA.paths.buildRecords[field],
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
          input.compatibilityAttestation,
          "build provenance input compatibility attestation",
          SCHEMA.paths.compatibilityAttestation,
        );
      }
    }
  }

  return { assertNativeBuildProvenanceCell };
}

function createDocumentValidator(context, assertNativeBuildProvenanceCell) {
  const { assertRecord, assertExactKeys, configCell, cellIdentity } = context;
  function assertNativeBuildProvenanceDocument(provenance) {
    const value = assertRecord(provenance, "native build provenance");
    if (value.aggregate === true) {
      assertExactKeys(
        value,
        SCHEMA.fields.buildProvenanceAggregate,
        "aggregate native build provenance",
      );
      if (!Array.isArray(value.cells) || value.cells.length === 0) {
        throw new Error("native provenance aggregate build metadata cells are incomplete");
      }
      const cellIds = new Set();
      for (const cell of value.cells) {
        const record = assertRecord(cell, "aggregate native build provenance cell");
        if (
          typeof record.cell !== "string" ||
          record.cell.length === 0 ||
          cellIds.has(record.cell)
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
        });
        cellIds.add(record.cell);
      }
      return value;
    }
    assertExactKeys(value, SCHEMA.fields.buildProvenanceCell, "native build provenance");
    return value;
  }

  return { assertNativeBuildProvenanceDocument };
}

export function createNativeProvenanceSchema(context) {
  const assertNativeBuildInputsShape = createBuildInputValidator(context);
  const attestation = createAttestationShapeValidator(context, assertNativeBuildInputsShape);
  const cell = createCellValidator(context, assertNativeBuildInputsShape);
  const document = createDocumentValidator(context, cell.assertNativeBuildProvenanceCell);
  return {
    ...attestation,
    ...cell,
    ...document,
  };
}
