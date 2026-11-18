import type { NativeArtifactCell } from "./native-artifact.ts";
import { canonicalJson } from "./native-provenance-release.ts";
import { NATIVE_PROVENANCE_SCHEMA } from "./native-provenance-schema.ts";
import {
  GNU_LINKER_CONFIGURATIONS,
  NATIVE_INSTALL_POLICY,
  NATIVE_SYMBOL,
  PROVENANCE_CELL_FIELDS,
  PROVENANCE_INPUT_FIELDS,
  PROVENANCE_SOURCE_FIELDS,
  PROVENANCE_SOURCE_PATHS,
  buildProfileIsSupported,
  fail,
  hasExactKeys,
  validCanonicalPathRecord,
  validDigest,
  validProvenanceArtifact,
  validProvenanceFileRecord,
  validProvenanceGlibc,
  validProvenanceInstall,
  validProvenanceLoad,
  validProvenanceReproducibility,
  validProvenanceSymbol,
  validProvenanceToolchain,
  verifyBuildInput,
} from "./native-provenance-shared.ts";
import type { ProvenanceFailure, ProvenanceRecord } from "./native-provenance-types.ts";
import { isRecord } from "../runtime/guards.ts";

const AGGREGATE_INVARIANT_FIELDS = ["source", "notices", "install"] as const;
const REPRODUCIBILITY_SEMANTIC_FIELDS = [
  "sourceDateEpoch",
  "incremental",
  "pathRemapPrefix",
] as const;
const AGGREGATE_FIRST_CELL_FIELDS = [
  "toolchain",
  "reproducibility",
  "glibc",
  "symbol",
  "load",
] as const;

export function validProvenanceSource(value: unknown): value is ProvenanceRecord {
  return (
    isRecord(value) &&
    hasExactKeys(value, PROVENANCE_SOURCE_FIELDS) &&
    validCanonicalPathRecord(value.config, PROVENANCE_SOURCE_PATHS.config) &&
    validCanonicalPathRecord(value.cargoLock, PROVENANCE_SOURCE_PATHS.cargoLock)
  );
}

function validProvenanceNotices(value: unknown): boolean {
  if (!isRecord(value) || !hasExactKeys(value, NATIVE_PROVENANCE_SCHEMA.fields.provenanceNotices))
    return false;
  const files = value.files;
  return (
    value.required === true &&
    Array.isArray(files) &&
    JSON.stringify(
      files.map((record) =>
        isRecord(record) && typeof record.path === "string" ? record.path : null,
      ),
    ) === JSON.stringify(NATIVE_PROVENANCE_SCHEMA.paths.provenanceNoticeFiles) &&
    files.every(validProvenanceFileRecord)
  );
}

function validProvenanceInputRecords(value: unknown): boolean {
  if (!isRecord(value) || !hasExactKeys(value, PROVENANCE_INPUT_FIELDS)) return false;
  if (
    !validProvenanceFileRecord(value.artifact) ||
    !validProvenanceFileRecord(value.attestation) ||
    !validProvenanceFileRecord(value.manifest) ||
    !validProvenanceFileRecord(value.checksums) ||
    !validProvenanceFileRecord(value.provenance)
  ) {
    return false;
  }
  return (
    validProvenanceFileRecord(value.artifactChecksum) &&
    (value.compatibilityAttestation === null ||
      validProvenanceFileRecord(value.compatibilityAttestation))
  );
}

