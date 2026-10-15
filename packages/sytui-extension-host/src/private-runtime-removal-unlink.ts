import {
  constants,
  fstatSync,
  fsyncSync,
  openSync,
  opendirSync,
  rmdirSync,
  unlinkSync,
} from "node:fs";
import {
  PRIVATE_RUNTIME_NOFOLLOW,
  closePrivateRuntimeDescriptor,
  consumeCleanupBudget,
  isPrivateRuntimeDirectoryStats,
  isPrivateRuntimeLockStats,
  isPrivateRuntimeRootStats,
  matchesPrivateRuntimeDirectoryStats,
  type CleanupBudget,
} from "./private-runtime-shared.ts";
import { privateRuntimePathMissing } from "./private-runtime-tree.ts";
import {
  descriptorRelativePath,
  removalStagePath,
  stageRecordPath,
  PRIVATE_RUNTIME_REMOVE_STAGE_RECORD_TEMP_PATTERN,
} from "./private-runtime-removal-validation.ts";
import { type RemovalStage } from "./private-runtime-removal-types.ts";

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

export { writeRemovalStageRecord } from "./private-runtime-removal-record.ts";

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
