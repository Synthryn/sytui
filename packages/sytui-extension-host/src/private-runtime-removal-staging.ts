import { constants, fstatSync, lstatSync, openSync, rmdirSync, type Stats } from "node:fs";
import { dirname, join } from "node:path";
import { createRemovalStageDirectory } from "./private-runtime-generation.ts";
import {
  PRIVATE_RUNTIME_NOFOLLOW,
  closePrivateRuntimeDescriptor,
  consumeCleanupBudget,
  isPrivateRuntimeDirectoryStats,
  isPrivateRuntimeOwnership,
  isPrivateRuntimeRootStats,
  matchesPrivateRuntimeDirectoryStats,
  samePrivateRuntimeIdentity,
  type CleanupBudget,
} from "./private-runtime-shared.ts";
import { PRIVATE_RUNTIME_REMOVE_STAGE_PREFIX } from "./private-runtime-darwin-removal.ts";
import { privateRuntimeProcessStartToken } from "./private-runtime-process.ts";
import {
  isPrivateRuntimeDirectoryEmpty,
  privateRuntimePathMissing,
} from "./private-runtime-tree.ts";
import { retirePrivateRuntimeEntry } from "./private-runtime-retirement.ts";
import {
  closePrivateRuntimeCleanupStage,
  commitPrivateRuntimeRemovalStage,
  releasePrivateRuntimeCleanupStage,
  reservePrivateRuntimeCleanupStage,
  reserveScavengeCursorCleanupStage,
  preservePrivateRuntimeCleanupStage,
} from "./private-runtime-cleanup-journal.ts";
import type { ScavengeCursorLocation } from "./private-runtime-scavenge.ts";
import {
  descriptorRelativePath,
  isPrivateRuntimeRemovalName,
  matchesPrivateRuntimeRemovalLock,
  matchesRemovalStageEntry,
  stageEntryPath,
} from "./private-runtime-removal-validation.ts";
import {
  removeRemovalStageContainer,
  removeRemovalStageTemporaryRecords,
  syncPrivateRuntimeDirectory,
  unlinkRemovalStageRecord,
} from "./private-runtime-removal-unlink.ts";
import { writeRemovalStageRecord } from "./private-runtime-removal-record.ts";
import {
  PRIVATE_RUNTIME_REMOVE_STAGE_RECORD,
  type RemovalOwnership,
  type RemovalStage,
  type RemovalStageRecord,
  type RemovalStageState,
} from "./private-runtime-removal-types.ts";

const PRIVATE_RUNTIME_REMOVE_ROLLBACK_WORK = 16;
const PRIVATE_RUNTIME_REMOVE_ROLLBACK_NS = 25_000_000n;

export const activeRemovalStages = new Set<string>();

function createRemovalForwardBudget(budget: CleanupBudget): CleanupBudget | null {
  const initialWork = budget.work;
  const remainingWork = budget.maxWork - initialWork;
  const forwardDeadline = budget.deadline - PRIVATE_RUNTIME_REMOVE_ROLLBACK_NS;
  if (remainingWork <= 0 || forwardDeadline <= process.hrtime.bigint()) return null;
  const rollbackReserve =
    remainingWork > PRIVATE_RUNTIME_REMOVE_ROLLBACK_WORK ? PRIVATE_RUNTIME_REMOVE_ROLLBACK_WORK : 0;
  return {
    deadline: forwardDeadline,
    maxWork: remainingWork - rollbackReserve,
    get work(): number {
      return budget.work - initialWork;
    },
    set work(value: number) {
      budget.work = initialWork + value;
    },
  };
}

