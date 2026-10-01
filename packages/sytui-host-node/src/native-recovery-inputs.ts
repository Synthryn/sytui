import type { NativeInputAdmission, NativeInputRecord } from "./native.ts";
import type { SemanticEventBatch } from "./event-decoder.ts";
import type { NativeCommitEvidence } from "./native-interaction-evidence.ts";
import {
  attachNativeBatchRouteCancellation,
  attachNativeEventRouteCancellation,
  attachNativeRecordHitTest,
  attachNativeRecordRouteCancellation,
  type NativeInputRouteCancellation,
  nativeRecordHitTest,
} from "./native-input-private.ts";
import { cloneNativeSnapshotWithSize } from "./native-recovery-snapshot.ts";

export interface NativeInputPublicationWatermark {
  readonly transaction: bigint;
  readonly sceneRevision: bigint;
  readonly rootEpoch: bigint;
}

export interface NativeRecoveryBatchSnapshot {
  readonly batch: SemanticEventBatch;
  readonly admissions: readonly NativeInputAdmission[] | undefined;
  readonly retainedGraphBytes: number;
}

export interface NativeRecoveryRecordsSnapshot {
  readonly records: readonly NativeInputRecord[];
  readonly admissions: readonly NativeInputAdmission[] | undefined;
  readonly retainedGraphBytes: number;
}

export interface NativeRecoveryInputRecordSegment {
  readonly records: readonly NativeInputRecord[];
  readonly admissions: readonly NativeInputAdmission[] | undefined;
  readonly publication: NativeInputPublicationWatermark | null;
}

export interface NativeRecoveryInputBatchSegment {
  readonly batch: SemanticEventBatch;
  readonly admissions: readonly NativeInputAdmission[] | undefined;
  readonly publication: NativeInputPublicationWatermark | null;
}

// Account for shared cancellation and segment-group objects outside snapshots.
export const NATIVE_INPUT_ROUTE_TOKEN_BYTES = 64;

const MAX_NATIVE_INPUT_WATERMARK = (1n << 64n) - 1n;

export function snapshotNativeRecoveryBatch(
  batch: SemanticEventBatch,
  admissions: readonly NativeInputAdmission[] | undefined,
): NativeRecoveryBatchSnapshot {
  const batchSnapshot = cloneNativeSnapshotWithSize(batch);
  if (!isSemanticEventBatch(batchSnapshot.value)) {
    throw new TypeError("native recovery semantic event batch is malformed");
  }
  const admissionsSnapshot =
    admissions === undefined ? undefined : cloneNativeSnapshotWithSize(admissions);
  if (admissionsSnapshot !== undefined && !isNativeInputAdmissionArray(admissionsSnapshot.value)) {
    throw new TypeError("native recovery input admissions are malformed");
  }
  return {
    batch: batchSnapshot.value,
    admissions: admissionsSnapshot?.value,
    retainedGraphBytes: batchSnapshot.graphBytes + (admissionsSnapshot?.graphBytes ?? 0),
  };
}

export function nativeInputBatchSegments(
  batch: SemanticEventBatch,
  admissions: readonly NativeInputAdmission[] | undefined,
  cancellation: NativeInputRouteCancellation,
): readonly NativeRecoveryInputBatchSegment[] {
  if (admissions === undefined || admissions.length !== batch.events.length) {
    attachNativeBatchRouteCancellation(batch, cancellation);
    for (const event of batch.events) attachNativeEventRouteCancellation(event, cancellation);
    return [
      Object.freeze({
        batch,
        admissions,
        publication: nativeInputPublicationWatermark(admissions),
      }),
    ];
  }
  if (batch.events.length === 0) {
    attachNativeBatchRouteCancellation(batch, cancellation);
    return [
      Object.freeze({
        batch,
        admissions,
        publication: nativeInputPublicationWatermark(admissions),
      }),
    ];
  }
  const segments: NativeRecoveryInputBatchSegment[] = [];
  let start = 0;
  while (start < batch.events.length) {
    const first = admissions[start];
    if (first === undefined) {
      attachNativeBatchRouteCancellation(batch, cancellation);
      for (const event of batch.events) attachNativeEventRouteCancellation(event, cancellation);
      return [Object.freeze({ batch, admissions, publication: null })];
    }
    let end = start + 1;
    while (end < batch.events.length) {
      const admission = admissions[end];
      if (
        admission === undefined ||
        admission.transaction !== first.transaction ||
        admission.sceneRevision !== first.sceneRevision ||
        admission.rootEpoch !== first.rootEpoch
      )
        break;
      end += 1;
    }
    const segmentAdmissions = Object.freeze(admissions.slice(start, end));
    const segmentBatch = Object.freeze({
      revision: batch.revision,
      events: Object.freeze(batch.events.slice(start, end)),
    });
    attachNativeBatchRouteCancellation(segmentBatch, cancellation);
    for (const event of segmentBatch.events)
      attachNativeEventRouteCancellation(event, cancellation);
    segments.push(
      Object.freeze({
        batch: segmentBatch,
        admissions: segmentAdmissions,
        publication: nativeInputPublicationWatermark(segmentAdmissions),
      }),
    );
    start = end;
  }
  return segments;
}

