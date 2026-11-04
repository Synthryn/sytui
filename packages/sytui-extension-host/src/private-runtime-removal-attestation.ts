import { constants, fstatSync, lstatSync, openSync } from "node:fs";
import { dirname } from "node:path";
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
import { removeGenerationToken } from "./private-runtime-generation.ts";
import { removePrivateRuntimeDirectoryEntryStagedDarwin } from "./private-runtime-darwin-removal.ts";
import { removePrivateRuntimeDirectoryEntryStaged } from "./private-runtime-removal-staging.ts";
import {
  isPrivateRuntimeRemovalName,
  matchesPrivateRuntimeRemovalLock,
} from "./private-runtime-removal-validation.ts";
import type { RemovalOwnership } from "./private-runtime-removal-types.ts";

/** Remove an attested empty directory with Linux descriptor checks. */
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
    const removed =
      process.platform !== "linux"
        ? allowAttestedPathRemoval &&
          removePrivateRuntimeDirectoryEntryStagedDarwin(
            parentDescriptor,
            childPath,
            descriptor,
            ownership,
            budget,
          )
        : removePrivateRuntimeDirectoryEntryStaged(
            parentDescriptor,
            parentPath,
            childPath,
            name,
            descriptor,
            ownership,
            ownerDescriptor,
            budget,
          );
    // The retired name's generation token is dead; a nested parent simply has none.
    if (removed) removeGenerationToken(parentPath, name);
    return removed;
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
