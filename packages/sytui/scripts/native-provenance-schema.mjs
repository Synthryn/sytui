import provenanceSchema from "../../sytui-host-node/native-provenance-schema.json" with { type: "json" };
import { createHash } from "node:crypto";
import { join } from "node:path";

export const SPDX_IDS = Object.freeze([
  "0BSD",
  "Apache-2.0 WITH LLVM-exception",
  "Apache-2.0",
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

const DEFAULT_SCHEMA = provenanceSchema;

const AGGREGATE_INVARIANT_FIELDS = ["source", "notices", "install"];
const REPRODUCIBILITY_SEMANTIC_FIELDS = ["sourceDateEpoch", "incremental", "pathRemapPrefix"];
const AGGREGATE_FIRST_CELL_FIELDS = ["toolchain", "reproducibility", "glibc", "symbol", "load"];
const AGGREGATE_CELL_RECORD_FIELDS = [
  "cell",
  "target",
  "artifact",
  "attestation",
  "sha256",
  "bytes",
  "available",
];

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function compareOrdinal(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function versionParts(value) {
  if (typeof value !== "string" || !/^\d+(?:\.\d+)+$/u.test(value)) return null;
  const parts = value.split(".").map(Number);
  return parts.every((part) => Number.isSafeInteger(part) && part >= 0) ? parts : null;
}

function compareVersions(left, right) {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function windowsProducerDigest(files) {
  const hash = createHash("sha256");
  for (const file of files) hash.update(`${file.path}\0${file.sha256}\0${String(file.bytes)}\0`);
  return hash.digest("hex");
}

function windowsProducerPaths(configuration) {
  return [
    ...configuration.driverFiles.map((name) => `bin/${name}`),
    ...configuration.msvcLibraries.map((name) => `lib/msvc/${name}`),
    ...configuration.sdkUmLibraries.map((name) => `lib/um/${name}`),
    ...configuration.sdkUcrtLibraries.map((name) => `lib/ucrt/${name}`),
  ].toSorted(compareOrdinal);
}

function darwinProducerDigest(files) {
  const hash = createHash("sha256");
  for (const file of files) hash.update(`${file.path}\0${file.sha256}\0${String(file.bytes)}\0`);
  return hash.digest("hex");
}

function darwinTargetArch(target) {
  if (target === "aarch64-apple-darwin") return "arm64";
  if (target === "x86_64-apple-darwin") return "x64";
  return null;
}

function createBuildInputValidator(context) {
  const schema = context.provenanceSchema ?? DEFAULT_SCHEMA;
  const {
    nativeCrateName: NATIVE_CRATE_NAME,
    sha256Pattern: SHA256_PATTERN,
    canonicalJson,
    assertExactKeys,
    assertDigestRecord,
  } = context;
  const validCargoBuildArguments = (value, target) => {
    const expected = [...schema.build.cargoArgs, target];
    if (!Array.isArray(value)) return false;
    if (canonicalJson(value) === canonicalJson(expected)) return true;
    if (
      value.length !== expected.length + 2 ||
      !expected.every((argument, index) => value[index] === argument) ||
      value[expected.length] !== "--jobs"
    ) {
      return false;
    }
    const jobs = value[expected.length + 1];
    if (typeof jobs !== "string" || !/^[1-9][0-9]*$/u.test(jobs)) return false;
    const parsed = Number(jobs);
    return (
      Number.isSafeInteger(parsed) &&
      parsed >= schema.build.cargoJobs.minimum &&
      parsed <= schema.build.cargoJobs.maximum
    );
  };
  return function assertNativeBuildInputsShape(value, label) {
    const build = assertExactKeys(value, schema.fields.buildInputs, label);
    if (
      typeof build.producer !== "string" ||
      build.producer !== schema.build.producer ||
      typeof build.profile !== "string" ||
      !schema.build.profiles.includes(build.profile) ||
      typeof build.sourceDateEpoch !== "string" ||
      build.sourceDateEpoch === "" ||
      build.incremental !== false ||
      typeof build.target !== "string" ||
      build.target === "" ||
      typeof build.cargoPackage !== "string" ||
      build.cargoPackage !== schema.crate ||
      build.cargoPackage !== NATIVE_CRATE_NAME ||
      !Array.isArray(build.cargoArgs) ||
      build.cargoArgs.length === 0 ||
      build.cargoArgs.some((argument) => typeof argument !== "string" || argument === "") ||
      !validCargoBuildArguments(build.cargoArgs, build.target)
    ) {
      throw new Error(`native provenance ${label} values are invalid`);
    }
    const cargo = assertExactKeys(build.cargo, Object.keys(schema.build.cargo), `${label} cargo`);
    if (canonicalJson(cargo) !== canonicalJson(schema.build.cargo)) {
      throw new Error(`native provenance ${label} cargo source is invalid`);
    }
    const windowsTarget = schema.build.windowsMsvc?.targets?.[build.target];
    const darwinArch = darwinTargetArch(build.target);
    if (darwinArch !== null) {
      const configuration = schema.build.darwinApple;
      const linker = assertExactKeys(
        build.linker,
        schema.fields.darwinProducer,
        `${label} Darwin producer`,
      );
      const xcode = assertExactKeys(
        linker.xcode,
        schema.fields.darwinProducerXcode,
        `${label} Darwin Xcode identity`,
      );
      const sdk = assertExactKeys(
        linker.sdk,
        schema.fields.darwinProducerSdk,
        `${label} Darwin SDK identity`,
      );
      if (
        configuration === undefined ||
        linker.kind !== "apple-clang" ||
        linker.targetArch !== darwinArch ||
        (xcode.kind !== "xcode" && xcode.kind !== "command-line-tools") ||
        typeof xcode.version !== "string" ||
        !/^\d+(?:\.\d+){1,3}$/u.test(xcode.version) ||
        typeof xcode.build !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(xcode.build) ||
        sdk.name !== configuration.sdk ||
        typeof sdk.version !== "string" ||
        !/^\d+(?:\.\d+){1,3}$/u.test(sdk.version) ||
        typeof sdk.build !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(sdk.build) ||
        !Array.isArray(linker.signatures) ||
        linker.signatures.length !== configuration.signatureFiles.length ||
        linker.signatures.some((signature) => {
          const record = assertExactKeys(
            signature,
            schema.fields.darwinProducerSignature,
            `${label} Darwin producer signature`,
          );
          return (
            typeof record.path !== "string" ||
            typeof record.identifier !== "string" ||
            record.identifier === "" ||
            typeof record.teamIdentifier !== "string" ||
            record.teamIdentifier === "" ||
            typeof record.cdhash !== "string" ||
            !/^[a-f0-9]+$/u.test(record.cdhash) ||
            typeof record.authority !== "string" ||
            record.authority === ""
          );
        }) ||
        canonicalJson(linker.signatures.map(({ path }) => path)) !==
          canonicalJson(configuration.signatureFiles) ||
        !Array.isArray(linker.files)
      ) {
        throw new Error(`native provenance ${label} Darwin producer identity is invalid`);
      }
      const files = linker.files.map((file) =>
        assertDigestRecord(file, `${label} Darwin producer file`),
      );
      if (
        canonicalJson(files.map(({ path }) => path)) !==
          canonicalJson(configuration.requiredFiles) ||
        !SHA256_PATTERN.test(linker.sha256 ?? "") ||
        linker.sha256 !== darwinProducerDigest(files)
      ) {
        throw new Error(`native provenance ${label} Darwin producer files are invalid`);
      }
    } else if (windowsTarget === undefined) {
      const expectedLinker =
        schema.build.cargo.gnuTargetConfigurations?.[build.target] ??
        schema.build.cargo.targetConfigurations?.[build.target] ??
        null;
      if (canonicalJson(build.linker) !== canonicalJson(expectedLinker)) {
        throw new Error(`native provenance ${label} linker identity is invalid`);
      }
    } else {
      const linker = assertExactKeys(
        build.linker,
        schema.fields.windowsProducer,
        `${label} Windows producer`,
      );
      if (
        linker.kind !== "windows-msvc" ||
        linker.targetArch !== windowsTarget.arch ||
        typeof linker.toolsetVersion !== "string" ||
        !/^\d+(?:\.\d+){2,3}$/u.test(linker.toolsetVersion) ||
        typeof linker.sdkVersion !== "string" ||
        !/^\d+(?:\.\d+){2,3}$/u.test(linker.sdkVersion) ||
        !Array.isArray(linker.signatures) ||
        linker.signatures.length !== schema.build.windowsMsvc.driverFiles.length ||
        linker.signatures.some((signature) => {
          const record = assertExactKeys(
            signature,
            schema.fields.windowsProducerSignature,
            `${label} Windows producer signature`,
          );
          return (
            typeof record.path !== "string" ||
            typeof record.subject !== "string" ||
            record.subject === "" ||
            !SHA256_PATTERN.test(record.signerSha256 ?? "") ||
            !schema.build.windowsMsvc.codeSigning.rootSha256.includes(record.rootSha256)
          );
        }) ||
        canonicalJson(linker.signatures.map(({ path }) => path)) !==
          canonicalJson(
            schema.build.windowsMsvc.driverFiles
              .map((name) => `bin/${name}`)
              .toSorted(compareOrdinal),
          ) ||
        !Array.isArray(linker.files)
      ) {
        throw new Error(`native provenance ${label} Windows producer identity is invalid`);
      }
      const expectedPaths = windowsProducerPaths(schema.build.windowsMsvc);
      const actualPaths = linker.files.map(
        (file) => assertDigestRecord(file, `${label} Windows producer file`).path,
      );
      if (
        canonicalJson(actualPaths) !== canonicalJson(expectedPaths) ||
        !SHA256_PATTERN.test(linker.sha256 ?? "") ||
        linker.sha256 !== windowsProducerDigest(linker.files)
      ) {
        throw new Error(`native provenance ${label} Windows producer files are invalid`);
      }
    }
    const toolchain = assertExactKeys(
      build.toolchain,
      schema.fields.producerToolchain,
      `${label} producer toolchain`,
    );
    const expectedToolchain = schema.producerToolchains?.[build.target];
    if (
      typeof toolchain.channel !== "string" ||
      toolchain.channel === "" ||
      typeof toolchain.host !== "string" ||
      toolchain.host === "" ||
      toolchain.target !== build.target ||
      !SHA256_PATTERN.test(toolchain.cargoSha256 ?? "") ||
      !SHA256_PATTERN.test(toolchain.rustcSha256 ?? "") ||
      toolchain.sysroot !== `${toolchain.channel}-${toolchain.host}` ||
      !SHA256_PATTERN.test(toolchain.toolchainTreeSha256 ?? "") ||
      !SHA256_PATTERN.test(toolchain.targetRustStdTreeSha256 ?? "") ||
      canonicalJson(toolchain) !== canonicalJson(expectedToolchain)
    ) {
      throw new Error(`native provenance ${label} producer toolchain is invalid`);
    }
    return build;
  };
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

  function assertExactArtifactChecksums(manifest, checksums) {
    const manifestRecords = manifest.artifacts;
    if (!Array.isArray(checksums.artifacts)) {
      throw new Error("native provenance aggregate artifact checksums are missing");
    }
    if (!Array.isArray(manifestRecords)) {
      throw new Error("native provenance aggregate manifest artifacts are missing");
    }
    const expected = new Map();
    for (const value of manifestRecords) {
      const manifestRecord = assertExactKeys(
        value,
        AGGREGATE_CELL_RECORD_FIELDS,
        "aggregate manifest artifact record",
      );
      if (manifestRecord.available !== true) continue;
      if (typeof manifestRecord.artifact !== "string" || expected.has(manifestRecord.artifact)) {
        throw new Error("native provenance aggregate artifact paths are duplicated");
      }
      expected.set(manifestRecord.artifact, manifestRecord);
    }
    if (checksums.artifacts.length !== expected.size) {
      throw new Error(
        "native provenance aggregate artifact checksums are not an exact one-to-one set",
      );
    }
    const seen = new Set();
    for (const value of checksums.artifacts) {
      const record = assertExactKeys(
        value,
        ["path", "sha256", "bytes"],
        "aggregate artifact checksum record",
      );
      if (
        typeof record.path !== "string" ||
        seen.has(record.path) ||
        !SHA256_PATTERN.test(record.sha256) ||
        !Number.isSafeInteger(record.bytes) ||
        record.bytes < 1
      ) {
        throw new Error(
          "native provenance aggregate artifact checksums are malformed or duplicated",
        );
      }
      const expectedRecord = expected.get(record.path);
      if (
        expectedRecord === undefined ||
        record.sha256 !== expectedRecord.sha256 ||
        record.bytes !== expectedRecord.bytes
      ) {
        throw new Error(
          "native provenance aggregate artifact checksums are not an exact one-to-one set",
        );
      }
      seen.add(record.path);
    }
    if (seen.size !== expected.size) {
      throw new Error(
        "native provenance aggregate artifact checksums are not an exact one-to-one set",
      );
    }
  }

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
    if (!isRecord(config) || !Array.isArray(config.cells) || config.cells.length === 0) {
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
    const provenanceRecords = recordsByCell(provenance.cells, cells, "build metadata cells");
    assertExactArtifactChecksums(manifest, checksums);
    for (const cell of cells) {
      const manifestRecord = manifestRecords.get(cell.id);
      const checksumRecord = checksumRecords.get(cell.id);
      const provenanceRecord = provenanceRecords.get(cell.id);
      if (
        manifestRecord?.available !== true ||
        manifestRecord.target !== cell.target ||
        manifestRecord.artifact !== cell.artifact ||
        manifestRecord.attestation !== cell.attestation ||
        checksumRecord?.available !== true ||
        checksumRecord.target !== cell.target ||
        checksumRecord.artifact !== cell.artifact ||
        checksumRecord.attestation !== cell.attestation ||
        checksumRecord.sha256 !== manifestRecord.sha256 ||
        checksumRecord.bytes !== manifestRecord.bytes ||
        provenanceRecord.target !== cell.target ||
        provenanceRecord.attestation !== cell.attestation ||
        provenanceRecord.artifact?.path !== cell.artifact ||
        provenanceRecord.artifact.sha256 !== manifestRecord.sha256 ||
        provenanceRecord.artifact.bytes !== manifestRecord.bytes
      ) {
        throw new Error(`native provenance aggregate cell ${cell.id} is incomplete`);
      }
      assertReproducibility(provenanceRecord, `${cell.id} build metadata`);
    }
    return Object.freeze(cells);
  }

  return { assertNativeAggregateRecords, assertExactArtifactChecksums };
}

function createNoticeBindingValidator(context) {
  const schema = context.provenanceSchema ?? DEFAULT_SCHEMA;
  const { canonicalJson, assertDigestRecord } = context;
  return function canonicalNoticeBinding(noticeRoot, canonicalRoot) {
    const records = (root) =>
      schema.paths.provenanceNoticeFiles.map((path) =>
        assertDigestRecord(
          context.digestRecord(join(root, path), root),
          `canonical notice ${path}`,
        ),
      );
    const canonical = records(canonicalRoot);
    const actual = records(noticeRoot);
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
