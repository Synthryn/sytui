import { assertAggregateArtifactChecksums } from "./native-provenance-format.mjs";
import {
  AGGREGATE_CELL_RECORD_FIELDS,
  DEFAULT_SCHEMA,
  isRecord,
} from "./native-provenance-build-inputs.mjs";

function recordsByCell(context, records, cells, label, fields) {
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
        : context.assertExactKeys(record, fields, `aggregate ${label} record`);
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

function assertReproducibility(context, value, label) {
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
    !context.sha256Pattern.test(rebuild.sha256)
  ) {
    throw new Error(`native provenance aggregate ${label} reproducibility is incomplete`);
  }
  if (rebuild.sha256 !== value.artifact?.sha256) {
    throw new Error(`native provenance aggregate ${label} reproducibility does not match artifact`);
  }
}

function assertAggregateInputs({ config, manifest, provenance }) {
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
}

function assertConfiguredCells(context, config) {
  const cells = config.cells.map((cell) => context.assertRecord(cell, "native artifact cell"));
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
    throw new Error("native provenance required release cells are missing, unknown or duplicated");
  }
  return { cells, requiredIds: new Set(required) };
}

function assertAggregateIdentity(context, schema, { config, manifest, checksums, provenance }) {
  if (
    manifest.schemaVersion !== config.schemaVersion ||
    manifest.packageName !== config.packageName ||
    manifest.crate !== config.crate ||
    manifest.runtimeAbi !== config.runtimeAbi ||
    context.canonicalJson(manifest.cells) !== context.canonicalJson(config.cells)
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
}

function assertAggregateCell(cell, requiredIds, records) {
  const { manifestRecord, checksumRecord, provenanceRecord } = records;
  const incomplete = () => new Error(`native provenance aggregate cell ${cell.id} is incomplete`);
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
    throw incomplete();
  }
  if (!manifestRecord.available) {
    if (
      requiredIds.has(cell.id) ||
      manifestRecord.sha256 !== null ||
      manifestRecord.bytes !== null
    ) {
      throw incomplete();
    }
    return false;
  }
  if (
    provenanceRecord?.target !== cell.target ||
    provenanceRecord.attestation !== cell.attestation ||
    provenanceRecord.artifact?.path !== cell.artifact ||
    provenanceRecord.artifact.sha256 !== manifestRecord.sha256 ||
    provenanceRecord.artifact.bytes !== manifestRecord.bytes
  ) {
    throw incomplete();
  }
  return true;
}

export function createAggregateCandidateValidator(context) {
  const schema = context.provenanceSchema ?? DEFAULT_SCHEMA;

  const assertExactArtifactChecksums = (manifest, checksums) =>
    assertAggregateArtifactChecksums(context, manifest, checksums, AGGREGATE_CELL_RECORD_FIELDS);

  function assertNativeAggregateRecords(input = {}) {
    const { manifest, checksums, provenance } = input;
    assertAggregateInputs(input);
    const { cells, requiredIds } = assertConfiguredCells(context, input.config);
    assertAggregateIdentity(context, schema, input);
    assertReproducibility(context, provenance, "build metadata");
    const manifestRecords = recordsByCell(
      context,
      manifest.artifacts,
      cells,
      "manifest records",
      AGGREGATE_CELL_RECORD_FIELDS,
    );
    const checksumRecords = recordsByCell(
      context,
      checksums.cells,
      cells,
      "checksum records",
      AGGREGATE_CELL_RECORD_FIELDS,
    );
    const includedCells = cells.filter((cell) => manifestRecords.get(cell.id)?.available === true);
    const provenanceRecords = recordsByCell(
      context,
      provenance.cells,
      includedCells,
      "build metadata cells",
    );
    assertExactArtifactChecksums(manifest, checksums);
    for (const cell of cells) {
      const provenanceRecord = provenanceRecords.get(cell.id);
      const available = assertAggregateCell(cell, requiredIds, {
        manifestRecord: manifestRecords.get(cell.id),
        checksumRecord: checksumRecords.get(cell.id),
        provenanceRecord,
      });
      if (available) assertReproducibility(context, provenanceRecord, `${cell.id} build metadata`);
    }
    return Object.freeze(includedCells);
  }

  return { assertNativeAggregateRecords, assertExactArtifactChecksums };
}