function validProvenanceDocumentMetadata(
  provenance: ProvenanceRecord,
  aggregate: boolean,
): boolean {
  if (
    !validProvenanceSource(provenance.source) ||
    !validProvenanceToolchain(
      provenance.toolchain,
      NATIVE_PROVENANCE_SCHEMA.fields.provenanceToolchain,
    ) ||
    !validProvenanceReproducibility(
      provenance.reproducibility,
      NATIVE_PROVENANCE_SCHEMA.fields.provenanceReproducibility,
      NATIVE_PROVENANCE_SCHEMA.fields.provenanceRebuild,
      validDigest,
    ) ||
    !validProvenanceGlibc(
      provenance.glibc,
      provenance.target,
      GNU_LINKER_CONFIGURATIONS,
      NATIVE_PROVENANCE_SCHEMA.fields.provenanceGlibc,
    ) ||
    !validProvenanceNotices(provenance.notices) ||
    !validProvenanceSymbol(
      provenance.symbol,
      NATIVE_PROVENANCE_SCHEMA.fields.provenanceSymbol,
      NATIVE_SYMBOL,
    ) ||
    !validProvenanceLoad(provenance.load, NATIVE_PROVENANCE_SCHEMA.fields.provenanceLoad) ||
    !validProvenanceInstall(
      provenance.install,
      NATIVE_PROVENANCE_SCHEMA.fields.provenanceInstall,
      NATIVE_INSTALL_POLICY,
    ) ||
    !validProvenanceArtifact(
      provenance.artifact,
      NATIVE_PROVENANCE_SCHEMA.fields.digestRecord,
      validDigest,
    )
  ) {
    return false;
  }
  if (aggregate) {
    return (
      typeof provenance.cell === "string" &&
      typeof provenance.target === "string" &&
      buildProfileIsSupported(provenance.profile)
    );
  }
  return verifyBuildInput(provenance.build) !== null;
}

function aggregateMetadataMatchesFirst(
  provenance: ProvenanceRecord,
  firstCell: ProvenanceRecord,
): boolean {
  if (
    provenance.cell !== firstCell.cell ||
    provenance.target !== firstCell.target ||
    provenance.profile !== firstCell.profile ||
    canonicalJson(provenance.artifact) !== canonicalJson(firstCell.artifact)
  ) {
    return false;
  }
  return (
    aggregateInvariantMetadataMatches(provenance, firstCell) &&
    AGGREGATE_FIRST_CELL_FIELDS.every(
      (field) => canonicalJson(provenance[field]) === canonicalJson(firstCell[field]),
    )
  );
}

function aggregateInvariantMetadataMatches(
  provenance: ProvenanceRecord,
  cell: ProvenanceRecord,
): boolean {
  return (
    AGGREGATE_INVARIANT_FIELDS.every(
      (field) => canonicalJson(provenance[field]) === canonicalJson(cell[field]),
    ) &&
    REPRODUCIBILITY_SEMANTIC_FIELDS.every(
      (field) =>
        isRecord(provenance.reproducibility) &&
        isRecord(cell.reproducibility) &&
        provenance.reproducibility[field] === cell.reproducibility[field],
    )
  );
}

function aggregateCellsMatchDeclaredMatrix(
  cells: readonly unknown[],
  expectedCells: readonly NativeArtifactCell[],
): boolean {
  if (cells.length !== expectedCells.length) return false;
  const expectedById = new Map(expectedCells.map((cell) => [cell.id, cell]));
  const seen = new Set<string>();
  return cells.every((value) => {
    if (!isRecord(value) || typeof value.cell !== "string" || seen.has(value.cell)) return false;
    const expected = expectedById.get(value.cell);
    if (
      expected === undefined ||
      value.target !== expected.target ||
      value.attestation !== expected.attestation ||
      !isRecord(value.artifact) ||
      value.artifact.path !== expected.artifact
    ) {
      return false;
    }
    seen.add(value.cell);
    return true;
  });
}

