import {
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  opendirSync,
  readSync,
  type Stats,
} from "node:fs";
import { dirname } from "node:path";
import {
  PRIVATE_RUNTIME_LOCK_MODE,
  PRIVATE_RUNTIME_NOFOLLOW,
  closePrivateRuntimeDescriptor,
  consumeCleanupBudget,
  isErrno,
  isPrivateRuntimeLockStats,
  matchesPrivateRuntimeDirectoryStats,
  writePrivateRuntimeBytes,
  type CleanupBudget,
} from "./private-runtime-shared.ts";
import { retirePrivateRuntimeEntry } from "./private-runtime-retirement.ts";
import { privateRuntimeProcessStatus } from "./private-runtime-process.ts";
import {
  descriptorRelativePath,
  parseRemovalStageRecord,
  stageRecordPath,
  PRIVATE_RUNTIME_REMOVE_STAGE_RECORD_TEMP_PATTERN,
} from "./private-runtime-removal-validation.ts";
import {
  PRIVATE_RUNTIME_REMOVE_STAGE_HEADER,
  PRIVATE_RUNTIME_REMOVE_STAGE_RECORD,
  PRIVATE_RUNTIME_REMOVE_STAGE_RECORD_BYTES,
  PRIVATE_RUNTIME_REMOVE_STAGE_RECORD_TEMP_PREFIX,
  type RemovalStage,
  type RemovalStageRecord,
} from "./private-runtime-removal-types.ts";
import { decodeUtf8, encodeUtf8 } from "./trusted-bytes.ts";

let nextRemovalStageRecordGeneration = 0;

export function writeRemovalStageRecord(
  stage: RemovalStage,
  record: RemovalStageRecord,
  budget: CleanupBudget,
): void {
  if (stage.descriptor === null) throw new Error("removal stage descriptor is closed");
  if (process.platform !== "linux")
    throw new Error("removal stage descriptor authority unavailable");
  const recordPath = stageRecordPath(stage);
  if (recordPath === null) throw new Error("removal stage record authority unavailable");
  let descriptor: number | null = null;
  try {
    let temporaryPath: string | null = null;
    while (temporaryPath === null) {
      consumeCleanupBudget(budget);
      const candidate = nextRecordTemporaryPath(stage);
      try {
        descriptor = openSync(
          candidate,
          constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | PRIVATE_RUNTIME_NOFOLLOW,
          PRIVATE_RUNTIME_LOCK_MODE,
        );
        temporaryPath = candidate;
      } catch (cause: unknown) {
        if (!isErrno(cause, "EEXIST")) throw cause;
      }
    }
    if (descriptor === null || temporaryPath === null)
      throw new Error("removal stage record temp descriptor unavailable");
    writePrivateRuntimeBytes(descriptor, encodeRemovalStageRecord(record));
    const temporaryStats = fstatSync(descriptor, { bigint: false });
    closePrivateRuntimeDescriptor(descriptor);
    descriptor = null;
    const existing = readRemovalRecordFile(stage, PRIVATE_RUNTIME_REMOVE_STAGE_RECORD, budget);
    if (existing !== null) {
      if (
        !sameRemovalRecord(existing.record, record) ||
        recordRank(existing.record) > recordRank(record)
      )
        throw new Error("removal stage record changed");
      const retiredPath = nextRecordTemporaryPath(stage);
      moveRemovalRecord(stage, recordPath, existing.stats, retiredPath, budget);
    } else if (!removalRecordMissing(recordPath, budget)) {
      throw new Error("removal stage record is invalid");
    }
    moveRemovalRecord(stage, temporaryPath, temporaryStats, recordPath, budget);
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
  }
}

function moveRemovalRecord(
  stage: RemovalStage,
  source: string,
  sourceStats: Stats,
  destination: string,
  budget: CleanupBudget,
): void {
  if (stage.descriptor === null) throw new Error("removal stage descriptor is closed");
  consumeCleanupBudget(budget);
  const stageStats = fstatSync(stage.descriptor, { bigint: false });
  if (!matchesPrivateRuntimeDirectoryStats(stageStats, stage.identity))
    throw new Error("removal stage changed");
  const retired = retirePrivateRuntimeEntry(
    source,
    sourceStats.dev,
    sourceStats.ino,
    destination,
    stage.descriptor,
    stageStats.dev,
    stageStats.ino,
    budget,
    stage.cursorLocation ?? null,
    {
      path: dirname(source),
      descriptor: stage.descriptor,
      device: stageStats.dev,
      inode: stageStats.ino,
    },
  );
  if (retired.outcome !== "retired")
    throw new Error(`removal stage record retirement ${retired.outcome}`);
  consumeCleanupBudget(budget);
  fsyncSync(stage.descriptor);
}

