import {
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  rmdirSync,
  unlinkSync,
  type Stats,
} from "node:fs";
import { basename, join } from "node:path";
import { createGenerationDirectory } from "./private-runtime-generation.ts";
import {
  PRIVATE_RUNTIME_CLEANUP_MAX_MS,
  PRIVATE_RUNTIME_CLEANUP_MAX_WORK,
  PRIVATE_RUNTIME_OWNER_FILE,
  PRIVATE_RUNTIME_NOFOLLOW,
  PRIVATE_RUNTIME_OWNERLESS_RECLAIM_PATTERN,
  PRIVATE_RUNTIME_OWNERLESS_RECLAIM_PREFIX,
  PRIVATE_RUNTIME_ROOT,
  closePrivateRuntimeDescriptor,
  createCleanupBudget,
  consumeCleanupBudget,
  isErrno,
  isPrivateRuntimeDirectoryStats,
  isPrivateRuntimeLockStats,
  matchesPrivateRuntimeDirectoryOwnership,
  matchesPrivateRuntimeDirectoryStats,
  matchesPrivateRuntimeRoot,
  openPrivateRuntimeRoot,
  samePrivateRuntimeIdentity,
  type CleanupBudget,
  type PrivateRuntimeDirectoryOwnership,
  type PrivateRuntimeRootIdentity,
} from "./private-runtime-shared.ts";
import {
  isPrivateRuntimeDirectoryEmpty,
  readPrivateRuntimeDirectory,
} from "./private-runtime-tree.ts";
import {
  removePrivateRuntimeDirectoryEntry,
  removePrivateRuntimeDirectoryEntryAttested,
  openPrivateRuntimeDirectoryForRemoval,
} from "./private-runtime-removal.ts";
import { reclaimPrivateRuntimeRemovalStages } from "./private-runtime-removal-recovery.ts";
import { retirePrivateRuntimeEntry } from "./private-runtime-retirement.ts";
import {
  closePrivateRuntimeCleanupStage,
  commitPrivateRuntimeCleanupStage,
  releasePrivateRuntimeCleanupStage,
  reservePrivateRuntimeCleanupStage,
  type PrivateRuntimeCleanupStageJournal,
} from "./private-runtime-cleanup-journal.ts";

export {
  openPrivateRuntimeDirectoryForRemoval,
  PRIVATE_RUNTIME_REMOVE_STAGE_PREFIX,
  removePrivateRuntimeDirectoryEntry,
  removePrivateRuntimeDirectoryEntryAttested,
} from "./private-runtime-removal.ts";
export {
  reclaimPrivateRuntimeRemovalStage,
  reclaimPrivateRuntimeRemovalStages,
} from "./private-runtime-removal-recovery.ts";

export function removeFreshPrivateRuntimeDirectory(
  parentDescriptor: number,
  name: string,
  ownership: PrivateRuntimeDirectoryOwnership,
  budget: CleanupBudget,
  path: string,
): boolean {
  if (process.platform !== "linux") return false;
  const childPath =
    process.platform === "linux" ? `/proc/self/fd/${String(parentDescriptor)}/${name}` : path;
  const descriptor = openPrivateRuntimeDirectoryForRemoval(
    parentDescriptor,
    childPath,
    ownership,
    budget,
    null,
  );
  if (descriptor === null) return false;
  try {
    consumeCleanupBudget(budget);
    rmdirSync(childPath);
    consumeCleanupBudget(budget);
    const removed = fstatSync(descriptor, { bigint: false });
    return matchesPrivateRuntimeDirectoryStats(removed, ownership) && removed.nlink === 0;
  } catch {
    return false;
  } finally {
    closePrivateRuntimeDescriptor(descriptor);
  }
}

