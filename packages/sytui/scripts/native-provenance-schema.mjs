import { join } from "node:path";
import { createAggregateCandidateValidator } from "./native-provenance-schema-aggregate.mjs";
import {
  createCellValidator,
  createProvenanceMetadataValidator,
} from "./native-provenance-schema-cell.mjs";
import {
  DEFAULT_SCHEMA,
  AGGREGATE_INVARIANT_FIELDS,
  REPRODUCIBILITY_SEMANTIC_FIELDS,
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

/** Only a development build carries the mark, and every consumer refuses it unless it opts in. */
function attestationFields(schema, attestation, allowDevelopment) {
  if (attestation?.development === undefined) return schema.fields.attestation;
  if (attestation.development !== true) {
    throw new Error("native provenance artifact development mark is invalid");
  }
  if (!allowDevelopment) {
    throw new Error(
      "native provenance artifact is from a development build (development: true); it is never staged or published",
    );
  }
  return [...schema.fields.attestation, "development"];
}

function assertAttestationHeader(
  context,
  schema,
  attestation,
  assertNativeBuildInputsShape,
  allowDevelopment,
) {
  const { assertExactKeys, assertSha256 } = context;
  assertExactKeys(
    attestation,
    attestationFields(schema, attestation, allowDevelopment),
    "artifact attestation",
  );
  if (
    attestation.schemaVersion !== schema.schemaVersion ||
    attestation.packageName !== schema.packageName ||
    attestation.packageName !== context.nativePackageName ||
    attestation.crate !== schema.crate ||
    attestation.crate !== context.nativeCrateName ||
    typeof attestation.artifact !== "string"
  ) {
    throw new Error("native provenance artifact identity is invalid");
  }
  if (
    typeof attestation.sourceRevision !== "string" ||
    !context.sourceRevisionPattern.test(attestation.sourceRevision)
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
    attestation.nodeApi.version !== context.nativeApiVersion
  )
    throw new Error("native provenance Node-API ABI is invalid");
}

function assertAttestationCellAndTarget(context, schema, attestation, root) {
  const { assertRecord, assertExactKeys, configCell, cellIdentity } = context;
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
  assertExactKeys(attestation.nodeApi, schema.fields.attestationNodeApi, "Node-API identity");
}

function assertAttestationSourceAndSpec(context, schema, attestation) {
  const { assertExactKeys, assertSha256, assertDigestRecord } = context;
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
}

function assertAttestationRecords(context, schema, attestation) {
  const { canonicalJson, assertExactKeys, assertDigestRecord } = context;
  if (
    !Array.isArray(attestation.noticeFiles) ||
    canonicalJson(attestation.noticeFiles.map((record) => record?.path)) !==
      canonicalJson(schema.paths.attestationNoticeFiles)
  )
    throw new Error("native provenance artifact notices are incomplete");
  for (const record of attestation.noticeFiles) assertDigestRecord(record, "artifact notice file");
  if (attestation.noticeFiles.some((record) => record.sha256 !== attestation.noticeSha256))
    throw new Error("native provenance artifact notice digest is stale");
  context.assertNativeBuildInputRecordsShape(attestation.nativeBuildInputs);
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

function createAttestationShapeValidator(context, assertNativeBuildInputsShape) {
  const schema = context.provenanceSchema ?? DEFAULT_SCHEMA;
  function assertAttestationShape(
    attestation,
    root = context.repositoryRoot,
    { allowDevelopment = false } = {},
  ) {
    assertAttestationHeader(
      context,
      schema,
      attestation,
      assertNativeBuildInputsShape,
      allowDevelopment,
    );
    assertAttestationCellAndTarget(context, schema, attestation, root);
    assertAttestationSourceAndSpec(context, schema, attestation);
    assertAttestationRecords(context, schema, attestation);
  }

  return { assertAttestationShape };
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
