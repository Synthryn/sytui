import {
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdtempSync,
  openSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  type Stats,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  PRIVATE_RUNTIME_LOCK_MODE,
  PRIVATE_RUNTIME_OWNER_FILE,
  PRIVATE_RUNTIME_NOFOLLOW,
  closePrivateRuntimeDescriptor,
  consumeCleanupBudget,
  isErrno,
  isPrivateRuntimeDirectoryStats,
  isPrivateRuntimeLockStats,
  isPrivateRuntimeRootStats,
  isPrivateRuntimeOwnership,
  matchesPrivateRuntimeDirectoryStats,
  matchesPrivateRuntimeLock,
  samePrivateRuntimeIdentity,
  writePrivateRuntimeBytes,
  type CleanupBudget,
  type PrivateRuntimeDirectoryOwnership,
  type PrivateRuntimeOwnership,
} from "./private-runtime-shared.ts";
import { privateRuntimePathMissing } from "./private-runtime-tree.ts";
import { encodeUtf8 } from "./trusted-bytes.ts";

export const PRIVATE_RUNTIME_REMOVE_STAGE_PREFIX = ".sytui-remove-" as const;
export const PRIVATE_RUNTIME_REMOVE_STAGE_RECORD = ".sytui-remove-record" as const;
export const PRIVATE_RUNTIME_REMOVE_STAGE_HEADER = "sytui-private-runtime-remove-v1" as const;
export const PRIVATE_RUNTIME_REMOVE_STAGE_RECORD_BYTES = 1_024;
const PRIVATE_RUNTIME_REMOVE_STAGE_NAME_PATTERN = /^[A-Za-z0-9._-]+$/u;
const PRIVATE_RUNTIME_REMOVE_ROLLBACK_WORK = 16;
const PRIVATE_RUNTIME_REMOVE_ROLLBACK_NS = 25_000_000n;

export type RemovalStageState = "moved" | "prepared" | "removed";
export type RemovalOwnership = PrivateRuntimeDirectoryOwnership | PrivateRuntimeOwnership;

export interface RemovalStageRecord {
  readonly ownerPid: number;
  readonly state: RemovalStageState;
  readonly parent: PrivateRuntimeDirectoryOwnership;
  readonly sourceName: string;
  readonly source: PrivateRuntimeDirectoryOwnership;
  readonly lock: { readonly device: number; readonly inode: number } | null;
  readonly ownerRequired: boolean;
}

export interface RemovalStage {
  readonly parentDescriptor: number;
  readonly parentPath: string;
  readonly directory: string;
  descriptor: number | null;
  readonly path: string;
  readonly recordPath: string;
  readonly identity: PrivateRuntimeDirectoryOwnership;
}

export const activeRemovalStages = new Set<string>();

export function isPrivateRuntimeRemovalName(value: string): boolean {
  return (
    value !== "." &&
    value !== ".." &&
    value.length > 0 &&
    value.length <= 255 &&
    PRIVATE_RUNTIME_REMOVE_STAGE_NAME_PATTERN.test(value)
  );
}

export function syncPrivateRuntimeDirectory(descriptor: number, budget: CleanupBudget): void {
  consumeCleanupBudget(budget);
  fsyncSync(descriptor);
}

function createRemovalForwardBudget(budget: CleanupBudget): CleanupBudget | null {
  const remainingWork = budget.maxWork - budget.work;
  const forwardDeadline = budget.deadline - PRIVATE_RUNTIME_REMOVE_ROLLBACK_NS;
  if (remainingWork <= PRIVATE_RUNTIME_REMOVE_ROLLBACK_WORK) return null;
  if (forwardDeadline <= process.hrtime.bigint()) return null;
  return {
    deadline: forwardDeadline,
    maxWork: remainingWork - PRIVATE_RUNTIME_REMOVE_ROLLBACK_WORK,
    work: 0,
  };
}