export function nativeInputBatchSegmentGraphBytes(
  batch: SemanticEventBatch,
  admissions: readonly NativeInputAdmission[] | undefined,
): number {
  return (
    cloneNativeSnapshotWithSize(batch).graphBytes +
    (admissions === undefined ? 0 : cloneNativeSnapshotWithSize(admissions).graphBytes)
  );
}

export function snapshotNativeRecoveryRecords(
  records: readonly NativeInputRecord[],
  admissions: readonly NativeInputAdmission[] | undefined,
  cancellation: NativeInputRouteCancellation,
): NativeRecoveryRecordsSnapshot {
  const recordsSnapshot = cloneNativeSnapshotWithSize(records);
  if (!isNativeInputRecordArray(recordsSnapshot.value)) {
    throw new TypeError("native recovery input records are malformed");
  }
  const admissionsSnapshot =
    admissions === undefined ? undefined : cloneNativeSnapshotWithSize(admissions);
  if (admissionsSnapshot !== undefined && !isNativeInputAdmissionArray(admissionsSnapshot.value)) {
    throw new TypeError("native recovery input admissions are malformed");
  }
  let hitTestGraphBytes = 0;
  for (const [index, record] of recordsSnapshot.value.entries()) {
    const original = records[index];
    if (original === undefined) throw new TypeError("native recovery input records are incomplete");
    const hitTest = nativeRecordHitTest(original);
    if (hitTest !== undefined) {
      if (hitTest === null) {
        attachNativeRecordHitTest(record, null);
      } else {
        const hitTestSnapshot = cloneNativeSnapshotWithSize(hitTest);
        attachNativeRecordHitTest(record, hitTestSnapshot.value);
        hitTestGraphBytes += hitTestSnapshot.graphBytes;
      }
    }
    attachNativeRecordRouteCancellation(record, cancellation);
  }
  return {
    records: recordsSnapshot.value,
    admissions: admissionsSnapshot?.value,
    retainedGraphBytes:
      recordsSnapshot.graphBytes + (admissionsSnapshot?.graphBytes ?? 0) + hitTestGraphBytes,
  };
}

export function nativeInputRecordSegments(
  records: readonly NativeInputRecord[],
  admissions: readonly NativeInputAdmission[] | undefined,
): readonly NativeRecoveryInputRecordSegment[] {
  if (admissions === undefined || admissions.length !== records.length) {
    return [Object.freeze({ records, admissions, publication: null })];
  }
  const segments: NativeRecoveryInputRecordSegment[] = [];
  let start = 0;
  while (start < records.length) {
    const first = admissions[start];
    if (first === undefined) {
      return [Object.freeze({ records, admissions, publication: null })];
    }
    let end = start + 1;
    while (end < records.length) {
      const admission = admissions[end];
      if (
        admission === undefined ||
        admission.transaction !== first.transaction ||
        admission.sceneRevision !== first.sceneRevision ||
        admission.rootEpoch !== first.rootEpoch
      )
        break;
      end += 1;
    }
    const segmentAdmissions = Object.freeze(admissions.slice(start, end));
    segments.push(
      Object.freeze({
        records: Object.freeze(records.slice(start, end)),
        admissions: segmentAdmissions,
        publication: nativeInputPublicationWatermark(segmentAdmissions),
      }),
    );
    start = end;
  }
  return segments;
}

export function nativeInputSegmentGraphBytes(
  records: readonly NativeInputRecord[],
  admissions: readonly NativeInputAdmission[] | undefined,
): number {
  let graphBytes = cloneNativeSnapshotWithSize(records).graphBytes;
  if (admissions !== undefined) graphBytes += cloneNativeSnapshotWithSize(admissions).graphBytes;
  for (const record of records) {
    const hitTest = nativeRecordHitTest(record);
    if (hitTest !== undefined && hitTest !== null)
      graphBytes += cloneNativeSnapshotWithSize(hitTest).graphBytes;
  }
  return graphBytes;
}

