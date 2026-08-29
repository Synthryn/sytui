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
import { basename, dirname, join } from "node:path";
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
  isPrivateRuntimeRootStats,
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

const PRIVATE_RUNTIME_REMOVE_PREFIX = ".sytui-remove-" as const;

/** Remove an attested empty directory without racing a Linux pathname swap. */
export function removePrivateRuntimeDirectoryEntry(
  parentDescriptor: number,
  name: string,
  ownership: PrivateRuntimeDirectoryOwnership,
  budget: CleanupBudget,
  path: string | null = null,
): boolean {
  if (name.length === 0 || name === "." || name === ".." || name.includes("/")) return false;
  const childPath =
    process.platform === "linux" ? `/proc/self/fd/${String(parentDescriptor)}/${name}` : path;
  if (childPath === null || childPath.length === 0 || childPath.includes("\u0000")) return false;
  const descriptor = openPrivateRuntimeDirectoryForRemoval(
    parentDescriptor,
    childPath,
    ownership,
    budget,
  );
  if (descriptor === null) return false;
  try {
    return process.platform === "linux"
      ? removePrivateRuntimeDirectoryEntryLinux(
          parentDescriptor,
          childPath,
          descriptor,
          ownership,
          budget,
        )
      : removePrivateRuntimeDirectoryEntryDirect(childPath, descriptor, ownership, budget);
  } finally {
    closePrivateRuntimeDescriptor(descriptor);
  }
}

