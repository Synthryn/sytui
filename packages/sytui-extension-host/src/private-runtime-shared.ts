import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  writeSync,
  type Stats,
} from "node:fs";
import { dirname, join } from "node:path";
import { decodeUtf8 } from "./trusted-bytes.ts";

const TEST_PRIVATE_RUNTIME_ROOT = process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT;

export const PRIVATE_RUNTIME_ROOT =
  process.env.NODE_ENV === "test" && TEST_PRIVATE_RUNTIME_ROOT !== undefined
    ? TEST_PRIVATE_RUNTIME_ROOT
    : ("/tmp" as const);
export const PRIVATE_RUNTIME_PREFIX = "sytui-node-worker-" as const;
export const PRIVATE_RUNTIME_QUARANTINE_PREFIX = "sytui-node-worker-quarantine-" as const;
export const PRIVATE_RUNTIME_QUARANTINE_PATTERN =
  /^sytui-node-worker-quarantine-(\d+)-[A-Za-z0-9]+$/u;
export const PRIVATE_RUNTIME_OWNER_FILE = ".sytui-owner" as const;
export const PRIVATE_RUNTIME_OWNER_BACKUP = ".sytui-owner-backup" as const;
export const PRIVATE_RUNTIME_TRASH_DIRECTORY = ".sytui-trash" as const;
export const PRIVATE_RUNTIME_OWNER_HEADER = "sytui-node-worker-owner-v1" as const;
export const PRIVATE_RUNTIME_OWNER_BYTES = 256;
export const PRIVATE_RUNTIME_OWNER_READ_BYTES = PRIVATE_RUNTIME_OWNER_BYTES + 1;
export const PRIVATE_RUNTIME_DIRECTORY_MODE = 0o700;
export const PRIVATE_RUNTIME_LOCK_MODE = 0o600;
export const PRIVATE_RUNTIME_NOFOLLOW = constants.O_NOFOLLOW;
export const PRIVATE_RUNTIME_CLEANUP_MAX_WORK = 4_096;
export const PRIVATE_RUNTIME_CLEANUP_MAX_MS = 250;
export const PRIVATE_RUNTIME_SCAVENGE_MAX_ENTRIES = 4_096;
export const PRIVATE_RUNTIME_SCAVENGE_MAX_WORK = 8_192;
export const PRIVATE_RUNTIME_SCAVENGE_MAX_MS = 250;
export const PRIVATE_RUNTIME_SIGNAL_MAX_WORK = 256;
export const PRIVATE_RUNTIME_SIGNAL_MAX_MS = 25;

const PRIVATE_RUNTIME_OWNER_RECORD_PATTERN = new RegExp(
  `^${PRIVATE_RUNTIME_OWNER_HEADER}\\npid=(\\d+)\\nstart=[A-Za-z0-9_-]+\\n$`,
  "u",
);

export interface PrivateRuntimeOwnership {
  readonly directoryDevice: number;
  readonly directoryInode: number;
  readonly lockDevice: number;
  readonly lockInode: number;
}

export interface PrivateRuntimeLease extends PrivateRuntimeOwnership {
  readonly directory: string;
  readonly lockDescriptor: number;
}

export interface PrivateRuntimeDirectoryOwnership {
  readonly directoryDevice: number;
  readonly directoryInode: number;
}

export interface PrivateRuntimeTrashEntry {
  readonly device: number;
  readonly inode: number;
  readonly isDirectory: boolean;
  readonly mode: number;
}

export interface PrivateRuntimeQuarantine {
  readonly parent: string;
  parentOwnership: PrivateRuntimeOwnership;
  readonly parentDirectoryDescriptor: number;
  parentLockDescriptor: number;
  readonly parentOwnerBytes: Uint8Array;
  readonly payload: string;
  readonly trash: string;
  readonly trashOwnership: PrivateRuntimeDirectoryOwnership;
  readonly ownerBackup: string;
  readonly trashEntries: Map<string, PrivateRuntimeTrashEntry>;
  readonly requireOwner: boolean;
  nextTrashEntry: number;
  payloadMoved: boolean;
  payloadRemoved: boolean;
}

export interface CleanupBudget {
  readonly deadline: bigint;
  readonly maxWork: number;
  work: number;
}

export const CLEANUP_LIMIT = new Error("private Node worker cleanup budget exhausted");

