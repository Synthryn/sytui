import {
  constants,
  fstatSync,
  lstatSync,
  openSync,
  opendirSync,
  readSync,
  rmdirSync,
  unlinkSync,
  type Stats,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  PRIVATE_RUNTIME_NOFOLLOW,
  closePrivateRuntimeDescriptor,
  consumeCleanupBudget,
  hasCleanupBudget,
  isErrno,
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
  PRIVATE_RUNTIME_REMOVE_STAGE_RECORD_BYTES,
  activeRemovalStages,
  isPrivateRuntimeRemovalName,
  matchesPrivateRuntimeDirectoryPath,
  matchesRemovalStageEntry,
  removeRemovalStageContainer,
  syncPrivateRuntimeDirectory,
  writeRemovalStageRecord,
  type RemovalStage,
  type RemovalStageRecord,
} from "./private-runtime-removal.ts";
import { decodeUtf8 } from "./trusted-bytes.ts";

export function reclaimPrivateRuntimeRemovalStage(
  parentDescriptor: number,
  stageDirectory: string,
  budget: CleanupBudget,
): void {
  try {
    const parentStats = fstatSync(parentDescriptor, { bigint: false });
    if (!isPrivateRuntimeRootStats(parentStats) && !isPrivateRuntimeDirectoryStats(parentStats))
      return;
    const protectedStage = protectedRemovalStagePath(parentDescriptor, parentStats, stageDirectory);
    if (protectedStage === null) return;
    recoverPrivateRuntimeRemovalStage(parentDescriptor, parentStats, protectedStage, budget);
  } catch {
    // Removal stages are private recovery state; an incomplete attestation is left in place.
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
      if (stagePath !== null)
        recoverPrivateRuntimeRemovalStage(parentDescriptor, parentStats, stagePath, budget);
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
): void {
  if (activeRemovalStages.has(stageDirectory)) return;
  let descriptor: number | null = null;
  try {
    consumeCleanupBudget(budget);
    descriptor = openSync(
      stageDirectory,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const stageStats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeDirectoryStats(stageStats)) return;
    const stage: RemovalStage = {
      parentDescriptor,
      parentPath: dirname(stageDirectory),
      directory: stageDirectory,
      descriptor,
      path: join(stageDirectory, "entry"),
      recordPath: join(stageDirectory, PRIVATE_RUNTIME_REMOVE_STAGE_RECORD),
      identity: {
        directoryDevice: stageStats.dev,
        directoryInode: stageStats.ino,
      },
    };
    if (!matchesPrivateRuntimeDirectoryPath(stageDirectory, stage.identity, budget)) return;
    const record = readRemovalStageRecord(stageDirectory, budget);
    if (
      record === null ||
      !samePrivateRuntimeDirectoryOwnership(record.parent, {
        directoryDevice: parentStats.dev,
        directoryInode: parentStats.ino,
      })
    )
      return;
    if (record.ownerPid !== process.pid && !isRemovalOwnerDead(record.ownerPid)) return;
    const entries = readRemovalStageEntries(stageDirectory, budget);
    if (
      entries === null ||
      entries.some((name) => name !== PRIVATE_RUNTIME_REMOVE_STAGE_RECORD && name !== "entry")
    )
      return;
    if (record.state === "removed" && entries.includes("entry")) return;
    const entryPath = stage.path;
    if (entries.includes("entry")) {
      if (!matchesRemovalStageEntry(entryPath, record, budget)) return;
      if (!isPrivateRuntimeDirectoryEmpty(entryPath, budget)) return;
      if (!removeStagedRemovalEntry(entryPath, record, budget)) return;
      if (descriptor !== null) syncPrivateRuntimeDirectory(descriptor, budget);
    }
    consumeCleanupBudget(budget);
    unlinkSync(stage.recordPath);
    if (descriptor !== null) syncPrivateRuntimeDirectory(descriptor, budget);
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
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
  }
}

function isRemovalOwnerDead(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (cause: unknown) {
    return isErrno(cause, "ESRCH");
  }
}

function removeStagedRemovalEntry(
  path: string,
  record: RemovalStageRecord,
  budget: CleanupBudget,
): boolean {
  let descriptor: number | null = null;
  try {
    consumeCleanupBudget(budget);
    descriptor = openSync(
      path,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const stats = fstatSync(descriptor, { bigint: false });
    if (!matchesPrivateRuntimeDirectoryStats(stats, record.source)) return false;
    if (record.lock !== null && !matchesRemovalStageEntry(path, record, budget)) return false;
    consumeCleanupBudget(budget);
    rmdirSync(path);
    const removed = fstatSync(descriptor, { bigint: false });
    return (
      matchesPrivateRuntimeDirectoryStats(removed, record.source) &&
      privateRuntimePathMissing(path, budget)
    );
  } catch {
    return false;
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
  }
}

function readRemovalStageEntries(
  stageDirectory: string,
  budget: CleanupBudget,
): readonly string[] | null {
  let directory: ReturnType<typeof opendirSync> | null = null;
  try {
    directory = opendirSync(stageDirectory, { bufferSize: 8 });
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
  stageDirectory: string,
  budget: CleanupBudget,
): RemovalStageRecord | null {
  let descriptor: number | null = null;
  try {
    consumeCleanupBudget(budget);
    descriptor = openSync(
      join(stageDirectory, PRIVATE_RUNTIME_REMOVE_STAGE_RECORD),
      constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW,
    );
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
  if ((lines.length !== 10 && lines.length !== 11) || lines.at(-1) !== "") return null;
  if (lines[0] !== PRIVATE_RUNTIME_REMOVE_STAGE_HEADER) return null;
  const state = lines[1]?.startsWith("state=") ? lines[1].slice("state=".length) : "";
  if (state !== "prepared" && state !== "moved" && state !== "removed") return null;
  const ownerPid = parseRemovalInteger(lines[2], "owner-pid=");
  const parentDevice = parseRemovalInteger(lines[3], "parent-dev=");
  const parentInode = parseRemovalInteger(lines[4], "parent-ino=");
  const sourceName = lines[5]?.startsWith("source-name=")
    ? lines[5].slice("source-name=".length)
    : "";
  const sourceDevice = parseRemovalInteger(lines[6], "source-dev=");
  const sourceInode = parseRemovalInteger(lines[7], "source-ino=");
  const ownerRequiredValue = parseRemovalOwner(lines);
  const lockValue = parseRemovalLock(lines);
  if (
    ownerPid === null ||
    parentDevice === null ||
    parentInode === null ||
    sourceDevice === null ||
    sourceInode === null ||
    !isPrivateRuntimeRemovalName(sourceName)
  )
    return null;
  if (lines.length === 11 && typeof ownerRequiredValue !== "boolean") return null;
  const ownerRequired =
    typeof ownerRequiredValue === "boolean" ? ownerRequiredValue : lockValue !== "none";
  const lock = parseRemovalLockIdentity(lockValue);
  if (lock === null && lockValue !== "none") return null;
  return {
    ownerPid,
    state,
    parent: { directoryDevice: parentDevice, directoryInode: parentInode },
    sourceName,
    source: { directoryDevice: sourceDevice, directoryInode: sourceInode },
    lock,
    ownerRequired,
  };
}

function parseRemovalOwner(lines: readonly string[]): boolean | null | undefined {
  if (lines.length !== 11) return undefined;
  const value = lines[8]?.startsWith("source-owner=")
    ? lines[8].slice("source-owner=".length)
    : null;
  if (value === "required") return true;
  if (value === "detached") return false;
  return null;
}

function parseRemovalLock(lines: readonly string[]): string {
  const line = lines.length === 11 ? lines[9] : lines[8];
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
