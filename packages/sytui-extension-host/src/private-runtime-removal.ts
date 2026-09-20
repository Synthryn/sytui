import {
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdtempSync,
  openSync,
  opendirSync,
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
  type PrivateRuntimeOwnership,
} from "./private-runtime-shared.ts";
import {
  PRIVATE_RUNTIME_REMOVE_STAGE_PREFIX,
  removePrivateRuntimeDirectoryEntryStagedDarwin,
} from "./private-runtime-darwin-removal.ts";
import { privateRuntimeProcessStartToken } from "./private-runtime-process.ts";
import { privateRuntimePathMissing } from "./private-runtime-tree.ts";
import { retirePrivateRuntimeEntry } from "./private-runtime-retirement.ts";
import { encodeUtf8 } from "./trusted-bytes.ts";
import {
  closePrivateRuntimeCleanupStage,
  commitPrivateRuntimeRemovalStage,
  releasePrivateRuntimeCleanupStage,
  reservePrivateRuntimeCleanupStage,
} from "./private-runtime-cleanup-journal.ts";
import {
  PRIVATE_RUNTIME_REMOVE_STAGE_HEADER,
  PRIVATE_RUNTIME_REMOVE_STAGE_RECORD,
  PRIVATE_RUNTIME_REMOVE_STAGE_RECORD_TEMP_PREFIX,
  type RemovalOwnership,
  type RemovalStage,
  type RemovalStageRecord,
  type RemovalStageState,
} from "./private-runtime-removal-types.ts";

export { PRIVATE_RUNTIME_REMOVE_STAGE_PREFIX } from "./private-runtime-darwin-removal.ts";
export * from "./private-runtime-removal-types.ts";
const PRIVATE_RUNTIME_REMOVE_STAGE_NAME_PATTERN = /^[A-Za-z0-9._-]+$/u;
const PRIVATE_RUNTIME_REMOVE_STAGE_RECORD_TEMP_PATTERN = /^\.sytui-remove-record-[0-9]+-[0-9]+$/u;
const PRIVATE_RUNTIME_REMOVE_ROLLBACK_WORK = 16;
const PRIVATE_RUNTIME_REMOVE_ROLLBACK_NS = 25_000_000n;
let nextRemovalStageRecordGeneration = 0;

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
  if (remainingWork <= 0) return null;
  if (forwardDeadline <= process.hrtime.bigint()) return null;
  // A tiny budget must still be allowed to publish the identity-bound move.
  // If rollback cannot be afforded afterward, the committed stage remains the
  // retry authority instead of restoring through an exhausted budget.
  const rollbackReserve =
    remainingWork > PRIVATE_RUNTIME_REMOVE_ROLLBACK_WORK ? PRIVATE_RUNTIME_REMOVE_ROLLBACK_WORK : 0;
  return {
    deadline: forwardDeadline,
    maxWork: budget.maxWork - rollbackReserve,
    get work(): number {
      return budget.work;
    },
    set work(value: number) {
      budget.work = value;
    },
  };
}

/** Remove an attested empty directory with Linux descriptor checks.
 * Cooperative same-UID mutation is outside this cleanup contract.
 */
export function removePrivateRuntimeDirectoryEntry(
  parentDescriptor: number,
  name: string,
  ownership: RemovalOwnership,
  budget: CleanupBudget,
  path: string | null = null,
  ownerDescriptor: number | null = null,
): boolean {
  return removePrivateRuntimeDirectoryEntryInternal(
    parentDescriptor,
    name,
    ownership,
    budget,
    path,
    ownerDescriptor,
    false,
  );
}

/**
 * Remove a directory that is already inside a host-created, identity-attested
 * quarantine. The public/root-scavenging entry point stays fail-closed on
 * macOS because Node has no descriptor-relative no-replace rmdir primitive.
 */
export function removePrivateRuntimeDirectoryEntryAttested(
  parentDescriptor: number,
  name: string,
  ownership: RemovalOwnership,
  budget: CleanupBudget,
  path: string | null = null,
  ownerDescriptor: number | null = null,
): boolean {
  return removePrivateRuntimeDirectoryEntryInternal(
    parentDescriptor,
    name,
    ownership,
    budget,
    path,
    ownerDescriptor,
    true,
  );
}

function removePrivateRuntimeDirectoryEntryInternal(
  parentDescriptor: number,
  name: string,
  ownership: RemovalOwnership,
  budget: CleanupBudget,
  path: string | null,
  ownerDescriptor: number | null,
  allowAttestedPathRemoval: boolean,
): boolean {
  if (process.platform !== "linux" && !allowAttestedPathRemoval) return false;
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
    if (process.platform !== "linux")
      return allowAttestedPathRemoval
        ? removePrivateRuntimeDirectoryEntryStagedDarwin(
            parentDescriptor,
            childPath,
            descriptor,
            ownership,
            budget,
          )
        : false;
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

function descriptorRelativePath(descriptor: number, name: string): string | null {
  if (process.platform !== "linux" || (name !== "." && !isPrivateRuntimeRemovalName(name)))
    return null;
  return `/proc/self/fd/${String(descriptor)}/${name}`;
}

function stageEntryPath(stage: RemovalStage): string | null {
  return stage.descriptor === null ? null : descriptorRelativePath(stage.descriptor, "entry");
}

function stageRecordPath(stage: RemovalStage): string | null {
  return stage.descriptor === null
    ? null
    : descriptorRelativePath(stage.descriptor, PRIVATE_RUNTIME_REMOVE_STAGE_RECORD);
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

function removalStagePath(stage: RemovalStage): string | null {
  const name = stage.directory.slice(stage.directory.lastIndexOf("/") + 1);
  return isPrivateRuntimeRemovalName(name)
    ? descriptorRelativePath(stage.parentDescriptor, name)
    : null;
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
  const cleanupJournal = reservePrivateRuntimeCleanupStage("remove");
  if (cleanupJournal === null) return null;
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
    ownerRequired: ownerDescriptor === null,
  };
}

export function matchesRemovalStageEntry(
  path: string,
  record: RemovalStageRecord,
  budget: CleanupBudget,
  entryDescriptor: number | null = null,
): boolean {
  let lockDescriptor: number | null = null;
  try {
    consumeCleanupBudget(budget);
    const stats =
      entryDescriptor === null
        ? process.platform === "linux"
          ? null
          : lstatSync(path)
        : fstatSync(entryDescriptor, { bigint: false });
    if (stats === null) return false;
    if (!matchesPrivateRuntimeDirectoryStats(stats, record.source)) return false;
    if (record.lock === null) return true;
    try {
      consumeCleanupBudget(budget);
      const lockPath =
        entryDescriptor === null
          ? join(path, PRIVATE_RUNTIME_OWNER_FILE)
          : descriptorRelativePath(entryDescriptor, PRIVATE_RUNTIME_OWNER_FILE);
      if (lockPath === null) return false;
      lockDescriptor = openSync(lockPath, constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW);
      const lockStats = fstatSync(lockDescriptor, { bigint: false });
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
  } finally {
    if (lockDescriptor !== null) closePrivateRuntimeDescriptor(lockDescriptor);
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
  // Node has no no-replace directory rename primitive. Leaving the entry in
  // its descriptor-anchored stage is safer than replacing a raced destination.
  if (process.platform !== "linux") return;
  if (
    stage.entryDescriptor === null ||
    !matchesRemovalStageEntry(stage.path, record, budget, stage.entryDescriptor)
  )
    return;
  // A descriptor-relative no-replace native seam can be added when the host
  // exposes one. Node's renameSync replaces an existing destination.
  void childPath;
}