export function removePrivateRuntimeDirectoryEntryStaged(
  parentDescriptor: number,
  parentPath: string,
  childPath: string,
  name: string,
  descriptor: number,
  ownership: RemovalOwnership,
  ownerDescriptor: number | null,
  budget: CleanupBudget,
): boolean {
  const forwardBudget = createRemovalForwardBudget(budget);
  if (forwardBudget === null) return false;
  const rollbackBudget = forwardBudget.maxWork < budget.maxWork - budget.work ? budget : null;
  return removePrivateRuntimeDirectoryEntryStagedWithBudget(
    parentDescriptor,
    parentPath,
    childPath,
    name,
    descriptor,
    ownership,
    ownerDescriptor,
    rollbackBudget,
    forwardBudget,
  );
}

function removePrivateRuntimeDirectoryEntryStagedWithBudget(
  parentDescriptor: number,
  parentPath: string,
  childPath: string,
  name: string,
  descriptor: number,
  ownership: RemovalOwnership,
  ownerDescriptor: number | null,
  rollbackBudget: CleanupBudget | null,
  budget: CleanupBudget,
): boolean {
  let parentStats: Stats;
  let sourceStats: Stats;
  try {
    consumeCleanupBudget(budget);
    parentStats = fstatSync(parentDescriptor, { bigint: false });
    sourceStats = fstatSync(descriptor, { bigint: false });
    if (
      (!isPrivateRuntimeRootStats(parentStats) && !isPrivateRuntimeDirectoryStats(parentStats)) ||
      !matchesPrivateRuntimeDirectoryStats(sourceStats, ownership)
    )
      return false;
    if (
      isPrivateRuntimeOwnership(ownership) &&
      !matchesPrivateRuntimeRemovalLock(childPath, ownership, ownerDescriptor, budget)
    )
      return false;
    // Moving a nonempty ancestor would invalidate its preserved journal paths.
    const retainedPath = descriptorRelativePath(descriptor, ".");
    if (retainedPath === null || !isPrivateRuntimeDirectoryEmpty(retainedPath, budget))
      return false;
  } catch {
    return false;
  }

  const stage = createRemovalStage(
    parentDescriptor,
    parentPath,
    parentStats,
    sourceStats,
    name,
    ownership,
    ownerDescriptor,
    budget,
  );
  if (stage === null) return false;
  const stageDescriptor = stage.descriptor;
  if (stageDescriptor === null) return false;
  activeRemovalStages.add(stage.directory);
  const state = { moved: false, removed: false };
  try {
    return removePrivateRuntimeDirectoryEntryStagedPayload(
      parentDescriptor,
      childPath,
      name,
      descriptor,
      stage,
      ownership,
      ownerDescriptor,
      sourceStats,
      parentStats,
      rollbackBudget,
      budget,
      state,
    );
  } catch {
    return false;
  } finally {
    activeRemovalStages.delete(stage.directory);
    if (!state.removed && state.moved && rollbackBudget !== null) {
      const record = stageRecordFor(
        stage,
        ownership,
        sourceStats,
        parentStats,
        name,
        ownerDescriptor,
        "moved",
      );
      restorePrivateRuntimeDirectoryEntry(stage, childPath, record, rollbackBudget);
    }
    if (stage.descriptor !== null) closePrivateRuntimeDescriptor(stage.descriptor);
    if (!state.moved && rollbackBudget !== null) removeEmptyRemovalStage(stage, rollbackBudget);
    releasePrivateRuntimeCleanupStage(
      stage.cleanupJournal,
      { device: stage.identity.directoryDevice, inode: stage.identity.directoryInode },
      stage.descriptor === null,
    );
  }
}