export function assertNativeBuildProvenanceIdentity(
  provenance: ProvenanceRecord,
  path: string,
  failure: ProvenanceFailure,
  expectedCells?: readonly NativeArtifactCell[],
): void {
  const aggregate = provenance.aggregate === true;
  const cells = provenance.cells;
  const cellIds = new Set<string>();
  const aggregateCellsValid =
    Array.isArray(cells) &&
    cells.length > 0 &&
    cells.every(
      (value) =>
        isRecord(value) &&
        typeof value.cell === "string" &&
        value.cell.length > 0 &&
        !cellIds.has(value.cell) &&
        cellIds.add(value.cell),
    );
  const aggregateCellMetadataValid =
    Array.isArray(cells) &&
    aggregateCellsValid &&
    cells.every(
      (value) =>
        isRecord(value) &&
        value.profile === provenance.profile &&
        isRecord(value.build) &&
        value.profile === value.build.profile &&
        value.target === value.build.target &&
        isRecord(value.reproducibility) &&
        value.reproducibility.sourceDateEpoch === value.build.sourceDateEpoch &&
        value.reproducibility.incremental === value.build.incremental &&
        value.input !== undefined &&
        isCompleteProvenanceReleaseMetadata(value) &&
        aggregateInvariantMetadataMatches(provenance, value),
    );
  const aggregateTopLevelMetadataValid =
    aggregate &&
    Array.isArray(cells) &&
    isRecord(cells[0]) &&
    aggregateMetadataMatchesFirst(provenance, cells[0]);
  const exactFields = aggregate
    ? hasExactKeys(provenance, NATIVE_PROVENANCE_SCHEMA.fields.buildProvenanceAggregate)
    : hasExactKeys(provenance, PROVENANCE_CELL_FIELDS);
  if (
    !exactFields ||
    provenance.schemaVersion !== NATIVE_PROVENANCE_SCHEMA.buildProvenanceSchemaVersion ||
    provenance.packageName !== NATIVE_PROVENANCE_SCHEMA.packageName ||
    provenance.crate !== NATIVE_PROVENANCE_SCHEMA.crate ||
    provenance.runtimeAbi !== NATIVE_PROVENANCE_SCHEMA.runtimeAbi ||
    typeof provenance.cell !== "string" ||
    typeof provenance.target !== "string" ||
    !buildProfileIsSupported(provenance.profile) ||
    (aggregate
      ? !aggregateCellMetadataValid ||
        !aggregateTopLevelMetadataValid ||
        (expectedCells !== undefined &&
          (!Array.isArray(cells) || !aggregateCellsMatchDeclaredMatrix(cells, expectedCells)))
      : cells !== undefined) ||
    !validProvenanceDocumentMetadata(provenance, aggregate)
  ) {
    fail(failure, "native artifact build provenance identity is invalid", path);
  }
}

export function isCompleteProvenanceReleaseMetadata(provenanceCell: ProvenanceRecord): boolean {
  const build = verifyBuildInput(provenanceCell.build);
  return (
    hasExactKeys(provenanceCell, [
      ...PROVENANCE_CELL_FIELDS,
      ...(provenanceCell.input === undefined ? [] : ["input"]),
    ]) &&
    validProvenanceArtifact(
      provenanceCell.artifact,
      NATIVE_PROVENANCE_SCHEMA.fields.digestRecord,
      validDigest,
    ) &&
    validProvenanceSource(provenanceCell.source) &&
    validProvenanceToolchain(
      provenanceCell.toolchain,
      NATIVE_PROVENANCE_SCHEMA.fields.provenanceToolchain,
    ) &&
    validProvenanceReproducibility(
      provenanceCell.reproducibility,
      NATIVE_PROVENANCE_SCHEMA.fields.provenanceReproducibility,
      NATIVE_PROVENANCE_SCHEMA.fields.provenanceRebuild,
      validDigest,
    ) &&
    validProvenanceGlibc(
      provenanceCell.glibc,
      provenanceCell.target,
      GNU_LINKER_CONFIGURATIONS,
      NATIVE_PROVENANCE_SCHEMA.fields.provenanceGlibc,
    ) &&
    validProvenanceNotices(provenanceCell.notices) &&
    validProvenanceSymbol(
      provenanceCell.symbol,
      NATIVE_PROVENANCE_SCHEMA.fields.provenanceSymbol,
      NATIVE_SYMBOL,
    ) &&
    validProvenanceLoad(provenanceCell.load, NATIVE_PROVENANCE_SCHEMA.fields.provenanceLoad) &&
    validProvenanceInstall(
      provenanceCell.install,
      NATIVE_PROVENANCE_SCHEMA.fields.provenanceInstall,
      NATIVE_INSTALL_POLICY,
    ) &&
    provenanceCell.schemaVersion === NATIVE_PROVENANCE_SCHEMA.buildProvenanceSchemaVersion &&
    provenanceCell.packageName === NATIVE_PROVENANCE_SCHEMA.packageName &&
    provenanceCell.crate === NATIVE_PROVENANCE_SCHEMA.crate &&
    provenanceCell.runtimeAbi === NATIVE_PROVENANCE_SCHEMA.runtimeAbi &&
    typeof provenanceCell.cell === "string" &&
    provenanceCell.cell.length > 0 &&
    typeof provenanceCell.target === "string" &&
    provenanceCell.target.length > 0 &&
    typeof provenanceCell.attestation === "string" &&
    provenanceCell.attestation.length > 0 &&
    build !== null &&
    buildProfileIsSupported(build.profile) &&
    (provenanceCell.input === undefined || validProvenanceInputRecords(provenanceCell.input))
  );
}