/** Remove an attested empty directory without racing a Linux pathname swap. */
export function removePrivateRuntimeDirectoryEntry(
  parentDescriptor: number,
  name: string,
  ownership: RemovalOwnership,
  budget: CleanupBudget,
  path: string | null = null,
  ownerDescriptor: number | null = null,
): boolean {
  if (
    name.length === 0 ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    !isPrivateRuntimeRemovalName(name)
  )
    return false;
  const childPath =
    process.platform === "linux" ? `/proc/self/fd/${String(parentDescriptor)}/${name}` : path;
  if (childPath === null || childPath.length === 0 || childPath.includes("\u0000")) return false;
  const parentPath =
    process.platform === "linux" ? `/proc/self/fd/${String(parentDescriptor)}` : dirname(childPath);
  const descriptor = openPrivateRuntimeDirectoryForRemoval(
    parentDescriptor,
    childPath,
    ownership,
    budget,
    ownerDescriptor,
  );
  if (descriptor === null) return false;
  try {
    return removePrivateRuntimeDirectoryEntryStaged(
      parentDescriptor,
      parentPath,
      childPath,
      name,
      descriptor,
      ownership,
      ownerDescriptor,
      budget,
    );
  } finally {
    closePrivateRuntimeDescriptor(descriptor);
  }
}

