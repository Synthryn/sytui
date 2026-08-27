function createBuildInputValidator(context) {
  const { nativeCrateName: NATIVE_CRATE_NAME, canonicalJson, assertExactKeys } = context;
  return function assertNativeBuildInputsShape(value, label) {
    const build = assertExactKeys(
      value,
      [
        "producer",
        "profile",
        "sourceDateEpoch",
        "incremental",
        "target",
        "cargoPackage",
        "cargoArgs",
        "cargo",
      ],
      label,
    );
    if (
      typeof build.producer !== "string" ||
      build.producer !== "packages/sytui-host-node/scripts/build-native.mjs" ||
      typeof build.profile !== "string" ||
      (build.profile !== "debug" && build.profile !== "release") ||
      typeof build.sourceDateEpoch !== "string" ||
      build.sourceDateEpoch === "" ||
      build.incremental !== false ||
      typeof build.target !== "string" ||
      build.target === "" ||
      typeof build.cargoPackage !== "string" ||
      build.cargoPackage !== NATIVE_CRATE_NAME ||
      !Array.isArray(build.cargoArgs) ||
      build.cargoArgs.length === 0 ||
      build.cargoArgs.some((argument) => typeof argument !== "string" || argument === "") ||
      canonicalJson(build.cargoArgs) !==
        canonicalJson([
          "build",
          "--locked",
          "--offline",
          "--package",
          NATIVE_CRATE_NAME,
          "--target",
          build.target,
        ])
    ) {
      throw new Error(`native provenance ${label} values are invalid`);
    }
    const cargo = assertExactKeys(
      build.cargo,
      ["offline", "source", "config", "directory"],
      `${label} cargo`,
    );
    if (
      cargo.offline !== true ||
      cargo.source !== "vendored-sources" ||
      cargo.config !== ".cargo/config.toml" ||
      cargo.directory !== "vendor"
    ) {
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
    assertRecord,
    assertExactKeys,
    assertSha256,
    assertDigestRecord,
    assertNativeBuildInputRecords,
    configCell,
    cellIdentity,
  } = context;
  function assertAttestationShape(attestation, root = repositoryRoot) {
    assertExactKeys(
      attestation,
      [
        "schemaVersion",
        "packageName",
        "crate",
        "artifact",
        "size",
        "sha256",
        "cell",
        "target",
        "nodeApi",
        "sourceRevision",
        "sourceTreeSha256",
        "nativeBuildInputs",
        "source",
        "spec",
        "dependencyInventorySha256",
        "noticeSha256",
        "noticeFiles",
        "manifestSha256",
        "checksumsSha256",
        "nativeBuildProvenanceSha256",
        "build",
        "buildRecords",
      ],
      "artifact attestation",
    );
    if (
      attestation?.schemaVersion !== "0.2" ||
      attestation.packageName !== NATIVE_PACKAGE_NAME ||
      attestation.crate !== NATIVE_CRATE_NAME ||
      typeof attestation.artifact !== "string"
    ) {
      throw new Error("native provenance artifact identity is invalid");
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
      attestation.nodeApi?.abi !== `node-api-${String(NATIVE_API_VERSION)}` ||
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
    if (cell.abi !== `node-api-${String(NATIVE_API_VERSION)}`)
      throw new Error("native provenance artifact cell ABI is invalid");
    const target = assertExactKeys(
      attestation.target,
      ["triple", "platform", "arch", "libc"],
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
    const nodeApi = assertExactKeys(attestation.nodeApi, ["abi", "version"], "Node-API identity");
    if (
      nodeApi.abi !== `node-api-${String(NATIVE_API_VERSION)}` ||
      nodeApi.version !== NATIVE_API_VERSION
    ) {
      throw new Error("native provenance Node-API ABI is invalid");
    }
    const source = assertExactKeys(
      attestation.source,
      [
        "config",
        "cargoLock",
        "buildScript",
        "provenanceScript",
        "nativeSliceManifest",
        "specManifest",
        "dependencyInventory",
        "licenseSourceManifest",
        "notice",
      ],
      "artifact source",
    );
    for (const field of Object.keys(source))
      assertDigestRecord(source[field], `artifact source ${field}`);
    const spec = assertExactKeys(
      attestation.spec,
      [
        "contractId",
        "contractRevision",
        "specRevision",
        "nativeManifestDigest",
        "specManifestDigest",
      ],
      "artifact spec",
    );
    if (
      typeof spec.contractId !== "string" ||
      typeof spec.contractRevision !== "string" ||
      typeof spec.specRevision !== "string"
    ) {
      throw new Error("native provenance artifact spec identity is invalid");
    }
    assertSha256(spec.nativeManifestDigest, "native spec manifest digest");
    assertSha256(spec.specManifestDigest, "spec manifest digest");
    if (!Array.isArray(attestation.noticeFiles) || attestation.noticeFiles.length === 0)
      throw new Error("native provenance artifact notices are incomplete");
    for (const record of attestation.noticeFiles)
      assertDigestRecord(record, "artifact notice file");
    assertNativeBuildInputRecords(attestation.nativeBuildInputs, root);
    const buildRecords = assertExactKeys(
      attestation.buildRecords,
      ["manifest", "checksums", "provenance"],
      "native provenance build records",
    );
    for (const field of ["manifest", "checksums", "provenance"])
      assertDigestRecord(buildRecords[field], `native provenance build record ${field}`);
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
    nativeApiVersion: NATIVE_API_VERSION,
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
    const fields = [
      "schemaVersion",
      "packageName",
      "crate",
      "runtimeAbi",
      "cell",
      "target",
      "profile",
      "attestation",
      "artifact",
      "source",
      "toolchain",
      "reproducibility",
      "notices",
      "symbol",
      "load",
      "build",
      "install",
    ];
    assertExactKeys(
      value,
      hasInput ? [...fields, "input"] : fields,
      "native build provenance cell",
    );
    if (
      value.schemaVersion !== NATIVE_BUILD_PROVENANCE_SCHEMA_VERSION ||
      value.packageName !== NATIVE_PACKAGE_NAME ||
      value.crate !== NATIVE_CRATE_NAME ||
      value.runtimeAbi !== `node-api-${String(NATIVE_API_VERSION)}` ||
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
      ["config", "cargoLock"],
      "build provenance source",
    );
    assertCellDigest(
      source.config,
      "build provenance source config",
      "packages/sytui-host-node/native-artifacts.json",
    );
    assertCellDigest(source.cargoLock, "build provenance source Cargo.lock", "Cargo.lock");

    const toolchain = assertExactKeys(value.toolchain, ["rustc"], "build provenance toolchain");
    if (toolchain.rustc !== null && (typeof toolchain.rustc !== "string" || toolchain.rustc === ""))
      throw new Error("native provenance build metadata toolchain is invalid");

    const reproducibility = assertExactKeys(
      value.reproducibility,
      ["sourceDateEpoch", "incremental", "pathRemapPrefix", "rebuild"],
      "build provenance reproducibility",
    );
    const rebuild = assertExactKeys(
      reproducibility.rebuild,
      ["checked", "sha256"],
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
      ["required", "files"],
      "build provenance notices",
    );
    if (notices.required !== true || !Array.isArray(notices.files) || notices.files.length === 0)
      throw new Error("native provenance build metadata notices are incomplete");
    const noticePaths = notices.files.map(
      (record) => assertCellDigest(record, "build provenance notice").path,
    );
    const config = nativeArtifactConfig();
    if (canonicalJson(noticePaths) !== canonicalJson(config.noticeFiles))
      throw new Error("native provenance build metadata notice paths are stale");

    const symbol = assertExactKeys(value.symbol, ["tool", "symbol"], "build provenance symbol");
    if (
      symbol.symbol !== "napi_register_module_v1" ||
      typeof symbol.tool !== "string" ||
      symbol.tool === ""
    )
      throw new Error("native provenance build metadata symbol is invalid");
    const load = assertExactKeys(value.load, ["performed", "reason"], "build provenance load");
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
      build.producer !== "packages/sytui-host-node/scripts/build-native.mjs" ||
      (build.profile !== "debug" && build.profile !== "release") ||
      typeof build.sourceDateEpoch !== "string" ||
      build.sourceDateEpoch === "" ||
      build.incremental !== false ||
      build.target !== cell.target ||
      build.cargoPackage !== NATIVE_CRATE_NAME ||
      canonicalJson(build.cargoArgs) !==
        canonicalJson([
          "build",
          "--locked",
          "--offline",
          "--package",
          NATIVE_CRATE_NAME,
          "--target",
          cell.target,
        ]) ||
      canonicalJson(build) !== canonicalJson(verifiedAttestation.build)
    )
      throw new Error("native provenance build metadata build inputs are invalid");

    if (hasInput) {
      const input = assertExactKeys(
        value.input,
        [
          "artifact",
          "attestation",
          "artifactChecksum",
          "manifest",
          "checksums",
          "provenance",
          "compatibilityAttestation",
        ],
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
      if (input.artifactChecksum !== null) {
        assertCellDigest(
          input.artifactChecksum,
          "build provenance input artifact checksum",
          `${cell.artifact}.sha256`,
        );
      }
      for (const field of ["manifest", "checksums", "provenance"])
        assertCellDigest(
          input[field],
          `build provenance input ${field}`,
          `dist/native/${field}.json`,
        );
      if (input.compatibilityAttestation !== null) {
        if (cell.artifact !== nativeArtifactConfig().compatibilityArtifact) {
          throw new Error("native provenance compatibility attestation is unexpected");
        }
        assertCellDigest(
          input.compatibilityAttestation,
          "build provenance input compatibility attestation",
          "dist/native/provenance-attestation.json",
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
        [
          "schemaVersion",
          "packageName",
          "crate",
          "runtimeAbi",
          "aggregate",
          "cell",
          "target",
          "profile",
          "source",
          "toolchain",
          "reproducibility",
          "notices",
          "artifact",
          "cells",
          "symbol",
          "load",
          "install",
        ],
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
    assertExactKeys(
      value,
      [
        "schemaVersion",
        "packageName",
        "crate",
        "runtimeAbi",
        "cell",
        "target",
        "profile",
        "attestation",
        "source",
        "toolchain",
        "reproducibility",
        "notices",
        "artifact",
        "symbol",
        "load",
        "build",
        "install",
      ],
      "native build provenance",
    );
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
