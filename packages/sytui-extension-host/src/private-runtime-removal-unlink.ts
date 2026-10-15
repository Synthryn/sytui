import {
  constants,
  fstatSync,
  fsyncSync,
  openSync,
  opendirSync,
  rmdirSync,
  unlinkSync,
} from "node:fs";
import { dirname } from "node:path";
import {
  PRIVATE_RUNTIME_LOCK_MODE,
  PRIVATE_RUNTIME_NOFOLLOW,
  closePrivateRuntimeDescriptor,
  consumeCleanupBudget,
  isErrno,
  isPrivateRuntimeDirectoryStats,
  isPrivateRuntimeLockStats,
  isPrivateRuntimeRootStats,
  matchesPrivateRuntimeDirectoryStats,
  writePrivateRuntimeBytes,
  type CleanupBudget,
} from "./private-runtime-shared.ts";
import { privateRuntimePathMissing } from "./private-runtime-tree.ts";
import { retirePrivateRuntimeEntry } from "./private-runtime-retirement.ts";
import { encodeUtf8 } from "./trusted-bytes.ts";
import {
  descriptorRelativePath,
  removalStagePath,
  stageRecordPath,
  PRIVATE_RUNTIME_REMOVE_STAGE_RECORD_TEMP_PATTERN,
} from "./private-runtime-removal-validation.ts";
import {
  PRIVATE_RUNTIME_REMOVE_STAGE_HEADER,
  PRIVATE_RUNTIME_REMOVE_STAGE_RECORD_TEMP_PREFIX,
  type RemovalStage,
  type RemovalStageRecord,
} from "./private-runtime-removal-types.ts";

let nextRemovalStageRecordGeneration = 0;

export function syncPrivateRuntimeDirectory(descriptor: number, budget: CleanupBudget): void {
  consumeCleanupBudget(budget);
  fsyncSync(descriptor);
}

export function removeRemovalStageContainer(stage: RemovalStage, budget: CleanupBudget): boolean {
  const stageDescriptor = stage.descriptor;
  try {
    if (process.platform !== "linux" || stageDescriptor === null) return false;
    const stagePath = removalStagePath(stage);
    if (stagePath === null) return false;
    consumeCleanupBudget(budget);
    const parentStats = fstatSync(stage.parentDescriptor, { bigint: false });
    if (!isPrivateRuntimeRootStats(parentStats) && !isPrivateRuntimeDirectoryStats(parentStats))
      return false;
    const stageStats = fstatSync(stageDescriptor, { bigint: false });
    if (!matchesPrivateRuntimeDirectoryStats(stageStats, stage.identity)) return false;
    consumeCleanupBudget(budget);
    rmdirSync(stagePath);
    const removed = fstatSync(stageDescriptor, { bigint: false });
    return (
      matchesPrivateRuntimeDirectoryStats(removed, stage.identity) &&
      removed.nlink === 0 &&
      privateRuntimePathMissing(stagePath, budget)
    );
  } catch {
    return false;
  }
}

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
      const temporaryName = `${PRIVATE_RUNTIME_REMOVE_STAGE_RECORD_TEMP_PREFIX}${String(
        process.pid,
      )}-${String(nextRemovalStageRecordGeneration)}`;
      nextRemovalStageRecordGeneration += 1;
      const candidate = descriptorRelativePath(stage.descriptor, temporaryName);
      if (candidate === null) throw new Error("removal stage record temp authority unavailable");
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
    consumeCleanupBudget(budget);
    const stageStats = fstatSync(stage.descriptor, { bigint: false });
    const retired = retirePrivateRuntimeEntry(
      temporaryPath,
      temporaryStats.dev,
      temporaryStats.ino,
      recordPath,
      stage.descriptor,
      stageStats.dev,
      stageStats.ino,
      budget,
      null,
      {
        path: dirname(temporaryPath),
        descriptor: stage.descriptor,
        device: stageStats.dev,
        inode: stageStats.ino,
      },
    );
    if (retired.outcome !== "retired")
      throw new Error(`removal stage record retirement ${retired.outcome}`);
    syncPrivateRuntimeDirectory(stage.descriptor, budget);
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
  }
}

function encodeRemovalStageRecord(record: RemovalStageRecord): Uint8Array {
  const lock =
    record.lock === null ? "none" : `${String(record.lock.device)},${String(record.lock.inode)}`;
  return encodeUtf8(
    `${PRIVATE_RUNTIME_REMOVE_STAGE_HEADER}\nstate=${record.state}\nowner-pid=${String(record.ownerPid)}\nowner-start=${record.ownerStartToken}\nparent-dev=${String(record.parent.directoryDevice)}\nparent-ino=${String(record.parent.directoryInode)}\nsource-name=${record.sourceName}\nsource-dev=${String(record.source.directoryDevice)}\nsource-ino=${String(record.source.directoryInode)}\nsource-owner=${record.ownerRequired ? "required" : "detached"}\nsource-lock=${lock}\n`,
  );
}

export function unlinkRemovalStageRecord(stage: RemovalStage, budget: CleanupBudget): void {
  if (stage.descriptor === null) throw new Error("removal stage descriptor is closed");
  const recordPath = stageRecordPath(stage);
  if (recordPath === null) throw new Error("removal stage record authority unavailable");
  consumeCleanupBudget(budget);
  unlinkSync(recordPath);
  syncPrivateRuntimeDirectory(stage.descriptor, budget);
}

export function removeRemovalStageTemporaryRecords(
  stage: RemovalStage,
  budget: CleanupBudget,
): boolean {
  if (stage.descriptor === null) return false;
  const stagePath = descriptorRelativePath(stage.descriptor, ".");
  if (stagePath === null) return false;
  let directory: ReturnType<typeof opendirSync> | null = null;
  try {
    directory = opendirSync(stagePath, { bufferSize: 8 });
    while (true) {
      consumeCleanupBudget(budget);
      const entry = directory.readSync();
      if (entry === null) return true;
      if (!PRIVATE_RUNTIME_REMOVE_STAGE_RECORD_TEMP_PATTERN.test(entry.name)) continue;
      const path = descriptorRelativePath(stage.descriptor, entry.name);
      if (path === null) return false;
      consumeCleanupBudget(budget);
      const descriptor = openSync(path, constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW);
      try {
        const stats = fstatSync(descriptor, { bigint: false });
        if (!isPrivateRuntimeLockStats(stats) || stats.nlink !== 1) return false;
      } finally {
        closePrivateRuntimeDescriptor(descriptor);
      }
      consumeCleanupBudget(budget);
      unlinkSync(path);
      syncPrivateRuntimeDirectory(stage.descriptor, budget);
    }
  } catch {
    return false;
  } finally {
    if (directory !== null) {
      try {
        directory.closeSync();
      } catch {
        // The descriptor may already have been closed after a read failure.
      }
    }
  }
}