function removePrivateRuntimeDirectoryEntryStagedPayload(
  parentDescriptor: number,
  childPath: string,
  name: string,
  descriptor: number,
  stage: RemovalStage,
  ownership: RemovalOwnership,
  ownerDescriptor: number | null,
  sourceStats: Stats,
  parentStats: Stats,
  rollbackBudget: CleanupBudget | null,
  budget: CleanupBudget,
  state: { moved: boolean; removed: boolean },
): boolean {
  const stageDescriptor = stage.descriptor;
  if (stageDescriptor === null) return false;
  stage.entryDescriptor = descriptor;
  syncPrivateRuntimeDirectory(parentDescriptor, budget);
  consumeCleanupBudget(budget);
  const stageStats = fstatSync(stageDescriptor, { bigint: false });
  const retired = retirePrivateRuntimeEntry(
    childPath,
    sourceStats.dev,
    sourceStats.ino,
    stage.path,
    stageDescriptor,
    stageStats.dev,
    stageStats.ino,
    budget,
    null,
    {
      path: dirname(childPath),
      descriptor: parentDescriptor,
      device: parentStats.dev,
      inode: parentStats.ino,
    },
  );
  if (retired.outcome !== "retired") return false;
  state.moved = true;
  syncPrivateRuntimeDirectory(parentDescriptor, budget);
  syncPrivateRuntimeDirectory(stageDescriptor, budget);
  const movedRecord = stageRecordFor(
    stage,
    ownership,
    sourceStats,
    parentStats,
    name,
    ownerDescriptor,
    "moved",
  );
  writeRemovalStageRecord(stage, movedRecord, budget);
  if (!commitPrivateRuntimeRemovalStage(stage)) return false;
  if (!matchesRemovalStageEntry(stage.path, movedRecord, budget, descriptor)) return false;
  const entryPath = stageEntryPath(stage);
  if (entryPath === null) return false;
  consumeCleanupBudget(budget);
  if (process.platform !== "linux") return false;
  rmdirSync(entryPath);
  const removedStats = fstatSync(descriptor, { bigint: false });
  if (!matchesPrivateRuntimeDirectoryStats(removedStats, ownership) || removedStats.nlink !== 0)
    return false;
  state.removed = true;
  if (rollbackBudget === null) return true;

  // The source is gone once rmdir succeeds and its retained descriptor still
  // names the attested directory (Linux also confirms that it has no links).
  // Stage finalization is best effort: keep the durable `moved` record when a
  // transient filesystem failure or budget cutoff prevents stage removal, so
  // startup can reclaim the residue without trying to restore an unlinked
  // owner.
  try {
    if (!privateRuntimePathMissing(entryPath, budget)) return true;
    syncPrivateRuntimeDirectory(stageDescriptor, budget);
    if (!removeRemovalStageTemporaryRecords(stage, budget)) return true;
    unlinkRemovalStageRecord(stage, budget);
    if (!removeRemovalStageContainer(stage, budget)) {
      try {
        writeRemovalStageRecord(
          stage,
          stageRecordFor(
            stage,
            ownership,
            sourceStats,
            parentStats,
            name,
            ownerDescriptor,
            "moved",
          ),
          rollbackBudget,
        );
      } catch {
        // The source is already removed; retain any stage residue for startup cleanup.
      }
      return true;
    }
    closePrivateRuntimeDescriptor(stageDescriptor);
    stage.descriptor = null;
    syncPrivateRuntimeDirectory(parentDescriptor, budget);
  } catch {
    // The durable moved record remains when the failure occurred before unlink.
  }
  return true;
}

