import {
  constants,
  fstatSync,
  lstatSync,
  openSync,
  opendirSync,
  readSync,
  rmdirSync,
  type Stats,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  PRIVATE_RUNTIME_NOFOLLOW,
  closePrivateRuntimeDescriptor,
  consumeCleanupBudget,
  hasCleanupBudget,
  isPrivateRuntimeDirectoryStats,
  isPrivateRuntimeLockStats,
  isPrivateRuntimeRootStats,
  matchesPrivateRuntimeDirectoryStats,
  samePrivateRuntimeDirectoryOwnership,
  samePrivateRuntimeIdentity,
  type CleanupBudget,
} from "./private-runtime-shared.ts";
import {
  isPrivateRuntimeDirectoryEmpty,
  privateRuntimePathMissing,
} from "./private-runtime-tree.ts";
import {
  PRIVATE_RUNTIME_REMOVE_STAGE_HEADER,
  PRIVATE_RUNTIME_REMOVE_STAGE_PREFIX,
  PRIVATE_RUNTIME_REMOVE_STAGE_RECORD,
  PRIVATE_RUNTIME_REMOVE_STAGE_RECORD_TEMP_PREFIX,
  PRIVATE_RUNTIME_REMOVE_STAGE_RECORD_BYTES,
  activeRemovalStages,
  isPrivateRuntimeRemovalName,
  matchesRemovalStageEntry,
  removeRemovalStageContainer,
  removeRemovalStageTemporaryRecords,
  syncPrivateRuntimeDirectory,
  unlinkRemovalStageRecord,
  writeRemovalStageRecord,
  removePrivateRuntimeDirectoryEntryAttested,
  type RemovalStage,
  type RemovalStageRecord,
} from "./private-runtime-removal.ts";
import { privateRuntimeProcessStatus } from "./private-runtime-process.ts";
import { decodeUtf8 } from "./trusted-bytes.ts";

const PRIVATE_RUNTIME_REMOVE_STAGE_RECORD_TEMP_PATTERN = new RegExp(
  `^${PRIVATE_RUNTIME_REMOVE_STAGE_RECORD_TEMP_PREFIX}[0-9]+-[0-9]+$`,
  "u",
);

