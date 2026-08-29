import {
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdtempSync,
  openSync,
  renameSync,
  rmdirSync,
  type Stats,
} from "node:fs";
import { basename, join } from "node:path";
import {
  PRIVATE_RUNTIME_NOFOLLOW,
  PRIVATE_RUNTIME_OWNERLESS_RECLAIM_PATTERN,
  PRIVATE_RUNTIME_OWNERLESS_RECLAIM_PREFIX,
  PRIVATE_RUNTIME_ROOT,
  closePrivateRuntimeDescriptor,
  consumeCleanupBudget,
  isErrno,
  isPrivateRuntimeDirectoryStats,
  privateRuntimePathExists,
  samePrivateRuntimeIdentity,
  type CleanupBudget,
  type PrivateRuntimeDirectoryOwnership,
} from "./private-runtime-shared.ts";
import {
  isPrivateRuntimeDirectoryEmpty,
  readPrivateRuntimeDirectory,
} from "./private-runtime-tree.ts";

/** Move an empty ownerless directory to a durable, recoverable staging path. */
export function reclaimPrivateRuntimeOwnerlessQuarantine(
  directory: string,
  ownership: PrivateRuntimeDirectoryOwnership,
  budget: CleanupBudget,
): boolean {
  let descriptor: number | null = null;
  let rootDescriptor: number | null = null;
  let stagingDescriptor: number | null = null;
  try {
    consumeCleanupBudget(budget);
    rootDescriptor = openSync(
      PRIVATE_RUNTIME_ROOT,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const rootStats = fstatSync(rootDescriptor, { bigint: false });
    if (!isPrivateRuntimeDirectoryStats(rootStats)) return false;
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

    let stagingDirectory: string | null = null;
    let stagedDirectory: string | null = null;
    try {
      consumeCleanupBudget(budget);
      stagingDirectory = mkdtempSync(
        join(
          PRIVATE_RUNTIME_ROOT,
          `${PRIVATE_RUNTIME_OWNERLESS_RECLAIM_PREFIX}${String(ownership.directoryDevice)}-${String(ownership.directoryInode)}-`,
        ),
      );
      consumeCleanupBudget(budget);
      stagingDescriptor = openSync(
        stagingDirectory,
        constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
      );
      const stagingStats = fstatSync(stagingDescriptor, { bigint: false });
      if (!isPrivateRuntimeDirectoryStats(stagingStats)) return false;
      stagedDirectory = join(stagingDirectory, "directory");
      syncPrivateRuntimeDirectory(rootDescriptor, budget);
      consumeCleanupBudget(budget);
      renameSync(directory, stagedDirectory);
      syncPrivateRuntimeDirectory(stagingDescriptor, budget);
      syncPrivateRuntimeDirectory(rootDescriptor, budget);
      if (
        !removeAttestedPrivateRuntimeDirectory(
          stagedDirectory,
          stagingDescriptor,
          ownership,
          budget,
        )
      )
        return false;
      syncPrivateRuntimeDirectory(stagingDescriptor, budget);
      closePrivateRuntimeDescriptor(stagingDescriptor);
      stagingDescriptor = null;
      if (
        !removeAttestedPrivateRuntimeDirectory(
          stagingDirectory,
          rootDescriptor,
          { directoryDevice: stagingStats.dev, directoryInode: stagingStats.ino },
          budget,
        )
      )
        return false;
      syncPrivateRuntimeDirectory(rootDescriptor, budget);
      stagingDirectory = null;
    } catch {
      return false;
    } finally {
      if (stagingDescriptor !== null) closePrivateRuntimeDescriptor(stagingDescriptor);
    }
    return !privateRuntimePathExists(directory, budget);
  } catch {
    return false;
  } finally {
    if (rootDescriptor !== null) closePrivateRuntimeDescriptor(rootDescriptor);
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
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
    rootDescriptor = openSync(
      PRIVATE_RUNTIME_ROOT,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const rootStats = fstatSync(rootDescriptor, { bigint: false });
    if (!isPrivateRuntimeDirectoryStats(rootStats)) return false;
    if (expectedIdentity !== null) {
      consumeCleanupBudget(budget);
      const pathStats = lstatSync(stagingDirectory);
      if (pathStats.dev !== expectedIdentity.device || pathStats.ino !== expectedIdentity.inode)
        return false;
    }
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
    let stagedStats: Stats | null;
    try {
      consumeCleanupBudget(budget);
      stagedStats = lstatSync(stagedDirectory);
    } catch (cause: unknown) {
      if (!isErrno(cause, "ENOENT")) return false;
      stagedStats = null;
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
        !removeAttestedPrivateRuntimeDirectory(
          stagedDirectory,
          stagingDescriptor,
          { directoryDevice, directoryInode },
          budget,
        )
      )
        return false;
      syncPrivateRuntimeDirectory(stagingDescriptor, budget);
      closePrivateRuntimeDescriptor(stagingDescriptor);
      stagingDescriptor = null;
    }
    if (
      !removeAttestedPrivateRuntimeDirectory(
        stagingDirectory,
        rootDescriptor,
        expectedIdentity === null
          ? { directoryDevice: stagingStats.dev, directoryInode: stagingStats.ino }
          : {
              directoryDevice: expectedIdentity.device,
              directoryInode: expectedIdentity.inode,
            },
        budget,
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

function removeAttestedPrivateRuntimeDirectory(
  path: string,
  parentDescriptor: number,
  ownership: PrivateRuntimeDirectoryOwnership,
  budget: CleanupBudget,
): boolean {
  let descriptor: number | null = null;
  try {
    const protectedPath = protectedPrivateRuntimeChildPath(
      parentDescriptor,
      basename(path),
      budget,
    );
    if (protectedPath === null) return false;
    consumeCleanupBudget(budget);
    const before = lstatSync(protectedPath);
    if (!matchesPrivateRuntimeDirectoryStats(before, ownership)) return false;
    consumeCleanupBudget(budget);
    descriptor = openSync(
      protectedPath,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const descriptorStats = fstatSync(descriptor, { bigint: false });
    if (!matchesPrivateRuntimeDirectoryStats(descriptorStats, ownership)) return false;
    consumeCleanupBudget(budget);
    const parentStats = fstatSync(parentDescriptor, { bigint: false });
    if (!isPrivateRuntimeDirectoryStats(parentStats)) return false;
    const finalStats = lstatSync(protectedPath);
    if (!matchesPrivateRuntimeDirectoryStats(finalStats, ownership)) return false;
    consumeCleanupBudget(budget);
    rmdirSync(protectedPath);
    consumeCleanupBudget(budget);
    const removedStats = fstatSync(descriptor, { bigint: false });
    if (
      !isPrivateRuntimeDirectoryStats(removedStats) ||
      !samePrivateRuntimeIdentity(removedStats, ownership.directoryDevice, ownership.directoryInode)
    )
      return false;
    return !privateRuntimePathExists(protectedPath, budget);
  } catch {
    return false;
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
  }
}

function protectedPrivateRuntimeChildPath(
  descriptor: number,
  name: string,
  budget: CleanupBudget,
): string | null {
  // Node has no descriptor-relative rmdir on Darwin. Preserve the stage
  // there rather than turn an identity check into a pathname deletion race.
  if (process.platform !== "linux") return null;
  const descriptorPath = `/proc/self/fd/${String(descriptor)}`;
  try {
    consumeCleanupBudget(budget);
    lstatSync(descriptorPath);
    return join(descriptorPath, name);
  } catch {
    return null;
  }
}

function matchesPrivateRuntimeDirectoryStats(
  stats: Stats,
  ownership: PrivateRuntimeDirectoryOwnership,
): boolean {
  return (
    isPrivateRuntimeDirectoryStats(stats) &&
    stats.dev === ownership.directoryDevice &&
    stats.ino === ownership.directoryInode
  );
}