export function createCleanupBudget(maxWork: number, maxMilliseconds: number): CleanupBudget {
  return {
    deadline: process.hrtime.bigint() + BigInt(maxMilliseconds) * 1_000_000n,
    maxWork,
    work: 0,
  };
}

export function hasCleanupBudget(budget: CleanupBudget): boolean {
  return budget.work < budget.maxWork && process.hrtime.bigint() < budget.deadline;
}

export function consumeCleanupBudget(budget: CleanupBudget): void {
  if (!hasCleanupBudget(budget)) throw CLEANUP_LIMIT;
  budget.work += 1;
}

export function writePrivateRuntimeBytes(descriptor: number, bytes: Uint8Array): void {
  let offset = 0;
  while (offset < bytes.byteLength) {
    const written = writeRuntimeBytes(descriptor, bytes, offset);
    if (!Number.isSafeInteger(written) || written <= 0) {
      throw new Error("private Node worker ownership record write made no progress");
    }
    offset += written;
  }
  fsyncRuntimeDescriptor(descriptor);
}

function writeRuntimeBytes(descriptor: number, bytes: Uint8Array, offset: number): number {
  return writeSync(descriptor, bytes, offset, bytes.byteLength - offset);
}

function fsyncRuntimeDescriptor(descriptor: number): void {
  fsyncSync(descriptor);
}

export function closePrivateRuntimeDescriptor(descriptor: number): void {
  try {
    closeSync(descriptor);
  } catch {
    // The private descriptor cannot be reused after close failure.
  }
}

export function closePrivateRuntimeQuarantine(quarantine: PrivateRuntimeQuarantine): void {
  closePrivateRuntimeDescriptor(quarantine.parentLockDescriptor);
  closePrivateRuntimeDescriptor(quarantine.parentDirectoryDescriptor);
}

export function capturePrivateRuntimeDirectoryOwnership(
  path: string,
): PrivateRuntimeDirectoryOwnership | null {
  try {
    const stats = lstatSync(path);
    return isPrivateRuntimeDirectoryStats(stats)
      ? { directoryDevice: stats.dev, directoryInode: stats.ino }
      : null;
  } catch {
    return null;
  }
}

export function isPrivateRuntimeDirectoryStats(stats: Stats): boolean {
  const uid = currentUserId();
  return (
    stats.isDirectory() &&
    uid !== null &&
    stats.uid === uid &&
    (stats.mode & 0o077) === 0 &&
    Number.isSafeInteger(stats.dev) &&
    Number.isSafeInteger(stats.ino)
  );
}

export function isPrivateRuntimeLockStats(stats: Stats): boolean {
  const uid = currentUserId();
  return (
    stats.isFile() &&
    uid !== null &&
    stats.uid === uid &&
    (stats.mode & 0o077) === 0 &&
    Number.isSafeInteger(stats.dev) &&
    Number.isSafeInteger(stats.ino)
  );
}

export function matchesPrivateRuntimeDirectoryStats(
  stats: Stats,
  ownership: PrivateRuntimeDirectoryOwnership | PrivateRuntimeOwnership,
): boolean {
  return (
    isPrivateRuntimeDirectoryStats(stats) &&
    stats.dev === ownership.directoryDevice &&
    stats.ino === ownership.directoryInode
  );
}

export function matchesPrivateRuntimeDirectoryOwnership(
  path: string,
  ownership: PrivateRuntimeDirectoryOwnership,
): boolean {
  try {
    return matchesPrivateRuntimeDirectoryStats(lstatSync(path), ownership);
  } catch {
    return false;
  }
}

export function samePrivateRuntimeDirectoryOwnership(
  first: PrivateRuntimeDirectoryOwnership,
  second: PrivateRuntimeDirectoryOwnership,
): boolean {
  return (
    first.directoryDevice === second.directoryDevice &&
    first.directoryInode === second.directoryInode
  );
}

export function samePrivateRuntimeIdentity(stats: Stats, device: number, inode: number): boolean {
  return stats.dev === device && stats.ino === inode;
}

export function isPrivateRuntimeOwnership(
  ownership: PrivateRuntimeDirectoryOwnership | PrivateRuntimeOwnership,
): ownership is PrivateRuntimeOwnership {
  return "lockDevice" in ownership && "lockInode" in ownership;
}

