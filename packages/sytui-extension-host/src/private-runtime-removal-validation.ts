import { constants, fstatSync, lstatSync, openSync } from "node:fs";
import { join } from "node:path";
import {
  PRIVATE_RUNTIME_NOFOLLOW,
  PRIVATE_RUNTIME_OWNER_FILE,
  closePrivateRuntimeDescriptor,
  consumeCleanupBudget,
  isErrno,
  isPrivateRuntimeLockStats,
  matchesPrivateRuntimeDirectoryStats,
  matchesPrivateRuntimeLock,
  type CleanupBudget,
  type PrivateRuntimeOwnership,
} from "./private-runtime-shared.ts";
import {
  PRIVATE_RUNTIME_REMOVE_STAGE_HEADER,
  PRIVATE_RUNTIME_REMOVE_STAGE_RECORD,
  type RemovalStage,
  type RemovalStageRecord,
} from "./private-runtime-removal-types.ts";

const PRIVATE_RUNTIME_REMOVE_STAGE_NAME_PATTERN = /^[A-Za-z0-9._-]+$/u;
export const PRIVATE_RUNTIME_REMOVE_STAGE_RECORD_TEMP_PATTERN =
  /^\.sytui-remove-record-[0-9]+-[0-9]+$/u;

export function isPrivateRuntimeRemovalName(value: string): boolean {
  return (
    value !== "." &&
    value !== ".." &&
    value.length > 0 &&
    value.length <= 255 &&
    PRIVATE_RUNTIME_REMOVE_STAGE_NAME_PATTERN.test(value)
  );
}

export function descriptorRelativePath(descriptor: number, name: string): string | null {
  if (process.platform !== "linux" || (name !== "." && !isPrivateRuntimeRemovalName(name)))
    return null;
  return `/proc/self/fd/${String(descriptor)}/${name}`;
}

export function descriptorDirectoryPath(descriptor: number): string | null {
  if (process.platform !== "linux") return null;
  return `/proc/self/fd/${String(descriptor)}`;
}

export function stageEntryPath(stage: RemovalStage): string | null {
  return stage.descriptor === null ? null : descriptorRelativePath(stage.descriptor, "entry");
}

export function stageRecordPath(stage: RemovalStage): string | null {
  return stage.descriptor === null
    ? null
    : descriptorRelativePath(stage.descriptor, PRIVATE_RUNTIME_REMOVE_STAGE_RECORD);
}

export function removalStagePath(stage: RemovalStage): string | null {
  const name = stage.directory.slice(stage.directory.lastIndexOf("/") + 1);
  return isPrivateRuntimeRemovalName(name)
    ? descriptorRelativePath(stage.parentDescriptor, name)
    : null;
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

export function matchesPrivateRuntimeRemovalLock(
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

export function parseRemovalStageRecord(value: string): RemovalStageRecord | null {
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