/** Move an empty ownerless directory to a durable, recoverable staging path. */
export function reclaimPrivateRuntimeOwnerlessQuarantine(
  directory: string,
  ownership: PrivateRuntimeDirectoryOwnership,
  budget: CleanupBudget,
): boolean {
  let descriptor: number | null = null;
  let rootDescriptor: number | null = null;
  try {
    consumeCleanupBudget(budget);
    const root = openPrivateRuntimeRoot();
    if (root === null) return false;
    rootDescriptor = root.descriptor;
    descriptor = openSync(
      directory,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const stats = fstatSync(descriptor, { bigint: false });
    if (!matchesPrivateRuntimeDirectoryStats(stats, ownership)) return false;
    const entries = readPrivateRuntimeDirectory(directory, budget);
    if (entries.length !== 0) return false;
    consumeCleanupBudget(budget);
    const finalStats = lstatSync(directory);
    if (!matchesPrivateRuntimeDirectoryStats(finalStats, ownership)) return false;

    if (process.platform !== "linux") {
      if (
        !removePrivateRuntimeDirectoryEntryAttested(
          rootDescriptor,
          basename(directory),
          ownership,
          budget,
          directory,
        )
      )
        return false;
      syncPrivateRuntimeDirectory(rootDescriptor, budget);
      return true;
    }

    return reclaimOwnerlessLinuxStage(directory, ownership, budget, rootDescriptor, root.identity);
  } catch {
    return false;
  } finally {
    if (rootDescriptor !== null) closePrivateRuntimeDescriptor(rootDescriptor);
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
  }
}

function reclaimOwnerlessLinuxStage(
  directory: string,
  ownership: PrivateRuntimeDirectoryOwnership,
  budget: CleanupBudget,
  rootDescriptor: number,
  rootIdentity: PrivateRuntimeRootIdentity,
): boolean {
  let stagingDirectory: string | null = null;
  let stagingOwnership: PrivateRuntimeDirectoryOwnership | null = null;
  let stagingDescriptor: number | null = null;
  let stagedMoved = false;
  const cleanupJournal = reservePrivateRuntimeCleanupStage("ownerless");
  if (cleanupJournal === null) return false;
  try {
    const stage = createOwnerlessCleanupStage(ownership, rootDescriptor, rootIdentity, budget);
    stagingDirectory = stage.directory;
    stagingDescriptor = stage.descriptor;
    const stagingStats = stage.stats;
    stagingOwnership = stage.ownership;
    const stagedDirectory = join(stagingDirectory, "directory");
    consumeCleanupBudget(budget);
    if (!matchesPrivateRuntimeRoot(rootDescriptor, rootIdentity))
      throw new Error("private runtime root changed before staging");
    const retired = retirePrivateRuntimeEntry(
      directory,
      ownership.directoryDevice,
      ownership.directoryInode,
      stagedDirectory,
      stagingDescriptor,
      stagingStats.dev,
      stagingStats.ino,
      budget,
      null,
      {
        path: PRIVATE_RUNTIME_ROOT,
        descriptor: rootDescriptor,
        device: rootIdentity.device,
        inode: rootIdentity.inode,
      },
    );
    if (retired.outcome !== "retired")
      throw new Error(`private runtime staging retirement ${retired.outcome}`);
    stagedMoved = true;
    syncPrivateRuntimeDirectory(stagingDescriptor, budget);
    syncPrivateRuntimeDirectory(rootDescriptor, budget);
    commitOwnerlessCleanupStage(
      cleanupJournal,
      stagingStats,
      rootDescriptor,
      stagingDescriptor,
      budget,
    );
    closePrivateRuntimeCleanupStage(cleanupJournal);
    if (
      !removePrivateRuntimeDirectoryEntry(
        stagingDescriptor,
        "directory",
        ownership,
        budget,
        stagedDirectory,
      )
    )
      throw new Error("private runtime staged directory could not be removed");
    syncPrivateRuntimeDirectory(stagingDescriptor, budget);
    closePrivateRuntimeDescriptor(stagingDescriptor);
    stagingDescriptor = null;
    if (
      stagingOwnership === null ||
      !removePrivateRuntimeDirectoryEntry(
        rootDescriptor,
        basename(stagingDirectory),
        stagingOwnership,
        budget,
        stagingDirectory,
      )
    )
      throw new Error("private runtime staging directory could not be removed");
    syncPrivateRuntimeDirectory(rootDescriptor, budget);
    stagingDirectory = null;
    consumeCleanupBudget(budget);
    if (!matchesPrivateRuntimeRoot(rootDescriptor, rootIdentity)) return false;
    consumeCleanupBudget(budget);
    try {
      lstatSync(directory);
      return false;
    } catch (cause: unknown) {
      if (isErrno(cause, "ENOENT")) return true;
      throw cause;
    }
  } catch (cause: unknown) {
    if (!stagedMoved && stagingDirectory !== null && stagingOwnership !== null) {
      const removed = isErrno(cause, "EXDEV")
        ? removeFreshPrivateRuntimeDirectory(
            rootDescriptor,
            basename(stagingDirectory),
            stagingOwnership,
            budget,
            stagingDirectory,
          )
        : removePrivateRuntimeDirectoryEntry(
            rootDescriptor,
            basename(stagingDirectory),
            stagingOwnership,
            budget,
            stagingDirectory,
          );
      if (removed) {
        syncPrivateRuntimeDirectory(rootDescriptor, budget);
        stagingDirectory = null;
      }
    }
    return false;
  } finally {
    if (stagingDescriptor !== null) closePrivateRuntimeDescriptor(stagingDescriptor);
    releaseOwnerlessCleanupStage(cleanupJournal, stagingOwnership, stagingDirectory === null);
  }
}

function releaseOwnerlessCleanupStage(
  journal: PrivateRuntimeCleanupStageJournal,
  ownership: PrivateRuntimeDirectoryOwnership | null,
  removed: boolean,
): void {
  releasePrivateRuntimeCleanupStage(
    journal,
    ownership === null
      ? null
      : { device: ownership.directoryDevice, inode: ownership.directoryInode },
    removed,
  );
}

function directoryOwnership(stats: Stats): PrivateRuntimeDirectoryOwnership {
  return { directoryDevice: stats.dev, directoryInode: stats.ino };
}

export function createOwnerlessCleanupStage(
  ownership: PrivateRuntimeDirectoryOwnership,
  rootDescriptor: number,
  rootIdentity: PrivateRuntimeRootIdentity,
  budget: CleanupBudget,
): {
  readonly descriptor: number;
  readonly directory: string;
  readonly ownership: PrivateRuntimeDirectoryOwnership;
  readonly stats: Stats;
} {
  consumeCleanupBudget(budget);
  const rootPath = privateRuntimeDescriptorPath(rootDescriptor);
  if (rootPath === null) throw new Error("private runtime root descriptor is unavailable");
  const directory = createGenerationDirectory(
    rootPath,
    `${PRIVATE_RUNTIME_OWNERLESS_RECLAIM_PREFIX}${String(ownership.directoryDevice)}-${String(ownership.directoryInode)}-`,
  );
  consumeCleanupBudget(budget);
  if (!matchesPrivateRuntimeRoot(rootDescriptor, rootIdentity))
    throw new Error("private runtime root changed while staging");
  const descriptor = openSync(
    directory,
    constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
  );
  try {
    const stats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeDirectoryStats(stats))
      throw new Error("private runtime staging directory is invalid");
    return { descriptor, directory, ownership: directoryOwnership(stats), stats };
  } catch (cause: unknown) {
    closePrivateRuntimeDescriptor(descriptor);
    throw cause;
  }
}