export function nativeInputPublicationWatermark(
  admissions: readonly NativeInputAdmission[] | undefined,
): NativeInputPublicationWatermark | null {
  const first = admissions?.[0];
  if (first === undefined) return null;
  const transaction = parseNativeInputWatermark(first.transaction);
  const sceneRevision = parseNativeInputWatermark(first.sceneRevision);
  const rootEpoch = parseNativeInputWatermark(first.rootEpoch);
  if (transaction === null || sceneRevision === null || rootEpoch === null) return null;
  for (const admission of admissions ?? []) {
    if (
      admission.transaction !== first.transaction ||
      admission.sceneRevision !== first.sceneRevision ||
      admission.rootEpoch !== first.rootEpoch
    )
      return null;
  }
  return Object.freeze({ transaction, sceneRevision, rootEpoch });
}

export function nativeInputPublicationPending(
  watermark: NativeInputPublicationWatermark | null,
  published: NativeCommitEvidence | null,
): boolean {
  if (watermark === null || watermark.transaction === 0n) return false;
  if (published === null) return true;
  const transaction = parseNativeInputWatermark(published.transaction);
  return transaction === null || transaction < watermark.transaction;
}

export function inputAdmissionsHaveRootEpoch(
  admissions: readonly NativeInputAdmission[] | undefined,
  rootEpoch: string,
): boolean {
  return admissions?.some((admission) => admission.rootEpoch === rootEpoch) ?? false;
}

function parseNativeInputWatermark(value: string | bigint): bigint | null {
  const raw = typeof value === "bigint" ? value.toString(10) : value;
  if (!/^(0|[1-9][0-9]*)$/u.test(raw)) return null;
  try {
    const parsed = BigInt(raw);
    return parsed <= MAX_NATIVE_INPUT_WATERMARK ? parsed : null;
  } catch {
    return null;
  }
}

function isSemanticEventBatch(value: unknown): value is SemanticEventBatch {
  if (!isRecord(value) || !isRecord(value.revision) || !Array.isArray(value.events)) return false;
  return (
    isBoundedInteger(value.revision.major, 0, 0xffff) &&
    isBoundedInteger(value.revision.minor, 0, 0xffff) &&
    value.events.every(isSemanticEvent)
  );
}

function isSemanticEvent(value: unknown): boolean {
  return (
    isRecord(value) &&
    isBigInt(value.sequence) &&
    (value.kind === "key" ||
      value.kind === "pointer" ||
      value.kind === "resize" ||
      value.kind === "focus" ||
      value.kind === "command" ||
      value.kind === "diagnostic" ||
      value.kind === "lifecycle")
  );
}

function isNativeInputRecordArray(value: unknown): value is readonly NativeInputRecord[] {
  return Array.isArray(value) && value.every(isNativeInputRecord);
}

function isNativeInputRecord(value: unknown): value is NativeInputRecord {
  return (
    isRecord(value) &&
    isNonEmptyString(value.sequence) &&
    isNonEmptyString(value.routeGeneration) &&
    isInputParserEvent(value.event) &&
    (value.target === null ||
      (isRecord(value.target) &&
        isNonEmptyString(value.target.session) &&
        isNonEmptyString(value.target.node) &&
        isNonEmptyString(value.target.generation)))
  );
}

function isNativeInputAdmissionArray(value: unknown): value is readonly NativeInputAdmission[] {
  return Array.isArray(value) && value.every(isNativeInputAdmission);
}

function isNativeInputAdmission(value: unknown): value is NativeInputAdmission {
  return (
    isRecord(value) &&
    isNonEmptyString(value.sequence) &&
    (value.admissionId === undefined || isNonEmptyString(value.admissionId)) &&
    isNonEmptyString(value.transaction) &&
    isNonEmptyString(value.sceneRevision) &&
    isNonEmptyString(value.rootEpoch)
  );
}

function isInputParserEvent(value: unknown): boolean {
  if (!isRecord(value) || typeof value.type !== "string") return false;
  return isNonEmptyString(value.routeGeneration);
}

function isBigInt(value: unknown): value is bigint {
  return typeof value === "bigint";
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isBoundedInteger(value: unknown, minimum: number, maximum: number): value is number {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum
  );
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}