function openPrivateRuntimeDirectoryForRemoval(
  parentDescriptor: number,
  childPath: string,
  ownership: PrivateRuntimeDirectoryOwnership,
  budget: CleanupBudget,
): number | null {
  try {
    if (process.platform !== "linux") {
      consumeCleanupBudget(budget);
      const parentStats = fstatSync(parentDescriptor, { bigint: false });
      consumeCleanupBudget(budget);
      const pathParentStats = lstatSync(dirname(childPath));
      if (
        (!isPrivateRuntimeRootStats(parentStats) && !isPrivateRuntimeDirectoryStats(parentStats)) ||
        !samePrivateRuntimeIdentity(parentStats, pathParentStats.dev, pathParentStats.ino)
      )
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
    return descriptor;
  } catch {
    return null;
  }
}

function removePrivateRuntimeDirectoryEntryLinux(
  parentDescriptor: number,
  childPath: string,
  descriptor: number,
  ownership: PrivateRuntimeDirectoryOwnership,
  budget: CleanupBudget,
): boolean {
  let stagingDescriptor: number | null = null;
  let stagingDirectory: string | null = null;
  let stagedPath: string | null = null;
  let moved = false;
  let targetRemoved = false;
  try {
    consumeCleanupBudget(budget);
    stagingDirectory = mkdtempSync(
      `/proc/self/fd/${String(parentDescriptor)}/${PRIVATE_RUNTIME_REMOVE_PREFIX}`,
    );
    consumeCleanupBudget(budget);
    stagingDescriptor = openSync(
      stagingDirectory,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const stagingStats = fstatSync(stagingDescriptor, { bigint: false });
    if (!isPrivateRuntimeDirectoryStats(stagingStats)) return false;
    stagedPath = `/proc/self/fd/${String(stagingDescriptor)}/entry`;
    consumeCleanupBudget(budget);
    renameSync(childPath, stagedPath);
    moved = true;
    consumeCleanupBudget(budget);
    const staged = lstatSync(stagedPath);
    if (!matchesPrivateRuntimeDirectoryStats(staged, ownership)) return false;
    consumeCleanupBudget(budget);
    const stagedDescriptor = openSync(
      stagedPath,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    try {
      const stagedIdentity = fstatSync(stagedDescriptor, { bigint: false });
      if (!matchesPrivateRuntimeDirectoryStats(stagedIdentity, ownership)) return false;
      consumeCleanupBudget(budget);
      rmdirSync(stagedPath);
      targetRemoved = true;
    } finally {
      closePrivateRuntimeDescriptor(stagedDescriptor);
    }
    consumeCleanupBudget(budget);
    const removed = fstatSync(descriptor, { bigint: false });
    if (!matchesPrivateRuntimeDirectoryStats(removed, ownership) || removed.nlink !== 0)
      return false;
    consumeCleanupBudget(budget);
    rmdirSync(stagingDirectory);
    stagingDirectory = null;
    return true;
  } catch {
    return false;
  } finally {
    if (!targetRemoved && moved && stagedPath !== null && stagingDescriptor !== null)
      restorePrivateRuntimeDirectoryEntry(stagedPath, childPath, ownership, budget);
    if (stagingDirectory !== null) {
      try {
        consumeCleanupBudget(budget);
        rmdirSync(stagingDirectory);
      } catch {
        // Preserve an occupied or incompletely attested removal stage.
      }
    }
    if (stagingDescriptor !== null) closePrivateRuntimeDescriptor(stagingDescriptor);
  }
}

function removePrivateRuntimeDirectoryEntryDirect(
  childPath: string,
  _descriptor: number,
  ownership: PrivateRuntimeDirectoryOwnership,
  budget: CleanupBudget,
): boolean {
  try {
    consumeCleanupBudget(budget);
    rmdirSync(childPath);
    // Darwin does not expose a descriptor-relative directory removal primitive.
    // The path was attested immediately before this operation; a successful
    // rmdir is the only reliable postcondition once the directory is unlinked.
    return true;
  } catch {
    return false;
  }
}

function removeFreshPrivateRuntimeDirectory(
  parentDescriptor: number,
  name: string,
  ownership: PrivateRuntimeDirectoryOwnership,
  budget: CleanupBudget,
  path: string,
): boolean {
  const childPath =
    process.platform === "linux" ? `/proc/self/fd/${String(parentDescriptor)}/${name}` : path;
  const descriptor = openPrivateRuntimeDirectoryForRemoval(
    parentDescriptor,
    childPath,
    ownership,
    budget,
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

function restorePrivateRuntimeDirectoryEntry(
  stagedPath: string,
  childPath: string,
  ownership: PrivateRuntimeDirectoryOwnership,
  budget: CleanupBudget,
): void {
  try {
    consumeCleanupBudget(budget);
    const staged = lstatSync(stagedPath);
    if (!matchesPrivateRuntimeDirectoryStats(staged, ownership)) return;
    try {
      consumeCleanupBudget(budget);
      lstatSync(childPath);
      return;
    } catch (cause: unknown) {
      if (!isErrno(cause, "ENOENT")) return;
    }
    consumeCleanupBudget(budget);
    renameSync(stagedPath, childPath);
  } catch {
    // Preserve the staged entry when its original name is occupied or changed.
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
        !removePrivateRuntimeDirectoryEntry(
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
  try {
    consumeCleanupBudget(budget);
    stagingDirectory = mkdtempSync(
      join(
        PRIVATE_RUNTIME_ROOT,
        `${PRIVATE_RUNTIME_OWNERLESS_RECLAIM_PREFIX}${String(ownership.directoryDevice)}-${String(ownership.directoryInode)}-`,
      ),
    );
    consumeCleanupBudget(budget);
    if (!matchesPrivateRuntimeRoot(rootDescriptor, rootIdentity))
      throw new Error("private runtime root changed while staging");
    stagingDescriptor = openSync(
      stagingDirectory,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const stagingStats = fstatSync(stagingDescriptor, { bigint: false });
    if (!isPrivateRuntimeDirectoryStats(stagingStats))
      throw new Error("private runtime staging directory is invalid");
    stagingOwnership = {
      directoryDevice: stagingStats.dev,
      directoryInode: stagingStats.ino,
    };
    const stagedDirectory = join(stagingDirectory, "directory");
    syncPrivateRuntimeDirectory(rootDescriptor, budget);
    consumeCleanupBudget(budget);
    if (!matchesPrivateRuntimeRoot(rootDescriptor, rootIdentity))
      throw new Error("private runtime root changed before staging");
    renameSync(directory, stagedDirectory);
    stagedMoved = true;
    syncPrivateRuntimeDirectory(stagingDescriptor, budget);
    syncPrivateRuntimeDirectory(rootDescriptor, budget);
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
  }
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
      !removePrivateRuntimeDirectoryEntry(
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
      !removePrivateRuntimeDirectoryEntry(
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
  const match = PRIVATE_RUNTIME_OWNERLESS_RECLAIM_PATTERN.exec(name);
  if (match?.[1] === undefined || match[2] === undefined) return false;
  const directoryDevice = Number(match[1]);
  const directoryInode = Number(match[2]);
  if (!Number.isSafeInteger(directoryDevice) || !Number.isSafeInteger(directoryInode)) return false;

  let rootDescriptor: number | null = null;
  let stagingDescriptor: number | null = null;
  try {
    consumeCleanupBudget(budget);
    const root = openPrivateRuntimeRoot();
    if (root === null) return false;
    rootDescriptor = root.descriptor;
    if (expectedIdentity !== null) {
      consumeCleanupBudget(budget);
      const pathStats = lstatSync(stagingDirectory);
      if (pathStats.dev !== expectedIdentity.device || pathStats.ino !== expectedIdentity.inode)
        return false;
    }
    consumeCleanupBudget(budget);
    if (!matchesPrivateRuntimeRoot(rootDescriptor, root.identity)) return false;
    consumeCleanupBudget(budget);
    stagingDescriptor = openSync(
      stagingDirectory,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const stagingStats = fstatSync(stagingDescriptor, { bigint: false });
    if (!isPrivateRuntimeDirectoryStats(stagingStats)) return false;
    if (
      expectedIdentity !== null &&
      (stagingStats.dev !== expectedIdentity.device || stagingStats.ino !== expectedIdentity.inode)
    )
      return false;
    const stagedDirectory = join(stagingDirectory, "directory");
    let stagedStats: Stats | null = null;
    try {
      consumeCleanupBudget(budget);
      stagedStats = lstatSync(stagedDirectory);
    } catch (cause: unknown) {
      if (!isErrno(cause, "ENOENT")) return false;
    }
    if (stagedStats !== null) {
      if (
        !matchesPrivateRuntimeDirectoryStats(stagedStats, {
          directoryDevice,
          directoryInode,
        }) ||
        !isPrivateRuntimeDirectoryEmpty(stagedDirectory, budget)
      )
        return false;
      if (
        !removePrivateRuntimeDirectoryEntry(
          stagingDescriptor,
          "directory",
          {
            directoryDevice,
            directoryInode,
          },
          budget,
          stagedDirectory,
        )
      )
        return false;
      syncPrivateRuntimeDirectory(stagingDescriptor, budget);
      closePrivateRuntimeDescriptor(stagingDescriptor);
      stagingDescriptor = null;
    }
    const stageOwnership =
      expectedIdentity === null
        ? { directoryDevice: stagingStats.dev, directoryInode: stagingStats.ino }
        : {
            directoryDevice: expectedIdentity.device,
            directoryInode: expectedIdentity.inode,
          };
    consumeCleanupBudget(budget);
    if (!matchesPrivateRuntimeRoot(rootDescriptor, root.identity)) return false;
    if (
      !removePrivateRuntimeDirectoryEntry(
        rootDescriptor,
        name,
        stageOwnership,
        budget,
        stagingDirectory,
      )
    )
      return false;
    syncPrivateRuntimeDirectory(rootDescriptor, budget);
    return true;
  } catch {
    return false;
  } finally {
    if (stagingDescriptor !== null) closePrivateRuntimeDescriptor(stagingDescriptor);
    if (rootDescriptor !== null) closePrivateRuntimeDescriptor(rootDescriptor);
  }
}

function syncPrivateRuntimeDirectory(descriptor: number, budget: CleanupBudget): void {
  consumeCleanupBudget(budget);
  fsyncSync(descriptor);
}