function commitOwnerlessCleanupStage(
  journal: PrivateRuntimeCleanupStageJournal,
  stats: Stats,
  rootDescriptor: number,
  stageDescriptor: number,
  budget: CleanupBudget,
): void {
  syncPrivateRuntimeDirectory(rootDescriptor, budget);
  syncPrivateRuntimeDirectory(stageDescriptor, budget);
  if (!commitPrivateRuntimeCleanupStage(journal, stats.dev, stats.ino))
    throw new Error("private runtime cleanup journal did not commit ownerless stage");
}

export function cleanupFailedPrivateRuntimeQuarantine(
  parent: string,
  parentOwnership: PrivateRuntimeDirectoryOwnership,
  parentDirectoryDescriptor: number,
  parentLockDescriptor: number | null,
  protectedParent: string | null,
  trash: string | null,
  trashOwnership: PrivateRuntimeDirectoryOwnership | null,
): void {
  const budget = createCleanupBudget(
    PRIVATE_RUNTIME_CLEANUP_MAX_WORK,
    PRIVATE_RUNTIME_CLEANUP_MAX_MS,
  );
  let rootDescriptor: number | null = null;
  try {
    const root = openPrivateRuntimeRoot();
    if (root === null) return;
    rootDescriptor = root.descriptor;
    const parentStats = fstatSync(parentDirectoryDescriptor, { bigint: false });
    if (
      !isPrivateRuntimeDirectoryStats(parentStats) ||
      parentStats.dev !== parentOwnership.directoryDevice ||
      parentStats.ino !== parentOwnership.directoryInode ||
      !matchesPrivateRuntimeRoot(rootDescriptor, root.identity)
    )
      return;
    const parentPathStats = lstatSync(parent);
    if (!samePrivateRuntimeIdentity(parentPathStats, parentStats.dev, parentStats.ino)) return;
    if (parentLockDescriptor !== null && protectedParent !== null) {
      const lockStats = fstatSync(parentLockDescriptor, { bigint: false });
      const ownerPath = join(protectedParent, PRIVATE_RUNTIME_OWNER_FILE);
      const ownerStats = lstatSync(ownerPath);
      if (
        isPrivateRuntimeLockStats(lockStats) &&
        isPrivateRuntimeLockStats(ownerStats) &&
        samePrivateRuntimeIdentity(ownerStats, lockStats.dev, lockStats.ino)
      )
        unlinkSync(ownerPath);
    }
    if (
      trash !== null &&
      trashOwnership !== null &&
      matchesPrivateRuntimeDirectoryOwnership(trash, trashOwnership) &&
      isPrivateRuntimeDirectoryEmpty(trash, budget) &&
      !removePrivateRuntimeDirectoryEntryAttested(
        parentDirectoryDescriptor,
        basename(trash),
        trashOwnership,
        budget,
        trash,
      )
    )
      return;
    if (
      isPrivateRuntimeDirectoryEmpty(parent, budget) &&
      !removePrivateRuntimeDirectoryEntryAttested(
        rootDescriptor,
        basename(parent),
        { directoryDevice: parentStats.dev, directoryInode: parentStats.ino },
        budget,
        parent,
      )
    )
      return;
  } catch {
    // Never remove an incompletely attested quarantine or one containing data.
  } finally {
    if (rootDescriptor !== null) closePrivateRuntimeDescriptor(rootDescriptor);
  }
}