export function reclaimPrivateRuntimeRemovalStage(
  parentDescriptor: number,
  stageDirectory: string,
  budget: CleanupBudget,
  expectedIdentity: { readonly device: number; readonly inode: number } | null = null,
): void {
  if (activeRemovalStages.has(stageDirectory)) return;
  if (process.platform !== "linux") {
    reclaimDarwinEmptyRemovalStage(parentDescriptor, stageDirectory, budget, expectedIdentity);
    return;
  }
  let descriptor: number | null = null;
  try {
    const parentStats = fstatSync(parentDescriptor, { bigint: false });
    if (!isPrivateRuntimeRootStats(parentStats) && !isPrivateRuntimeDirectoryStats(parentStats))
      return;
    const protectedStage = protectedRemovalStagePath(parentDescriptor, parentStats, stageDirectory);
    if (protectedStage === null) return;
    consumeCleanupBudget(budget);
    descriptor = openSync(
      protectedStage,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const stageStats = fstatSync(descriptor, { bigint: false });
    if (
      expectedIdentity !== null &&
      (stageStats.dev !== expectedIdentity.device || stageStats.ino !== expectedIdentity.inode)
    )
      return;
    recoverPrivateRuntimeRemovalStage(
      parentDescriptor,
      parentStats,
      protectedStage,
      budget,
      descriptor,
    );
    descriptor = null;
  } catch {
    // Removal stages are private recovery state; an incomplete attestation is left in place.
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
  }
}

export function reclaimPrivateRuntimeRemovalStages(
  parentDescriptor: number,
  parentPath: string,
  budget: CleanupBudget,
): void {
  let directory: ReturnType<typeof opendirSync> | null = null;
  try {
    const parentStats = fstatSync(parentDescriptor, { bigint: false });
    if (!isPrivateRuntimeRootStats(parentStats) && !isPrivateRuntimeDirectoryStats(parentStats))
      return;
    const protectedParent = protectedRemovalParentPath(parentDescriptor, parentStats, parentPath);
    if (protectedParent === null) return;
    consumeCleanupBudget(budget);
    directory = opendirSync(protectedParent, { bufferSize: 16 });
    while (hasCleanupBudget(budget)) {
      consumeCleanupBudget(budget);
      const entry = directory.readSync();
      if (entry === null) break;
      if (!entry.isDirectory() || !entry.name.startsWith(PRIVATE_RUNTIME_REMOVE_STAGE_PREFIX))
        continue;
      const stagePath = protectedRemovalStagePath(
        parentDescriptor,
        parentStats,
        join(protectedParent, entry.name),
      );
      if (stagePath === null || activeRemovalStages.has(stagePath)) continue;
      if (process.platform !== "linux") {
        reclaimDarwinEmptyRemovalStage(parentDescriptor, stagePath, budget, null);
        continue;
      }
      let stageDescriptor: number | null = null;
      try {
        consumeCleanupBudget(budget);
        stageDescriptor = openSync(
          stagePath,
          constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
        );
        recoverPrivateRuntimeRemovalStage(
          parentDescriptor,
          parentStats,
          stagePath,
          budget,
          stageDescriptor,
        );
        stageDescriptor = null;
      } catch {
        // Preserve a stage whose descriptor cannot be attested.
      } finally {
        if (stageDescriptor !== null) closePrivateRuntimeDescriptor(stageDescriptor);
      }
    }
  } catch {
    // Removal stages are private recovery state; an incomplete attestation is left in place.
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

function reclaimDarwinEmptyRemovalStage(
  parentDescriptor: number,
  stageDirectory: string,
  budget: CleanupBudget,
  expectedIdentity: { readonly device: number; readonly inode: number } | null,
): void {
  try {
    const parentStats = fstatSync(parentDescriptor, { bigint: false });
    if (!isPrivateRuntimeRootStats(parentStats) && !isPrivateRuntimeDirectoryStats(parentStats))
      return;
    const protectedStage = protectedRemovalStagePath(parentDescriptor, parentStats, stageDirectory);
    if (protectedStage === null) return;
    const stageStats = lstatSync(protectedStage);
    if (
      !isPrivateRuntimeDirectoryStats(stageStats) ||
      (expectedIdentity !== null &&
        (stageStats.dev !== expectedIdentity.device || stageStats.ino !== expectedIdentity.inode))
    )
      return;
    if (!isPrivateRuntimeDirectoryEmpty(protectedStage, budget)) return;
    removePrivateRuntimeDirectoryEntryAttested(
      parentDescriptor,
      basename(protectedStage),
      { directoryDevice: stageStats.dev, directoryInode: stageStats.ino },
      budget,
      protectedStage,
    );
  } catch {
    // Preserve a stage whose identity or contents cannot be re-attested.
  }
}

function protectedRemovalParentPath(
  parentDescriptor: number,
  parentStats: Stats,
  parentPath: string,
): string | null {
  if (process.platform === "linux") return `/proc/self/fd/${String(parentDescriptor)}`;
  try {
    const pathStats = lstatSync(parentPath);
    return samePrivateRuntimeIdentity(parentStats, pathStats.dev, pathStats.ino)
      ? parentPath
      : null;
  } catch {
    return null;
  }
}

function protectedRemovalStagePath(
  parentDescriptor: number,
  parentStats: Stats,
  stagePath: string,
): string | null {
  const name = basename(stagePath);
  if (!isPrivateRuntimeRemovalName(name)) return null;
  if (process.platform === "linux") return `/proc/self/fd/${String(parentDescriptor)}/${name}`;
  const parentPath = dirname(stagePath);
  try {
    const pathStats = lstatSync(parentPath);
    return samePrivateRuntimeIdentity(parentStats, pathStats.dev, pathStats.ino) ? stagePath : null;
  } catch {
    return null;
  }
}

function recoverPrivateRuntimeRemovalStage(
  parentDescriptor: number,
  parentStats: Stats,
  stageDirectory: string,
  budget: CleanupBudget,
  retainedDescriptor: number,
): void {
  let descriptor: number | null = retainedDescriptor;
  let entryDescriptor: number | null = null;
  try {
    if (process.platform !== "linux") return;
    if (descriptor === null) return;
    const stageStats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeDirectoryStats(stageStats)) return;
    const entryPath = descriptorRelativePath(descriptor, "entry");
    const recordPath = descriptorRelativePath(descriptor, PRIVATE_RUNTIME_REMOVE_STAGE_RECORD);
    if (entryPath === null || recordPath === null) return;
    const stage: RemovalStage = {
      parentDescriptor,
      parentPath: dirname(stageDirectory),
      directory: stageDirectory,
      descriptor,
      entryDescriptor: null,
      path: entryPath,
      recordPath,
      identity: {
        directoryDevice: stageStats.dev,
        directoryInode: stageStats.ino,
      },
      ownerStartToken: "",
      cleanupJournal: null,
    };
    const record = readRemovalStageRecord(stage, budget);
    if (record === null) {
      const entries = readRemovalStageEntries(stage, budget);
      if (entries === null || entries.length !== 0) return;
      if (!removeRemovalStageContainer(stage, budget)) return;
      closePrivateRuntimeDescriptor(descriptor);
      descriptor = null;
      syncPrivateRuntimeDirectory(parentDescriptor, budget);
      return;
    }
    if (
      !samePrivateRuntimeDirectoryOwnership(record.parent, {
        directoryDevice: parentStats.dev,
        directoryInode: parentStats.ino,
      })
    )
      return;
    const ownerStatus = privateRuntimeProcessStatus(
      { pid: record.ownerPid, startToken: record.ownerStartToken },
      budget,
    );
    if (ownerStatus !== "dead" && ownerStatus !== "reused") return;
    const entries = readRemovalStageEntries(stage, budget);
    if (
      entries === null ||
      entries.some(
        (name) =>
          name !== PRIVATE_RUNTIME_REMOVE_STAGE_RECORD &&
          name !== "entry" &&
          !PRIVATE_RUNTIME_REMOVE_STAGE_RECORD_TEMP_PATTERN.test(name),
      )
    )
      return;
    if (record.state === "removed" && entries.includes("entry")) return;
    if (entries.includes("entry")) {
      entryDescriptor = openSync(
        entryPath,
        constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
      );
      stage.entryDescriptor = entryDescriptor;
      const entryStats = fstatSync(entryDescriptor, { bigint: false });
      if (
        !matchesPrivateRuntimeDirectoryStats(entryStats, record.source) ||
        !matchesRemovalStageEntry(entryPath, record, budget, entryDescriptor)
      )
        return;
      if (!isPrivateRuntimeDirectoryEmpty(entryPath, budget)) return;
      if (!removeStagedRemovalEntry(stage, record, budget)) return;
      if (descriptor !== null) syncPrivateRuntimeDirectory(descriptor, budget);
      closePrivateRuntimeDescriptor(entryDescriptor);
      entryDescriptor = null;
      stage.entryDescriptor = null;
    }
    consumeCleanupBudget(budget);
    if (!removeRemovalStageTemporaryRecords(stage, budget)) return;
    unlinkRemovalStageRecord(stage, budget);
    if (!removeRemovalStageContainer(stage, budget)) {
      try {
        writeRemovalStageRecord(stage, record, budget);
      } catch {
        // Preserve an empty stage only if its recovery record cannot be restored.
      }
      return;
    }
    closePrivateRuntimeDescriptor(descriptor);
    descriptor = null;
    syncPrivateRuntimeDirectory(parentDescriptor, budget);
  } catch {
    // Preserve a moved or foreign stage until its identity can be re-attested.
  } finally {
    if (entryDescriptor !== null) closePrivateRuntimeDescriptor(entryDescriptor);
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
  }
}

function descriptorRelativePath(descriptor: number, name: string): string | null {
  if (process.platform !== "linux") return null;
  if (name !== "." && !isPrivateRuntimeRemovalName(name)) return null;
  return name === "."
    ? `/proc/self/fd/${String(descriptor)}`
    : `/proc/self/fd/${String(descriptor)}/${name}`;
}

function removeStagedRemovalEntry(
  stage: RemovalStage,
  record: RemovalStageRecord,
  budget: CleanupBudget,
): boolean {
  const descriptor = stage.entryDescriptor;
  try {
    if (descriptor === null || stage.descriptor === null) return false;
    const path = descriptorRelativePath(stage.descriptor, "entry");
    if (path === null) return false;
    const stats = fstatSync(descriptor, { bigint: false });
    if (
      !matchesPrivateRuntimeDirectoryStats(stats, record.source) ||
      !matchesRemovalStageEntry(path, record, budget, descriptor)
    )
      return false;
    consumeCleanupBudget(budget);
    rmdirSync(path);
    const removed = fstatSync(descriptor, { bigint: false });
    return (
      matchesPrivateRuntimeDirectoryStats(removed, record.source) &&
      removed.nlink === 0 &&
      privateRuntimePathMissing(path, budget)
    );
  } catch {
    return false;
  }
}

function readRemovalStageEntries(
  stage: RemovalStage,
  budget: CleanupBudget,
): readonly string[] | null {
  let directory: ReturnType<typeof opendirSync> | null = null;
  try {
    if (stage.descriptor === null) return null;
    const stagePath = descriptorRelativePath(stage.descriptor, ".");
    if (stagePath === null) return null;
    directory = opendirSync(stagePath, { bufferSize: 8 });
    const entries: string[] = [];
    while (true) {
      consumeCleanupBudget(budget);
      const entry = directory.readSync();
      if (entry === null) return entries;
      entries.push(entry.name);
    }
  } catch {
    return null;
  } finally {
    if (directory !== null) {
      try {
        directory.closeSync();
      } catch {
        // The descriptor may already have been closed while reading the stage.
      }
    }
  }
}

function readRemovalStageRecord(
  stage: RemovalStage,
  budget: CleanupBudget,
): RemovalStageRecord | null {
  let descriptor: number | null = null;
  try {
    if (stage.descriptor === null) return null;
    const recordPath = descriptorRelativePath(
      stage.descriptor,
      PRIVATE_RUNTIME_REMOVE_STAGE_RECORD,
    );
    if (recordPath === null) return null;
    consumeCleanupBudget(budget);
    descriptor = openSync(recordPath, constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW);
    const stats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(stats) || stats.nlink !== 1) return null;
    const bytes = new Uint8Array(PRIVATE_RUNTIME_REMOVE_STAGE_RECORD_BYTES);
    const length = readSync(descriptor, bytes, 0, bytes.byteLength, 0);
    if (length <= 0 || length >= bytes.byteLength) return null;
    return parseRemovalStageRecord(decodeUtf8(bytes.subarray(0, length)));
  } catch {
    return null;
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
  }
}

function parseRemovalStageRecord(value: string): RemovalStageRecord | null {
  const lines = value.split("\n");
  if (lines.length !== 12 || lines.at(-1) !== "") return null;
  if (lines[0] !== PRIVATE_RUNTIME_REMOVE_STAGE_HEADER) return null;
  const state = lines[1]?.startsWith("state=") ? lines[1].slice("state=".length) : "";
  if (state !== "prepared" && state !== "moved" && state !== "removed") return null;
  const ownerPid = parseRemovalInteger(lines[2], "owner-pid=");
  const ownerStartToken = lines[3]?.startsWith("owner-start=")
    ? lines[3].slice("owner-start=".length)
    : "";
  const parentDevice = parseRemovalInteger(lines[4], "parent-dev=");
  const parentInode = parseRemovalInteger(lines[5], "parent-ino=");
  const sourceName = lines[6]?.startsWith("source-name=")
    ? lines[6].slice("source-name=".length)
    : "";
  const sourceDevice = parseRemovalInteger(lines[7], "source-dev=");
  const sourceInode = parseRemovalInteger(lines[8], "source-ino=");
  const ownerRequiredValue = parseRemovalOwner(lines);
  const lockValue = parseRemovalLock(lines);
  if (
    ownerPid === null ||
    !/^[A-Za-z0-9_-]+$/u.test(ownerStartToken) ||
    parentDevice === null ||
    parentInode === null ||
    sourceDevice === null ||
    sourceInode === null ||
    !isPrivateRuntimeRemovalName(sourceName)
  )
    return null;
  if (typeof ownerRequiredValue !== "boolean") return null;
  const lock = parseRemovalLockIdentity(lockValue);
  if (lock === null && lockValue !== "none") return null;
  const ownerRequired = ownerRequiredValue;
  return {
    ownerPid,
    ownerStartToken,
    state,
    parent: { directoryDevice: parentDevice, directoryInode: parentInode },
    sourceName,
    source: { directoryDevice: sourceDevice, directoryInode: sourceInode },
    lock,
    ownerRequired,
  };
}

function parseRemovalOwner(lines: readonly string[]): boolean | null | undefined {
  if (lines.length !== 12) return undefined;
  const value = lines[9]?.startsWith("source-owner=")
    ? lines[9].slice("source-owner=".length)
    : null;
  if (value === "required") return true;
  if (value === "detached") return false;
  return null;
}

function parseRemovalLock(lines: readonly string[]): string {
  const line = lines.length === 12 ? lines[10] : undefined;
  return line?.startsWith("source-lock=") ? line.slice("source-lock=".length) : "";
}

function parseRemovalLockIdentity(
  value: string,
): { readonly device: number; readonly inode: number } | null {
  if (value === "none") return null;
  const separator = value.indexOf(",");
  if (separator <= 0) return null;
  const device = parseRemovalInteger(value.slice(0, separator), "");
  const inode = parseRemovalInteger(value.slice(separator + 1), "");
  return device === null || inode === null ? null : { device, inode };
}

function parseRemovalInteger(value: string | undefined, prefix: string): number | null {
  if (value === undefined || !value.startsWith(prefix)) return null;
  const parsed = Number(value.slice(prefix.length));
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}