function createRemovalStage(
  parentDescriptor: number,
  parentPath: string,
  parentStats: Stats,
  sourceStats: Stats,
  sourceName: string,
  ownership: RemovalOwnership,
  ownerDescriptor: number | null,
  budget: CleanupBudget,
  cursorLocation: ScavengeCursorLocation | null = null,
): RemovalStage | null {
  if (!isPrivateRuntimeRemovalName(sourceName)) return null;
  let directory: string | null = null;
  let descriptor: number | null = null;
  const cleanupJournal =
    cursorLocation === null
      ? reservePrivateRuntimeCleanupStage("remove")
      : reserveScavengeCursorCleanupStage(cursorLocation);
  if (cleanupJournal === null) return null;
  try {
    if (process.platform !== "linux") {
      consumeCleanupBudget(budget);
      const pathParentStats = lstatSync(parentPath);
      if (!samePrivateRuntimeIdentity(parentStats, pathParentStats.dev, pathParentStats.ino))
        throw new Error("private runtime removal parent changed");
    }
    consumeCleanupBudget(budget);
    directory = createRemovalStageDirectory(
      parentPath,
      parentStats,
      PRIVATE_RUNTIME_REMOVE_STAGE_PREFIX,
    );
    descriptor = openSync(
      directory,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const stageStats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeDirectoryStats(stageStats)) throw new Error("removal stage is invalid");
    const ownerStartToken = privateRuntimeProcessStartToken(process.pid, budget);
    if (ownerStartToken === null) throw new Error("private runtime removal owner is unknown");
    const entryPath = descriptorRelativePath(descriptor, "entry");
    const recordPath = descriptorRelativePath(descriptor, PRIVATE_RUNTIME_REMOVE_STAGE_RECORD);
    if (entryPath === null || recordPath === null)
      throw new Error("private runtime removal descriptor authority is unavailable");
    const stage: RemovalStage = {
      directory,
      parentDescriptor,
      parentPath,
      descriptor,
      entryDescriptor: null,
      path: entryPath,
      recordPath,
      identity: {
        directoryDevice: stageStats.dev,
        directoryInode: stageStats.ino,
      },
      ownerStartToken,
      cleanupJournal,
      ...(cursorLocation === null ? {} : { cursorLocation }),
    };
    writeRemovalStageRecord(
      stage,
      {
        ownerPid: process.pid,
        ownerStartToken,
        state: "prepared",
        parent: {
          directoryDevice: parentStats.dev,
          directoryInode: parentStats.ino,
        },
        sourceName,
        source: {
          directoryDevice: sourceStats.dev,
          directoryInode: sourceStats.ino,
        },
        lock: removalLockIdentity(ownership),
        ownerRequired: cursorLocation === null && ownerDescriptor === null,
      },
      budget,
    );
    return stage;
  } catch {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
    if (directory !== null && cursorLocation === null) {
      try {
        rmdirSync(directory);
      } catch {
        // Preserve an incompletely created stage for a later attested retry.
      }
    }
    closePrivateRuntimeCleanupStage(cleanupJournal);
    return null;
  }
}

function removalLockIdentity(
  ownership: RemovalOwnership,
): { readonly device: number; readonly inode: number } | null {
  return isPrivateRuntimeOwnership(ownership)
    ? { device: ownership.lockDevice, inode: ownership.lockInode }
    : null;
}

function stageRecordFor(
  stage: RemovalStage,
  ownership: RemovalOwnership,
  sourceStats: Stats,
  parentStats: Stats,
  sourceName: string,
  ownerDescriptor: number | null,
  state: RemovalStageState,
): RemovalStageRecord {
  return {
    ownerPid: process.pid,
    ownerStartToken: stage.ownerStartToken,
    state,
    parent: {
      directoryDevice: parentStats.dev,
      directoryInode: parentStats.ino,
    },
    sourceName,
    source: {
      directoryDevice: sourceStats.dev,
      directoryInode: sourceStats.ino,
    },
    lock: removalLockIdentity(ownership),
    ownerRequired: stage.cursorLocation === undefined && ownerDescriptor === null,
  };
}