export function openPrivateRuntimeDirectoryForRemoval(
  parentDescriptor: number,
  childPath: string,
  ownership: RemovalOwnership,
  budget: CleanupBudget,
  ownerDescriptor: number | null,
): number | null {
  try {
    const parentStats = fstatSync(parentDescriptor, { bigint: false });
    if (!isPrivateRuntimeRootStats(parentStats) && !isPrivateRuntimeDirectoryStats(parentStats))
      return null;
    if (process.platform !== "linux") {
      consumeCleanupBudget(budget);
      const pathParentStats = lstatSync(dirname(childPath));
      if (!samePrivateRuntimeIdentity(parentStats, pathParentStats.dev, pathParentStats.ino))
        return null;
    }
    consumeCleanupBudget(budget);
    const before = lstatSync(childPath);
    if (!matchesPrivateRuntimeDirectoryStats(before, ownership)) return null;
    consumeCleanupBudget(budget);
    const descriptor = openSync(
      childPath,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const opened = fstatSync(descriptor, { bigint: false });
    if (!matchesPrivateRuntimeDirectoryStats(opened, ownership)) {
      closePrivateRuntimeDescriptor(descriptor);
      return null;
    }
    consumeCleanupBudget(budget);
    const final = lstatSync(childPath);
    if (!matchesPrivateRuntimeDirectoryStats(final, ownership)) {
      closePrivateRuntimeDescriptor(descriptor);
      return null;
    }
    if (
      isPrivateRuntimeOwnership(ownership) &&
      !matchesPrivateRuntimeRemovalLock(childPath, ownership, ownerDescriptor, budget)
    ) {
      closePrivateRuntimeDescriptor(descriptor);
      return null;
    }
    return descriptor;
  } catch {
    return null;
  }
}

function removePrivateRuntimeDirectoryEntryStaged(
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
  let result = false;
  try {
    result = removePrivateRuntimeDirectoryEntryStagedWithBudget(
      parentDescriptor,
      parentPath,
      childPath,
      name,
      descriptor,
      ownership,
      ownerDescriptor,
      budget,
      forwardBudget,
    );
    return result;
  } finally {
    budget.work += forwardBudget.work;
  }
}

function removePrivateRuntimeDirectoryEntryStagedWithBudget(
  parentDescriptor: number,
  parentPath: string,
  childPath: string,
  name: string,
  descriptor: number,
  ownership: RemovalOwnership,
  ownerDescriptor: number | null,
  rollbackBudget: CleanupBudget,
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
    if (!state.removed && state.moved) {
      const record = stageRecordFor(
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
    if (!state.moved) removeEmptyRemovalStage(stage, rollbackBudget);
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
  rollbackBudget: CleanupBudget,
  budget: CleanupBudget,
  state: { moved: boolean; removed: boolean },
): boolean {
  const stageDescriptor = stage.descriptor;
  if (stageDescriptor === null) return false;
  syncPrivateRuntimeDirectory(parentDescriptor, budget);
  consumeCleanupBudget(budget);
  renameSync(childPath, stage.path);
  state.moved = true;
  syncPrivateRuntimeDirectory(parentDescriptor, budget);
  syncPrivateRuntimeDirectory(stageDescriptor, budget);
  const movedRecord = stageRecordFor(
    ownership,
    sourceStats,
    parentStats,
    name,
    ownerDescriptor,
    "moved",
  );
  writeRemovalStageRecord(stage, movedRecord, budget);
  if (!matchesRemovalStageEntry(stage.path, movedRecord, budget)) return false;
  consumeCleanupBudget(budget);
  if (
    process.platform !== "linux" &&
    !matchesPrivateRuntimeDirectoryPath(
      stage.path,
      { directoryDevice: sourceStats.dev, directoryInode: sourceStats.ino },
      budget,
    )
  )
    return false;
  rmdirSync(stage.path);
  state.removed = true;
  const removedStats = fstatSync(descriptor, { bigint: false });
  if (!matchesPrivateRuntimeDirectoryStats(removedStats, ownership)) return false;
  if (!privateRuntimePathMissing(stage.path, budget)) return false;
  syncPrivateRuntimeDirectory(stageDescriptor, budget);
  const removedRecord = stageRecordFor(
    ownership,
    sourceStats,
    parentStats,
    name,
    ownerDescriptor,
    "removed",
  );
  writeRemovalStageRecord(stage, removedRecord, budget);
  unlinkRemovalStageRecord(stage, budget);
  if (!removeRemovalStageContainer(stage, budget)) {
    try {
      writeRemovalStageRecord(stage, removedRecord, rollbackBudget);
    } catch {
      // Leave the empty stage only when its durable record cannot be restored.
    }
    return false;
  }
  closePrivateRuntimeDescriptor(stageDescriptor);
  stage.descriptor = null;
  syncPrivateRuntimeDirectory(parentDescriptor, budget);
  return true;
}

export function matchesPrivateRuntimeDirectoryPath(
  path: string,
  ownership: PrivateRuntimeDirectoryOwnership,
  budget: CleanupBudget,
): boolean {
  try {
    consumeCleanupBudget(budget);
    return matchesPrivateRuntimeDirectoryStats(lstatSync(path), ownership);
  } catch {
    return false;
  }
}

export function removeRemovalStageContainer(stage: RemovalStage, budget: CleanupBudget): boolean {
  const stageDescriptor = stage.descriptor;
  try {
    if (stageDescriptor !== null) {
      consumeCleanupBudget(budget);
      const descriptorStats = fstatSync(stageDescriptor, { bigint: false });
      if (!matchesPrivateRuntimeDirectoryStats(descriptorStats, stage.identity)) return false;
    }
    const stagePath = removalStagePath(stage);
    if (stagePath === null) return false;
    consumeCleanupBudget(budget);
    const pathStats = lstatSync(stagePath);
    if (!matchesPrivateRuntimeDirectoryStats(pathStats, stage.identity)) return false;
    consumeCleanupBudget(budget);
    rmdirSync(stagePath);
    return privateRuntimePathMissing(stagePath, budget);
  } catch {
    return false;
  }
}

function removalStagePath(stage: RemovalStage): string | null {
  const name = stage.directory.slice(stage.directory.lastIndexOf("/") + 1);
  if (!isPrivateRuntimeRemovalName(name)) return null;
  if (process.platform === "linux")
    return `/proc/self/fd/${String(stage.parentDescriptor)}/${name}`;
  try {
    const parentStats = fstatSync(stage.parentDescriptor, { bigint: false });
    const pathParentStats = lstatSync(dirname(stage.directory));
    return samePrivateRuntimeIdentity(parentStats, pathParentStats.dev, pathParentStats.ino)
      ? stage.directory
      : null;
  } catch {
    return null;
  }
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
): RemovalStage | null {
  if (!isPrivateRuntimeRemovalName(sourceName)) return null;
  let directory: string | null = null;
  let descriptor: number | null = null;
  try {
    if (process.platform !== "linux") {
      consumeCleanupBudget(budget);
      const pathParentStats = lstatSync(parentPath);
      if (!samePrivateRuntimeIdentity(parentStats, pathParentStats.dev, pathParentStats.ino))
        throw new Error("private runtime removal parent changed");
    }
    consumeCleanupBudget(budget);
    directory = mkdtempSync(join(parentPath, PRIVATE_RUNTIME_REMOVE_STAGE_PREFIX));
    descriptor = openSync(
      directory,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const stageStats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeDirectoryStats(stageStats)) throw new Error("removal stage is invalid");
    const stage: RemovalStage = {
      directory,
      parentDescriptor,
      parentPath,
      descriptor,
      path: join(directory, "entry"),
      recordPath: join(directory, PRIVATE_RUNTIME_REMOVE_STAGE_RECORD),
      identity: {
        directoryDevice: stageStats.dev,
        directoryInode: stageStats.ino,
      },
    };
    writeRemovalStageRecord(
      stage,
      {
        ownerPid: process.pid,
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
        ownerRequired: ownerDescriptor === null,
      },
      budget,
    );
    return stage;
  } catch {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
    if (directory !== null) {
      try {
        rmdirSync(directory);
      } catch {
        // Preserve an incompletely created stage for a later attested retry.
      }
    }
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
  ownership: RemovalOwnership,
  sourceStats: Stats,
  parentStats: Stats,
  sourceName: string,
  ownerDescriptor: number | null,
  state: RemovalStageState,
): RemovalStageRecord {
  return {
    ownerPid: process.pid,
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
    ownerRequired: ownerDescriptor === null,
  };
}

export function matchesRemovalStageEntry(
  path: string,
  record: RemovalStageRecord,
  budget: CleanupBudget,
): boolean {
  try {
    consumeCleanupBudget(budget);
    const stats = lstatSync(path);
    if (!matchesPrivateRuntimeDirectoryStats(stats, record.source)) return false;
    if (record.lock === null) return true;
    try {
      consumeCleanupBudget(budget);
      const lockStats = lstatSync(join(path, PRIVATE_RUNTIME_OWNER_FILE));
      return (
        isPrivateRuntimeLockStats(lockStats) &&
        lockStats.dev === record.lock.device &&
        lockStats.ino === record.lock.inode
      );
    } catch (cause: unknown) {
      return !record.ownerRequired && isErrno(cause, "ENOENT");
    }
  } catch {
    return false;
  }
}

function matchesPrivateRuntimeRemovalLock(
  directory: string,
  ownership: PrivateRuntimeOwnership,
  ownerDescriptor: number | null,
  budget: CleanupBudget,
): boolean {
  if (ownerDescriptor === null)
    return matchesPrivateRuntimeLock(directory, ownership, null, budget);
  try {
    consumeCleanupBudget(budget);
    const descriptorStats = fstatSync(ownerDescriptor, { bigint: false });
    if (
      !isPrivateRuntimeLockStats(descriptorStats, true) ||
      descriptorStats.dev !== ownership.lockDevice ||
      descriptorStats.ino !== ownership.lockInode
    )
      return false;
    try {
      consumeCleanupBudget(budget);
      const pathStats = lstatSync(join(directory, PRIVATE_RUNTIME_OWNER_FILE));
      return (
        isPrivateRuntimeLockStats(pathStats) &&
        pathStats.dev === ownership.lockDevice &&
        pathStats.ino === ownership.lockInode
      );
    } catch (cause: unknown) {
      return isErrno(cause, "ENOENT");
    }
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
  consumeCleanupBudget(budget);
  const descriptor = openSync(
    stage.recordPath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | PRIVATE_RUNTIME_NOFOLLOW,
    PRIVATE_RUNTIME_LOCK_MODE,
  );
  try {
    writePrivateRuntimeBytes(descriptor, encodeRemovalStageRecord(record));
  } finally {
    closePrivateRuntimeDescriptor(descriptor);
  }
  syncPrivateRuntimeDirectory(stage.descriptor, budget);
}

function encodeRemovalStageRecord(record: RemovalStageRecord): Uint8Array {
  const lock =
    record.lock === null ? "none" : `${String(record.lock.device)},${String(record.lock.inode)}`;
  return encodeUtf8(
    `${PRIVATE_RUNTIME_REMOVE_STAGE_HEADER}\nstate=${record.state}\nowner-pid=${String(record.ownerPid)}\nparent-dev=${String(record.parent.directoryDevice)}\nparent-ino=${String(record.parent.directoryInode)}\nsource-name=${record.sourceName}\nsource-dev=${String(record.source.directoryDevice)}\nsource-ino=${String(record.source.directoryInode)}\nsource-owner=${record.ownerRequired ? "required" : "detached"}\nsource-lock=${lock}\n`,
  );
}

function unlinkRemovalStageRecord(stage: RemovalStage, budget: CleanupBudget): void {
  consumeCleanupBudget(budget);
  unlinkSync(stage.recordPath);
  if (stage.descriptor !== null) syncPrivateRuntimeDirectory(stage.descriptor, budget);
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
  // Darwin has no descriptor-relative rename/unlink primitive in Node. Never
  // move a staged directory back through a pathname that can be swapped.
  if (process.platform !== "linux") return;
  try {
    if (!matchesRemovalStageEntry(stage.path, record, budget)) return;
    consumeCleanupBudget(budget);
    lstatSync(childPath);
    return;
  } catch (cause: unknown) {
    if (!isErrno(cause, "ENOENT")) return;
  }
  // rename() replaces an occupied destination.  The destination is checked
  // immediately before the move and the stage remains recoverable if a
  // concurrent replacement wins the race.
  try {
    consumeCleanupBudget(budget);
    renameSync(stage.path, childPath);
  } catch {
    // Preserve the staged entry when its original name is occupied or changed.
  }
}