function encodeRemovalStageRecord(record: RemovalStageRecord): Uint8Array {
  const lock =
    record.lock === null ? "none" : `${String(record.lock.device)},${String(record.lock.inode)}`;
  return encodeUtf8(
    `${PRIVATE_RUNTIME_REMOVE_STAGE_HEADER}\nstate=${record.state}\nowner-pid=${String(record.ownerPid)}\nowner-start=${record.ownerStartToken}\nparent-dev=${String(record.parent.directoryDevice)}\nparent-ino=${String(record.parent.directoryInode)}\nsource-name=${record.sourceName}\nsource-dev=${String(record.source.directoryDevice)}\nsource-ino=${String(record.source.directoryInode)}\nsource-owner=${record.ownerRequired ? "required" : "detached"}\nsource-lock=${lock}\n`,
  );
}

function nextRecordTemporaryPath(stage: RemovalStage): string {
  const name = `${PRIVATE_RUNTIME_REMOVE_STAGE_RECORD_TEMP_PREFIX}${String(process.pid)}-${String(nextRemovalStageRecordGeneration++)}`;
  const path = stage.descriptor === null ? null : descriptorRelativePath(stage.descriptor, name);
  if (path === null) throw new Error("removal stage record temp authority unavailable");
  return path;
}

interface RemovalRecordFile {
  readonly record: RemovalStageRecord;
  readonly stats: Stats;
  readonly path: string;
}

function readRemovalRecordFile(
  stage: RemovalStage,
  name: string,
  budget: CleanupBudget,
): RemovalRecordFile | null {
  let descriptor: number | null = null;
  try {
    const path = stage.descriptor === null ? null : descriptorRelativePath(stage.descriptor, name);
    if (path === null) return null;
    consumeCleanupBudget(budget);
    descriptor = openSync(path, constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW);
    const stats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(stats) || stats.nlink !== 1) return null;
    const bytes = new Uint8Array(PRIVATE_RUNTIME_REMOVE_STAGE_RECORD_BYTES);
    const length = readSync(descriptor, bytes, 0, bytes.byteLength, 0);
    if (length <= 0 || length >= bytes.byteLength) return null;
    const record = parseRemovalStageRecord(decodeUtf8(bytes.subarray(0, length)));
    return record === null ? null : { record, stats, path };
  } catch {
    return null;
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
  }
}

function removalRecordMissing(path: string, budget: CleanupBudget): boolean {
  consumeCleanupBudget(budget);
  try {
    lstatSync(path);
    return false;
  } catch (cause: unknown) {
    return isErrno(cause, "ENOENT");
  }
}

function sameRemovalRecord(left: RemovalStageRecord, right: RemovalStageRecord): boolean {
  return Buffer.from(encodeRemovalStageRecord({ ...left, state: "prepared" })).equals(
    Buffer.from(encodeRemovalStageRecord({ ...right, state: "prepared" })),
  );
}

function recordRank(record: RemovalStageRecord): number {
  return record.state === "prepared" ? 0 : record.state === "moved" ? 1 : 2;
}

/** Recover only one dead owner's mutually consistent records into an absent slot. */
export function recoverRemovalStageRecord(
  stage: RemovalStage,
  budget: CleanupBudget,
): RemovalStageRecord | null {
  const canonical = readRemovalRecordFile(stage, PRIVATE_RUNTIME_REMOVE_STAGE_RECORD, budget);
  if (canonical !== null) return canonical.record;
  const path = stageRecordPath(stage);
  if (path === null || !removalRecordMissing(path, budget) || stage.descriptor === null)
    return null;
  let directory: ReturnType<typeof opendirSync> | null = null;
  let candidate: RemovalRecordFile | null = null;
  try {
    const stagePath = descriptorRelativePath(stage.descriptor, ".");
    if (stagePath === null) return null;
    directory = opendirSync(stagePath, { bufferSize: 8 });
    while (true) {
      consumeCleanupBudget(budget);
      const entry = directory.readSync();
      if (entry === null) break;
      if (!PRIVATE_RUNTIME_REMOVE_STAGE_RECORD_TEMP_PATTERN.test(entry.name)) continue;
      const temporary = readRemovalRecordFile(stage, entry.name, budget);
      if (
        temporary === null ||
        (candidate !== null && !sameRemovalRecord(candidate.record, temporary.record))
      )
        return null;
      if (candidate === null || recordRank(temporary.record) > recordRank(candidate.record))
        candidate = temporary;
    }
    if (candidate === null) return null;
    const parentStats = fstatSync(stage.parentDescriptor, { bigint: false });
    if (!matchesPrivateRuntimeDirectoryStats(parentStats, candidate.record.parent)) return null;
    const owner = privateRuntimeProcessStatus(
      { pid: candidate.record.ownerPid, startToken: candidate.record.ownerStartToken },
      budget,
    );
    if (owner !== "dead" && owner !== "reused") return null;
    moveRemovalRecord(stage, candidate.path, candidate.stats, path, budget);
    return candidate.record;
  } finally {
    if (directory !== null) directory.closeSync();
  }
}