/** Relocate the exact cursor stage for durable manual recovery, never disposal. */
export function relocateScavengeCursorRetiredStage(
  location: ScavengeCursorLocation,
  name: string,
  descriptor: number,
  budget: CleanupBudget,
): boolean {
  if (process.platform !== "linux") return false;
  // Leave room for the prepared/moved records and both parent syncs before allocating.
  if (budget.maxWork - budget.work < 32 || budget.deadline - process.hrtime.bigint() < 25_000_000n)
    return false;
  const parentStats = fstatSync(location.descriptor, { bigint: false });
  const sourceStats = fstatSync(descriptor, { bigint: false });
  if (
    !isPrivateRuntimeDirectoryStats(sourceStats) ||
    !matchesPrivateRuntimeDirectoryStats(parentStats, {
      directoryDevice: location.device,
      directoryInode: location.inode,
    })
  )
    return false;
  consumeCleanupBudget(budget);
  const namedSource = lstatSync(join(location.path, name));
  if (
    !namedSource.isDirectory() ||
    !samePrivateRuntimeIdentity(sourceStats, namedSource.dev, namedSource.ino)
  )
    return false;
  const ownership = { directoryDevice: sourceStats.dev, directoryInode: sourceStats.ino };
  const stage = createRemovalStage(
    location.descriptor,
    location.path,
    parentStats,
    sourceStats,
    name,
    ownership,
    null,
    budget,
    location,
  );
  if (stage === null) return false;
  try {
    if (stage.descriptor === null) return false;
    syncPrivateRuntimeDirectory(location.descriptor, budget);
    const moved = retirePrivateRuntimeEntry(
      join(location.path, name),
      sourceStats.dev,
      sourceStats.ino,
      stage.path,
      stage.descriptor,
      stage.identity.directoryDevice,
      stage.identity.directoryInode,
      budget,
      location,
      location,
    );
    if (moved.outcome !== "retired") return false;
    syncPrivateRuntimeDirectory(location.descriptor, budget);
    syncPrivateRuntimeDirectory(stage.descriptor, budget);
    writeRemovalStageRecord(
      stage,
      stageRecordFor(stage, ownership, sourceStats, parentStats, name, null, "moved"),
      budget,
    );
    return (
      commitPrivateRuntimeRemovalStage(stage) &&
      stage.cleanupJournal !== null &&
      preservePrivateRuntimeCleanupStage(
        stage.cleanupJournal,
        stage.identity.directoryDevice,
        stage.identity.directoryInode,
      ) === "preserved"
    );
  } finally {
    if (stage.descriptor !== null) closePrivateRuntimeDescriptor(stage.descriptor);
    closePrivateRuntimeCleanupStage(stage.cleanupJournal);
  }
}

function removeEmptyRemovalStage(stage: RemovalStage, budget: CleanupBudget): void {
  try {
    if (!removeRemovalStageContainer(stage, budget)) return;
    if (stage.descriptor !== null) {
      closePrivateRuntimeDescriptor(stage.descriptor);
      stage.descriptor = null;
    }
    syncPrivateRuntimeDirectory(stage.parentDescriptor, budget);
  } catch {
    // Preserve a stage that contains a record or a moved entry.
  }
}

export function restorePrivateRuntimeDirectoryEntry(
  stage: RemovalStage,
  childPath: string,
  record: RemovalStageRecord,
  budget: CleanupBudget,
): void {
  if (process.platform !== "linux" || stage.descriptor === null || stage.entryDescriptor === null)
    return;
  if (!matchesRemovalStageEntry(stage.path, record, budget, stage.entryDescriptor)) return;
  const destination = descriptorRelativePath(stage.parentDescriptor, record.sourceName);
  if (destination === null || childPath.slice(childPath.lastIndexOf("/") + 1) !== record.sourceName)
    return;
  try {
    const parentStats = fstatSync(stage.parentDescriptor, { bigint: false });
    const stageStats = fstatSync(stage.descriptor, { bigint: false });
    if (
      !matchesPrivateRuntimeDirectoryStats(parentStats, record.parent) ||
      !matchesPrivateRuntimeDirectoryStats(stageStats, stage.identity)
    )
      return;
    const restored = retirePrivateRuntimeEntry(
      stage.path,
      record.source.directoryDevice,
      record.source.directoryInode,
      destination,
      stage.parentDescriptor,
      parentStats.dev,
      parentStats.ino,
      budget,
      null,
      {
        path: dirname(stage.path),
        descriptor: stage.descriptor,
        device: stageStats.dev,
        inode: stageStats.ino,
      },
    );
    if (restored.outcome !== "retired") return;
    syncPrivateRuntimeDirectory(stage.parentDescriptor, budget);
    syncPrivateRuntimeDirectory(stage.descriptor, budget);
  } catch {
    // Preserve uncertain entries and records for attested startup recovery.
  }
}
