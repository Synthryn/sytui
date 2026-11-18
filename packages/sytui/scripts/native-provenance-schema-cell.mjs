import {
  DEFAULT_SCHEMA,
  REPRODUCIBILITY_SEMANTIC_FIELDS,
  AGGREGATE_INVARIANT_FIELDS,
  compareVersions,
  isRecord,
  versionParts,
} from "./native-provenance-build-inputs.mjs";

function assertCellDigest(context, record, label, expectedPath) {
  context.assertDigestRecord(record, label);
  if (expectedPath !== undefined && record.path !== expectedPath)
    throw new Error(`native provenance ${label} path is stale`);
  return record;
}

function assertMetadataReproducibility(context, schema, value, label, artifact) {
  const { assertExactKeys } = context;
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
    (rebuild.checked ? !context.sha256Pattern.test(rebuild.sha256) : rebuild.sha256 !== null)
  )
    throw new Error(`native provenance ${label} reproducibility is invalid`);
  if (rebuild.checked && rebuild.sha256 !== artifact.sha256)
    throw new Error(`native provenance ${label} reproducibility does not match artifact`);
  return reproducibility;
}

function assertMetadataNotices(context, schema, value, label, noticeBinding) {
  const { canonicalJson, assertExactKeys, nativeArtifactConfig } = context;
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
  if (
    canonicalJson(nativeArtifactConfig().noticeFiles) !==
      canonicalJson(schema.paths.provenanceNoticeFiles) ||
    canonicalJson(noticePaths) !== canonicalJson(schema.paths.provenanceNoticeFiles)
  )
    throw new Error(`native provenance ${label} notice paths are stale`);
  if (
    noticeBinding !== undefined &&
    canonicalJson(notices.files) !== canonicalJson(noticeBinding)
  ) {
    throw new Error(`native provenance ${label} notice binding is stale`);
  }
  return notices;
}

function assertMetadataGlibc(context, schema, value, label) {
  const gnuConfiguration = schema.build.cargo.gnuTargetConfigurations?.[value.target];
  if (gnuConfiguration === undefined) {
    if (value.glibc !== null) throw new Error(`native provenance ${label} GLIBC ABI is invalid`);
    return;
  }
  const glibc = context.assertExactKeys(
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

export function createProvenanceMetadataValidator(context) {
  const schema = context.provenanceSchema ?? DEFAULT_SCHEMA;
  const { canonicalJson, assertExactKeys, nativeArtifactConfig } = context;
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

    const reproducibility = assertMetadataReproducibility(context, schema, value, label, artifact);
    const notices = assertMetadataNotices(context, schema, value, label, noticeBinding);
    assertMetadataGlibc(context, schema, value, label);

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
    if (canonicalJson(value.install) !== canonicalJson(nativeArtifactConfig().install))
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

function assertCellIdentity(context, schema, value, cell, verifiedAttestation, shape) {
  if (
    value.schemaVersion !== context.nativeBuildProvenanceSchemaVersion ||
    value.schemaVersion !== schema.buildProvenanceSchemaVersion ||
    value.packageName !== context.nativePackageName ||
    value.packageName !== schema.packageName ||
    value.crate !== context.nativeCrateName ||
    value.crate !== schema.crate ||
    value.runtimeAbi !== schema.runtimeAbi ||
    value.aggregate === true ||
    value.cell !== cell.id ||
    value.target !== cell.target ||
    value.profile !== verifiedAttestation.build?.profile ||
    value.attestation !== cell.attestation ||
    shape.hasInput !== shape.requireInput
  ) {
    throw new Error("native provenance build metadata cell identity is invalid");
  }
}

function assertCellBuildInputs(context, schema, args) {
  const { value, cell, verifiedAttestation, reproducibility, assertNativeBuildInputsShape } = args;
  const build = assertNativeBuildInputsShape(value.build, "build provenance build inputs");
  if (
    build.producer !== schema.build.producer ||
    !schema.build.profiles.includes(build.profile) ||
    typeof build.sourceDateEpoch !== "string" ||
    build.sourceDateEpoch === "" ||
    build.incremental !== false ||
    build.target !== cell.target ||
    build.cargoPackage !== context.nativeCrateName ||
    context.canonicalJson(build) !== context.canonicalJson(verifiedAttestation.build)
  )
    throw new Error("native provenance build metadata build inputs are invalid");
  if (
    reproducibility.sourceDateEpoch !== build.sourceDateEpoch ||
    reproducibility.incremental !== build.incremental
  )
    throw new Error("native provenance build metadata reproducibility is stale");
}

function assertCellSourceBinding(context, schema, source, verifiedAttestation, sourceBinding) {
  if (sourceBinding === undefined && verifiedAttestation.source === undefined) return;
  const attestationSource =
    sourceBinding === undefined
      ? context.assertExactKeys(
          verifiedAttestation.source,
          schema.fields.attestationSource,
          "artifact source",
        )
      : context.assertExactKeys(
          sourceBinding,
          schema.fields.buildProvenanceSource,
          "provenance source binding",
        );
  for (const field of schema.fields.buildProvenanceSource) {
    if (context.canonicalJson(source[field]) !== context.canonicalJson(attestationSource[field])) {
      throw new Error("native provenance build metadata source binding is stale");
    }
  }
}

function assertCellNoticeBinding(context, notices, verifiedAttestation, noticeBinding) {
  const { canonicalJson } = context;
  if (
    Array.isArray(noticeBinding) ||
    (noticeBinding === undefined &&
      verifiedAttestation.noticeFiles === undefined &&
      verifiedAttestation.noticeSha256 === undefined)
  )
    return;
  const attestationNotice =
    noticeBinding ??
    (Array.isArray(verifiedAttestation.noticeFiles) && verifiedAttestation.noticeFiles.length === 1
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

function assertCellInputRecords(context, schema, value, cell, artifact) {
  const input = context.assertExactKeys(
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
  const compatibilityCell = cell.artifact === context.nativeArtifactConfig().compatibilityArtifact;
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

export function createCellValidator(
  context,
  assertNativeBuildInputsShape,
  assertProvenanceMetadata,
) {
  const schema = context.provenanceSchema ?? DEFAULT_SCHEMA;
  const { canonicalJson, assertRecord, assertExactKeys } = context;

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
    assertCellIdentity(context, schema, value, cell, verifiedAttestation, {
      hasInput,
      requireInput,
    });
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

    assertCellBuildInputs(context, schema, {
      value,
      cell,
      verifiedAttestation,
      reproducibility,
      assertNativeBuildInputsShape,
    });
    assertCellSourceBinding(context, schema, source, verifiedAttestation, sourceBinding);
    if (reproducibilityBinding !== undefined) {
      for (const field of REPRODUCIBILITY_SEMANTIC_FIELDS) {
        if (
          canonicalJson(reproducibility[field]) !== canonicalJson(reproducibilityBinding[field])
        ) {
          throw new Error("native provenance build metadata reproducibility binding is stale");
        }
      }
    }
    assertCellNoticeBinding(context, notices, verifiedAttestation, noticeBinding);
    if (metadataBinding !== undefined)
      assertProvenanceInvariantBinding(value, metadataBinding, "build metadata", canonicalJson);
    if (hasInput) assertCellInputRecords(context, schema, value, cell, artifact);
  }

  return { assertNativeBuildProvenanceCell, assertProvenanceMetadata };
}