export function currentUserId(): number | null {
  return typeof process.getuid === "function" ? process.getuid() : null;
}

export function isErrno(cause: unknown, code: string): boolean {
  return cause instanceof Error && "code" in cause && cause.code === code;
}

export function privateRuntimeOwnerPid(bytes: Uint8Array): number | null {
  try {
    const match = PRIVATE_RUNTIME_OWNER_RECORD_PATTERN.exec(decodeUtf8(bytes));
    if (match?.[1] === undefined) return null;
    const pid = Number(match[1]);
    return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

export function matchesPrivateRuntimeLock(
  directory: string,
  ownership: PrivateRuntimeOwnership,
  ownerDescriptor: number | null,
  budget: CleanupBudget,
): boolean {
  try {
    consumeCleanupBudget(budget);
    const lockStats = lstatSync(join(directory, PRIVATE_RUNTIME_OWNER_FILE));
    if (
      !isPrivateRuntimeLockStats(lockStats) ||
      lockStats.dev !== ownership.lockDevice ||
      lockStats.ino !== ownership.lockInode
    )
      return false;
    if (ownerDescriptor === null) return true;
    consumeCleanupBudget(budget);
    const descriptorStats = fstatSync(ownerDescriptor, { bigint: false });
    return (
      isPrivateRuntimeLockStats(descriptorStats) &&
      descriptorStats.dev === ownership.lockDevice &&
      descriptorStats.ino === ownership.lockInode
    );
  } catch {
    return false;
  }
}

export function matchesPrivateRuntimeQuarantineParent(
  quarantine: PrivateRuntimeQuarantine,
): boolean {
  try {
    const parentStats = fstatSync(quarantine.parentDirectoryDescriptor, { bigint: false });
    const lockStats = fstatSync(quarantine.parentLockDescriptor, { bigint: false });
    const lockPathStats = lstatSync(join(dirname(quarantine.payload), PRIVATE_RUNTIME_OWNER_FILE));
    return (
      isPrivateRuntimeDirectoryStats(parentStats) &&
      parentStats.dev === quarantine.parentOwnership.directoryDevice &&
      parentStats.ino === quarantine.parentOwnership.directoryInode &&
      isPrivateRuntimeLockStats(lockStats) &&
      lockStats.dev === quarantine.parentOwnership.lockDevice &&
      lockStats.ino === quarantine.parentOwnership.lockInode &&
      isPrivateRuntimeLockStats(lockPathStats) &&
      lockPathStats.dev === quarantine.parentOwnership.lockDevice &&
      lockPathStats.ino === quarantine.parentOwnership.lockInode
    );
  } catch {
    return false;
  }
}

export function matchesPrivateRuntimeQuarantineOwner(
  quarantine: PrivateRuntimeQuarantine,
): boolean {
  try {
    const ownerStats = lstatSync(join(dirname(quarantine.payload), PRIVATE_RUNTIME_OWNER_FILE));
    return (
      matchesPrivateRuntimeQuarantineParent(quarantine) &&
      isPrivateRuntimeLockStats(ownerStats) &&
      ownerStats.dev === quarantine.parentOwnership.lockDevice &&
      ownerStats.ino === quarantine.parentOwnership.lockInode
    );
  } catch {
    return false;
  }
}

export function privateRuntimePathExists(path: string, budget: CleanupBudget): boolean {
  try {
    consumeCleanupBudget(budget);
    lstatSync(path);
    return true;
  } catch (cause: unknown) {
    if (isErrno(cause, "ENOENT")) return false;
    throw cause;
  }
}

export function requirePrivateRuntimeDirectory(
  path: string,
  ownership: PrivateRuntimeDirectoryOwnership | PrivateRuntimeOwnership,
  ownerDescriptor: number | null,
  budget: CleanupBudget,
): Stats {
  consumeCleanupBudget(budget);
  const stats = lstatSync(path);
  if (!matchesPrivateRuntimeDirectoryStats(stats, ownership) || !stats.isDirectory())
    throw new Error("private runtime payload identity changed");
  if (
    isPrivateRuntimeOwnership(ownership) &&
    !matchesPrivateRuntimeLock(path, ownership, ownerDescriptor, budget)
  )
    throw new Error("private runtime payload ownership changed");
  return stats;
}