/** Recover a crash- or budget-left ownerless cleanup stage at startup. */
export function reclaimPrivateRuntimeOwnerlessStaging(
  stagingDirectory: string,
  budget: CleanupBudget,
  expectedIdentity: { readonly device: number; readonly inode: number } | null = null,
): boolean {
  const name = basename(stagingDirectory);
  const identity = ownerlessStagingIdentity(name);
  if (identity === null) return false;

  let rootDescriptor: number | null = null;
  try {
    consumeCleanupBudget(budget);
    const root = openPrivateRuntimeRoot();
    if (root === null) return false;
    rootDescriptor = root.descriptor;
    const rootPath = privateRuntimeDescriptorPath(rootDescriptor);
    if (rootPath === null) return false;
    const protectedStagingDirectory =
      process.platform === "linux" ? join(rootPath, name) : stagingDirectory;
    return reclaimPrivateRuntimeOwnerlessStagingEntry(
      rootDescriptor,
      root.identity,
      stagingDirectory,
      protectedStagingDirectory,
      name,
      identity,
      expectedIdentity,
      budget,
    );
  } catch {
    return false;
  } finally {
    if (rootDescriptor !== null) closePrivateRuntimeDescriptor(rootDescriptor);
  }
}

function ownerlessStagingIdentity(name: string): PrivateRuntimeDirectoryOwnership | null {
  const match = PRIVATE_RUNTIME_OWNERLESS_RECLAIM_PATTERN.exec(name);
  if (match?.[1] === undefined || match[2] === undefined) return null;
  const directoryDevice = Number(match[1]);
  const directoryInode = Number(match[2]);
  return Number.isSafeInteger(directoryDevice) && Number.isSafeInteger(directoryInode)
    ? { directoryDevice, directoryInode }
    : null;
}

