import {
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  rmdirSync,
  type Stats,
} from "node:fs";
import { dirname, join } from "node:path";
import { createRemovalStageDirectory } from "./private-runtime-generation.ts";
import {
  PRIVATE_RUNTIME_NOFOLLOW,
  closePrivateRuntimeDescriptor,
  consumeCleanupBudget,
  isPrivateRuntimeDirectoryStats,
  isPrivateRuntimeRootStats,
  matchesPrivateRuntimeDirectoryStats,
  samePrivateRuntimeIdentity,
  type CleanupBudget,
  type PrivateRuntimeDirectoryOwnership,
  type PrivateRuntimeOwnership,
} from "./private-runtime-shared.ts";
import { privateRuntimePathMissing } from "./private-runtime-tree.ts";
import { retirePrivateRuntimeEntry } from "./private-runtime-retirement.ts";
import {
  commitPrivateRuntimeCleanupStage,
  releasePrivateRuntimeCleanupStage,
  reservePrivateRuntimeCleanupStage,
} from "./private-runtime-cleanup-journal.ts";

export const PRIVATE_RUNTIME_REMOVE_STAGE_PREFIX = ".sytui-remove-" as const;

export type DarwinRemovalOwnership = PrivateRuntimeDirectoryOwnership | PrivateRuntimeOwnership;

/**
 * Node has no descriptor-relative directory removal on macOS. Move an
 * attested entry below a fresh private stage before removing it so a source
 * pathname replacement can never be the directory passed to rmdir(2).
 */
export function removePrivateRuntimeDirectoryEntryStagedDarwin(
  parentDescriptor: number,
  childPath: string,
  descriptor: number,
  ownership: DarwinRemovalOwnership,
  budget: CleanupBudget,
): boolean {
  const parentPath = dirname(childPath);
  let stageDirectory: string | null = null;
  let stageDescriptor: number | null = null;
  let stagedEntryDescriptor: number | null = null;
  let moved = false;
  let removed = false;
  let parentStats: Stats | null = null;
  let stageIdentity: { readonly device: number; readonly inode: number } | null = null;
  const cleanupJournal = reservePrivateRuntimeCleanupStage("remove");
  if (cleanupJournal === null) return false;
  try {
    parentStats = fstatSync(parentDescriptor, { bigint: false });
    if (!isPrivateRuntimeRootStats(parentStats) && !isPrivateRuntimeDirectoryStats(parentStats))
      return false;
    if (!matchesDarwinRemovalSource(parentDescriptor, parentPath, childPath, descriptor, ownership))
      return false;
    consumeCleanupBudget(budget);
    stageDirectory = createRemovalStageDirectory(
      parentPath,
      parentStats,
      PRIVATE_RUNTIME_REMOVE_STAGE_PREFIX,
    );
    consumeCleanupBudget(budget);
    stageDescriptor = openSync(
      stageDirectory,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const stageStats = fstatSync(stageDescriptor, { bigint: false });
    if (!isPrivateRuntimeDirectoryStats(stageStats)) return false;
    stageIdentity = { device: stageStats.dev, inode: stageStats.ino };
    fsyncSync(stageDescriptor);
    fsyncSync(parentDescriptor);
    const stagedEntryPath = join(stageDirectory, "entry");
    consumeCleanupBudget(budget);
    if (!samePrivateRuntimeIdentity(lstatSync(stageDirectory), stageStats.dev, stageStats.ino))
      return false;
    const retired = retirePrivateRuntimeEntry(
      childPath,
      ownership.directoryDevice,
      ownership.directoryInode,
      stagedEntryPath,
      stageDescriptor,
      stageStats.dev,
      stageStats.ino,
      budget,
      { path: parentPath, device: parentStats.dev, inode: parentStats.ino },
    );
    if (retired.outcome !== "retired") return false;
    moved = true;
    fsyncSync(stageDescriptor);
    fsyncSync(parentDescriptor);
    if (!commitPrivateRuntimeCleanupStage(cleanupJournal, stageStats.dev, stageStats.ino))
      return false;
    consumeCleanupBudget(budget);
    stagedEntryDescriptor = openSync(
      stagedEntryPath,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const stagedStats = fstatSync(stagedEntryDescriptor, { bigint: false });
    if (!matchesPrivateRuntimeDirectoryStats(stagedStats, ownership)) return false;
    consumeCleanupBudget(budget);
    const finalStagedStats = lstatSync(stagedEntryPath);
    if (!matchesPrivateRuntimeDirectoryStats(finalStagedStats, ownership)) return false;
    consumeCleanupBudget(budget);
    rmdirSync(stagedEntryPath);
    const removedStats = fstatSync(stagedEntryDescriptor, { bigint: false });
    if (!matchesPrivateRuntimeDirectoryStats(removedStats, ownership)) return false;
    consumeCleanupBudget(budget);
    if (!privateRuntimePathMissing(stagedEntryPath, budget)) return false;
    removed = true;
    if (!removeDarwinRemovalStageDirectory(stageDirectory, stageDescriptor, parentStats, budget))
      return false;
    stageDirectory = null;
    return true;
  } catch {
    return false;
  } finally {
    if (!removed && moved && stageDirectory !== null && stagedEntryDescriptor !== null)
      restoreDarwinRemovalEntry(
        childPath,
        stageDirectory,
        stagedEntryDescriptor,
        parentDescriptor,
        budget,
      );
    if (!removed && stageDirectory !== null && stageDescriptor !== null && parentStats !== null)
      removeDarwinRemovalStageDirectoryBestEffort(
        stageDirectory,
        stageDescriptor,
        parentStats,
        budget,
      );
    if (stagedEntryDescriptor !== null) closePrivateRuntimeDescriptor(stagedEntryDescriptor);
    if (stageDescriptor !== null) closePrivateRuntimeDescriptor(stageDescriptor);
    releasePrivateRuntimeCleanupStage(cleanupJournal, stageIdentity, stageDirectory === null);
  }
}

function matchesDarwinRemovalSource(
  parentDescriptor: number,
  parentPath: string,
  childPath: string,
  descriptor: number,
  ownership: DarwinRemovalOwnership,
): boolean {
  try {
    const parentStats = fstatSync(parentDescriptor, { bigint: false });
    const pathParentStats = lstatSync(parentPath);
    const sourceStats = fstatSync(descriptor, { bigint: false });
    const pathStats = lstatSync(childPath);
    return (
      (isPrivateRuntimeRootStats(parentStats) || isPrivateRuntimeDirectoryStats(parentStats)) &&
      samePrivateRuntimeIdentity(parentStats, pathParentStats.dev, pathParentStats.ino) &&
      matchesPrivateRuntimeDirectoryStats(sourceStats, ownership) &&
      matchesPrivateRuntimeDirectoryStats(pathStats, ownership)
    );
  } catch {
    return false;
  }
}

function removeDarwinRemovalStageDirectory(
  stageDirectory: string,
  stageDescriptor: number,
  parentStats: Stats,
  budget: CleanupBudget,
): boolean {
  try {
    consumeCleanupBudget(budget);
    const currentParentStats = lstatSync(dirname(stageDirectory));
    if (!samePrivateRuntimeIdentity(currentParentStats, parentStats.dev, parentStats.ino))
      return false;
    consumeCleanupBudget(budget);
    const currentStageStats = fstatSync(stageDescriptor, { bigint: false });
    if (!isPrivateRuntimeDirectoryStats(currentStageStats)) return false;
    consumeCleanupBudget(budget);
    const pathStats = lstatSync(stageDirectory);
    if (!samePrivateRuntimeIdentity(pathStats, currentStageStats.dev, currentStageStats.ino))
      return false;
    rmdirSync(stageDirectory);
    return privateRuntimePathMissing(stageDirectory, budget);
  } catch {
    return false;
  }
}

function removeDarwinRemovalStageDirectoryBestEffort(
  stageDirectory: string,
  stageDescriptor: number,
  parentStats: Stats,
  budget: CleanupBudget,
): void {
  void removeDarwinRemovalStageDirectory(stageDirectory, stageDescriptor, parentStats, budget);
}

function restoreDarwinRemovalEntry(
  childPath: string,
  stageDirectory: string,
  descriptor: number,
  parentDescriptor: number,
  budget: CleanupBudget,
): void {
  try {
    const stagedEntryPath = join(stageDirectory, "entry");
    consumeCleanupBudget(budget);
    const stagedStats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeDirectoryStats(stagedStats)) return;
    consumeCleanupBudget(budget);
    if (!privateRuntimePathMissing(childPath, budget)) return;
    consumeCleanupBudget(budget);
    const pathStats = lstatSync(stagedEntryPath);
    if (!samePrivateRuntimeIdentity(pathStats, stagedStats.dev, stagedStats.ino)) return;
    const stageStats = fstatSync(parentDescriptor, { bigint: false });
    if (!isPrivateRuntimeDirectoryStats(stageStats)) return;
    const retired = retirePrivateRuntimeEntry(
      stagedEntryPath,
      stagedStats.dev,
      stagedStats.ino,
      childPath,
      parentDescriptor,
      stageStats.dev,
      stageStats.ino,
      budget,
      { path: dirname(childPath), device: stageStats.dev, inode: stageStats.ino },
    );
    if (retired.outcome !== "retired") return;
  } catch {
    // Keep an uncertain stage rather than replacing a raced pathname.
  }
}