function reclaimPrivateRuntimeOwnerlessStagingEntry(
  rootDescriptor: number,
  rootIdentity: PrivateRuntimeRootIdentity,
  stagingDirectory: string,
  protectedStagingDirectory: string,
  name: string,
  identity: PrivateRuntimeDirectoryOwnership,
  expectedIdentity: { readonly device: number; readonly inode: number } | null,
  budget: CleanupBudget,
): boolean {
  let stagingDescriptor: number | null = null;
  try {
    consumeCleanupBudget(budget);
    const pathStats = lstatSync(stagingDirectory);
    if (!isPrivateRuntimeDirectoryStats(pathStats)) return false;
    if (
      expectedIdentity !== null &&
      (pathStats.dev !== expectedIdentity.device || pathStats.ino !== expectedIdentity.inode)
    )
      return false;
    consumeCleanupBudget(budget);
    if (!matchesPrivateRuntimeRoot(rootDescriptor, rootIdentity)) return false;
    consumeCleanupBudget(budget);
    stagingDescriptor = openSync(
      protectedStagingDirectory,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const stagingStats = fstatSync(stagingDescriptor, { bigint: false });
    if (!isPrivateRuntimeDirectoryStats(stagingStats)) return false;
    if (
      stagingStats.dev !== pathStats.dev ||
      stagingStats.ino !== pathStats.ino ||
      (expectedIdentity !== null &&
        (stagingStats.dev !== expectedIdentity.device ||
          stagingStats.ino !== expectedIdentity.inode))
    )
      return false;
    const stagedDirectory = join(protectedStagingDirectory, "directory");
    const removeDirectoryEntry =
      process.platform === "linux"
        ? removePrivateRuntimeDirectoryEntry
        : removePrivateRuntimeDirectoryEntryAttested;
    const stagedStats = optionalPrivateRuntimeStats(stagedDirectory, budget);
    if (stagedStats !== null) {
      let stagedDescriptor: number | null = null;
      try {
        consumeCleanupBudget(budget);
        stagedDescriptor = openSync(
          stagedDirectory,
          constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
        );
        const retained = fstatSync(stagedDescriptor, { bigint: false });
        if (!matchesPrivateRuntimeDirectoryStats(retained, identity)) return false;
        reclaimPrivateRuntimeRemovalStages(stagedDescriptor, stagedDirectory, budget);
      } finally {
        if (stagedDescriptor !== null) closePrivateRuntimeDescriptor(stagedDescriptor);
      }
      if (
        !matchesPrivateRuntimeDirectoryStats(stagedStats, identity) ||
        !isPrivateRuntimeDirectoryEmpty(stagedDirectory, budget) ||
        !removeDirectoryEntry(stagingDescriptor, "directory", identity, budget, stagedDirectory)
      )
        return false;
      syncPrivateRuntimeDirectory(stagingDescriptor, budget);
    }
    reclaimPrivateRuntimeRemovalStages(stagingDescriptor, protectedStagingDirectory, budget);
    closePrivateRuntimeDescriptor(stagingDescriptor);
    stagingDescriptor = null;
    const stageOwnership =
      expectedIdentity === null
        ? { directoryDevice: stagingStats.dev, directoryInode: stagingStats.ino }
        : { directoryDevice: expectedIdentity.device, directoryInode: expectedIdentity.inode };
    consumeCleanupBudget(budget);
    if (!matchesPrivateRuntimeRoot(rootDescriptor, rootIdentity)) return false;
    if (
      !removeDirectoryEntry(rootDescriptor, name, stageOwnership, budget, protectedStagingDirectory)
    )
      return false;
    syncPrivateRuntimeDirectory(rootDescriptor, budget);
    return true;
  } catch {
    return false;
  } finally {
    if (stagingDescriptor !== null) closePrivateRuntimeDescriptor(stagingDescriptor);
  }
}

function optionalPrivateRuntimeStats(path: string, budget: CleanupBudget): Stats | null {
  try {
    consumeCleanupBudget(budget);
    return lstatSync(path);
  } catch (cause: unknown) {
    if (isErrno(cause, "ENOENT")) return null;
    throw cause;
  }
}

function syncPrivateRuntimeDirectory(descriptor: number, budget: CleanupBudget): void {
  consumeCleanupBudget(budget);
  fsyncSync(descriptor);
}

function privateRuntimeDescriptorPath(descriptor: number): string | null {
  if (process.platform !== "linux") return PRIVATE_RUNTIME_ROOT;
  const descriptorPath = `/proc/self/fd/${String(descriptor)}`;
  try {
    lstatSync(descriptorPath);
    return descriptorPath;
  } catch {
    return null;
  }
}
