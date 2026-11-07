import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readlinkSync,
  writeSync,
  type Stats,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, normalize } from "node:path";
import { decodeUtf8 } from "./trusted-bytes.ts";

const TEST_PRIVATE_RUNTIME_ROOT = process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT;
const RUNTIME_USER_ID = typeof process.getuid === "function" ? process.getuid() : null;
const CONFIGURED_PRIVATE_RUNTIME_ROOT =
  process.env.NODE_ENV === "test"
    ? (TEST_PRIVATE_RUNTIME_ROOT ?? "/tmp")
    : RUNTIME_USER_ID === null
      ? tmpdir()
      : join(tmpdir(), `sytui-private-runtime-${String(RUNTIME_USER_ID)}`);
const CANONICAL_PRIVATE_RUNTIME_ROOT =
  process.env.NODE_ENV === "test"
    ? null
    : canonicalPrivateRuntimeRootPath(CONFIGURED_PRIVATE_RUNTIME_ROOT);

export const PRIVATE_RUNTIME_ROOT =
  CANONICAL_PRIVATE_RUNTIME_ROOT ?? CONFIGURED_PRIVATE_RUNTIME_ROOT;
export const PRIVATE_RUNTIME_LEGACY_ROOT =
  process.env.NODE_ENV === "test"
    ? PRIVATE_RUNTIME_ROOT
    : (canonicalPrivateRuntimeRoot(tmpdir()) ?? tmpdir());
export const PRIVATE_RUNTIME_CURSOR_DIRECTORY = ".sytui" as const;
export const PRIVATE_RUNTIME_PREFIX = "sytui-node-worker-" as const;
export const PRIVATE_RUNTIME_QUARANTINE_PREFIX = "sytui-node-worker-quarantine-" as const;
export const PRIVATE_RUNTIME_QUARANTINE_PATTERN =
  /^sytui-node-worker-quarantine-(\d+)-([A-Za-z0-9_-]+)-([A-Za-z0-9]+)$/u;
export const PRIVATE_RUNTIME_LEGACY_QUARANTINE_PATTERN =
  /^sytui-node-worker-quarantine-(\d+)-([A-Za-z0-9]+)$/u;
export const PRIVATE_RUNTIME_OWNER_FILE = ".sytui-owner" as const;
export const PRIVATE_RUNTIME_OWNER_BACKUP = ".sytui-owner-backup" as const;
export const PRIVATE_RUNTIME_OWNER_BACKUP_STAGE_PREFIX = ".sytui-owner-backup-remove-" as const;
export const PRIVATE_RUNTIME_TRASH_DIRECTORY = ".sytui-trash" as const;
export const PRIVATE_RUNTIME_TRASH_RECEIPT = ".sytui-trash-receipt" as const;
export const PRIVATE_RUNTIME_TRASH_RECEIPT_HEADER = "sytui-node-worker-trash-v1" as const;
export const PRIVATE_RUNTIME_TRASH_RECEIPT_TEMP_PREFIX = ".sytui-trash-receipt-init-" as const;
export const PRIVATE_RUNTIME_TRASH_RECEIPT_STAGE_PREFIX = ".sytui-trash-receipt-retired-" as const;
export const PRIVATE_RUNTIME_TRASH_INITIALIZING_PREFIX = ".sytui-trash-initializing-" as const;
export const PRIVATE_RUNTIME_SOURCE_RECEIPT = ".sytui-source-receipt" as const;
export const PRIVATE_RUNTIME_SOURCE_RECEIPT_HEADER = "sytui-node-worker-source-v2" as const;
export const PRIVATE_RUNTIME_SOURCE_RECEIPT_LEGACY_HEADER = "sytui-node-worker-source-v1" as const;
export const PRIVATE_RUNTIME_SOURCE_RECEIPT_TEMP_PREFIX = ".sytui-source-receipt-init-" as const;
export const PRIVATE_RUNTIME_OWNERLESS_RECLAIM_PREFIX = ".sytui-ownerless-reclaim-" as const;
export const PRIVATE_RUNTIME_OWNERLESS_RECLAIM_PATTERN =
  /^\.sytui-ownerless-reclaim-(\d+)-(\d+)-([A-Za-z0-9]+)$/u;
export const PRIVATE_RUNTIME_OWNER_HEADER = "sytui-node-worker-owner-v1" as const;
export const PRIVATE_RUNTIME_OWNER_BYTES = 256;
export const PRIVATE_RUNTIME_OWNER_READ_BYTES = PRIVATE_RUNTIME_OWNER_BYTES + 1;
export const PRIVATE_RUNTIME_DIRECTORY_MODE = 0o700;
export const PRIVATE_RUNTIME_LOCK_MODE = 0o600;
export const PRIVATE_RUNTIME_NOFOLLOW = constants.O_NOFOLLOW;
export const PRIVATE_RUNTIME_CLEANUP_MAX_WORK = 4_096;
export const PRIVATE_RUNTIME_CLEANUP_MAX_MS = 250;
export const PRIVATE_RUNTIME_SCAVENGE_MAX_WORK = 8_192;
export const PRIVATE_RUNTIME_SCAVENGE_MAX_ENTRIES = PRIVATE_RUNTIME_SCAVENGE_MAX_WORK;
// Receipt publication is bounded by its work limit; the wall-clock cap only stops a stalled
// filesystem. It must tolerate a loaded host's fsync stalls, because an expired receipt budget
// fails quarantine creation (safe, but the private runtime is then unavailable until a retry).
export const PRIVATE_RUNTIME_RECEIPT_MAX_MS = 2_000;
export const PRIVATE_RUNTIME_SCAVENGE_MAX_MS = process.platform === "darwin" ? 2_000 : 250;

const PRIVATE_RUNTIME_OWNER_RECORD_PATTERN = new RegExp(
  `^${PRIVATE_RUNTIME_OWNER_HEADER}\\npid=(\\d+)\\nstart=([A-Za-z0-9_-]+)\\n$`,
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
  readonly rootDescriptor: number;
  readonly directoryDescriptor: number;
  readonly lockDescriptor: number;
}

export interface PrivateRuntimeDirectoryOwnership {
  readonly directoryDevice: number;
  readonly directoryInode: number;
}

export interface PrivateRuntimeSourceIdentity extends PrivateRuntimeDirectoryOwnership {
  readonly lockDevice: number | null;
  readonly lockInode: number | null;
}

export interface PrivateRuntimeTrashEntry {
  readonly device: number;
  readonly inode: number;
  readonly isDirectory: boolean;
  readonly mode: number;
}

export type PrivateRuntimeTrashState =
  | Readonly<{ readonly kind: "absent" }>
  | Readonly<{
      readonly kind: "present";
      readonly ownership: PrivateRuntimeDirectoryOwnership;
    }>;

export interface PrivateRuntimeQuarantine {
  readonly parent: string;
  parentOwnership: PrivateRuntimeOwnership;
  parentDirectoryDescriptor: number | null;
  parentLockDescriptor: number | null;
  readonly parentOwnerBytes: Uint8Array;
  readonly payload: string;
  payloadDescriptor: number | null;
  readonly trash: string;
  readonly trashState: PrivateRuntimeTrashState;
  readonly ownerBackup: string;
  readonly trashEntries: Map<string, PrivateRuntimeTrashEntry>;
  readonly requireOwner: boolean;
  sourceIdentity?: PrivateRuntimeSourceIdentity;
  nextTrashEntry: number;
  payloadMoved: boolean;
  payloadRemoved: boolean;
}

export interface CleanupBudget {
  readonly deadline: bigint;
  readonly maxWork: number;
  work: number;
}

export interface PrivateRuntimeRootIdentity {
  readonly device: number;
  readonly inode: number;
}

export const CLEANUP_LIMIT = new Error("private Node worker cleanup budget exhausted");

/** Monotonic deadline `maxMilliseconds` from now. */
export function privateRuntimeDeadline(maxMilliseconds: number): bigint {
  return process.hrtime.bigint() + BigInt(maxMilliseconds) * 1_000_000n;
}

export function createCleanupBudget(maxWork: number, maxMilliseconds: number): CleanupBudget {
  return {
    deadline: privateRuntimeDeadline(maxMilliseconds),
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
  const lockDescriptor = quarantine.parentLockDescriptor;
  const directoryDescriptor = quarantine.parentDirectoryDescriptor;
  const payloadDescriptor = quarantine.payloadDescriptor;
  quarantine.parentLockDescriptor = null;
  quarantine.parentDirectoryDescriptor = null;
  quarantine.payloadDescriptor = null;
  if (lockDescriptor !== null) closePrivateRuntimeDescriptor(lockDescriptor);
  if (directoryDescriptor !== null) closePrivateRuntimeDescriptor(directoryDescriptor);
  if (payloadDescriptor !== null) closePrivateRuntimeDescriptor(payloadDescriptor);
}

/** Open the canonical runtime root while retaining its attested identity. */
export function openPrivateRuntimeRoot(): {
  readonly descriptor: number;
  readonly identity: PrivateRuntimeRootIdentity;
} | null {
  if (process.env.NODE_ENV !== "test" && CANONICAL_PRIVATE_RUNTIME_ROOT === null) return null;
  let descriptor: number | null = null;
  try {
    descriptor = openSync(
      PRIVATE_RUNTIME_ROOT,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const stats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeUserRootStats(stats)) throw new Error("private runtime root is invalid");
    const pathStats = lstatSync(PRIVATE_RUNTIME_ROOT);
    if (
      !isPrivateRuntimeUserRootStats(pathStats) ||
      pathStats.dev !== stats.dev ||
      pathStats.ino !== stats.ino
    )
      throw new Error("private runtime root changed while it was opened");
    const retainedDescriptor = descriptor;
    descriptor = null;
    return {
      descriptor: retainedDescriptor,
      identity: { device: stats.dev, inode: stats.ino },
    };
  } catch {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
    return null;
  }
}

/** Confirm that the canonical runtime root still names the opened directory. */
export function matchesPrivateRuntimeRoot(
  descriptor: number,
  identity: PrivateRuntimeRootIdentity,
): boolean {
  if (process.env.NODE_ENV !== "test" && CANONICAL_PRIVATE_RUNTIME_ROOT === null) return false;
  try {
    const descriptorStats = fstatSync(descriptor, { bigint: false });
    const pathStats = lstatSync(PRIVATE_RUNTIME_ROOT);
    return (
      isPrivateRuntimeUserRootStats(descriptorStats) &&
      descriptorStats.dev === identity.device &&
      descriptorStats.ino === identity.inode &&
      isPrivateRuntimeUserRootStats(pathStats) &&
      pathStats.dev === identity.device &&
      pathStats.ino === identity.inode
    );
  } catch {
    return false;
  }
}

/** Atomically create and attest the current user's private runtime root. */
export function ensurePrivateRuntimeRoot(): boolean {
  if (currentUserId() === null) return false;
  if (process.env.NODE_ENV !== "test" && CANONICAL_PRIVATE_RUNTIME_ROOT === null) return false;
  let parentDescriptor: number | null = null;
  try {
    const parentPath = canonicalPrivateRuntimePath(dirname(PRIVATE_RUNTIME_ROOT));
    const parentStats = lstatSync(parentPath);
    if (!isPrivateRuntimeRootParentStats(parentStats)) return false;
    parentDescriptor = openSync(
      parentPath,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const openedParentStats = fstatSync(parentDescriptor, { bigint: false });
    if (
      !isPrivateRuntimeRootParentStats(openedParentStats) ||
      !samePrivateRuntimeIdentity(openedParentStats, parentStats.dev, parentStats.ino)
    )
      return false;
    let created = false;
    try {
      mkdirSync(PRIVATE_RUNTIME_ROOT, PRIVATE_RUNTIME_DIRECTORY_MODE);
      created = true;
    } catch (cause: unknown) {
      if (!isErrno(cause, "EEXIST")) return false;
    }
    const root = openPrivateRuntimeRoot();
    if (root === null) return false;
    try {
      const finalParentStats = lstatSync(parentPath);
      if (
        !isPrivateRuntimeRootParentStats(finalParentStats) ||
        !samePrivateRuntimeIdentity(finalParentStats, parentStats.dev, parentStats.ino)
      )
        return false;
      if (created) fsyncSync(parentDescriptor);
      return true;
    } finally {
      closePrivateRuntimeDescriptor(root.descriptor);
    }
  } catch {
    return false;
  } finally {
    if (parentDescriptor !== null) closePrivateRuntimeDescriptor(parentDescriptor);
  }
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

export function isPrivateRuntimeLockStats(stats: Stats, allowUnlinked = false): boolean {
  return (
    isPrivateRuntimeLockLinkStats(stats, 1) ||
    (allowUnlinked && isPrivateRuntimeLockLinkStats(stats, 0))
  );
}

export function isPrivateRuntimeLockLinkStats(stats: Stats, links: number): boolean {
  const uid = currentUserId();
  return (
    stats.isFile() &&
    uid !== null &&
    stats.uid === uid &&
    (stats.mode & 0o077) === 0 &&
    stats.nlink === links &&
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

/**
 * Return the user-owned coordination directory used by the startup cursor.
 * The caller still has to create and attest the final directory before use.
 */
export function privateRuntimeCursorDirectory(): string | null {
  const uid = currentUserId();
  if (uid === null) return null;
  try {
    const home = homedir();
    if (!isAbsolute(home)) return null;
    const canonicalHome = normalize(home);
    const homeStats = lstatSync(canonicalHome);
    if (!isPrivateRuntimeCursorParentStats(homeStats)) return null;
    return join(canonicalHome, PRIVATE_RUNTIME_CURSOR_DIRECTORY);
  } catch {
    return null;
  }
}

/** Use macOS's canonical spelling for the approved /tmp alias. */
export function canonicalPrivateRuntimePath(path: string): string {
  if (process.platform !== "darwin") return path;
  const normalized = normalize(path);
  if (normalized !== "/tmp" && !normalized.startsWith("/tmp/")) return path;
  try {
    const linkTarget = readlinkSync("/tmp");
    const target = normalize(
      isAbsolute(linkTarget) ? linkTarget : join(dirname("/tmp"), linkTarget),
    );
    if (target !== "/private/tmp" || !isPrivateRuntimeSystemTempStats(lstatSync(target)))
      return path;
    return normalized === "/tmp" ? target : join(target, normalized.slice("/tmp/".length));
  } catch {
    return path;
  }
}

/** Validate the configured runtime root without following a final symlink. */
export function isPrivateRuntimeRootAttested(): boolean {
  if (process.env.NODE_ENV !== "test" && CANONICAL_PRIVATE_RUNTIME_ROOT === null) return false;
  try {
    const stats = lstatSync(PRIVATE_RUNTIME_ROOT);
    return isPrivateRuntimeUserRootStats(stats);
  } catch {
    return false;
  }
}

export function currentUserId(): number | null {
  return typeof process.getuid === "function" ? process.getuid() : null;
}

function canonicalPrivateRuntimeRoot(candidate: string): string | null {
  const normalized = canonicalPrivateRuntimeRootPath(candidate);
  if (normalized === null) return null;
  try {
    const stats = lstatSync(normalized);
    return isPrivateRuntimeRootStats(stats) ? normalized : null;
  } catch {
    return null;
  }
}

function canonicalPrivateRuntimeRootPath(candidate: string): string | null {
  if (!isAbsolute(candidate)) return null;
  const normalized = normalize(candidate);
  if (process.platform !== "darwin" || (!normalized.startsWith("/tmp/") && normalized !== "/tmp"))
    return normalized;
  const canonical = canonicalPrivateRuntimePath(normalized);
  return canonical === normalized ? null : canonical;
}

export function isPrivateRuntimeRootStats(stats: Stats): boolean {
  return isPrivateRuntimeUserDirectoryStats(stats) || isPrivateRuntimeSystemTempStats(stats);
}

function isPrivateRuntimeUserRootStats(stats: Stats): boolean {
  const uid = currentUserId();
  return (
    stats.isDirectory() &&
    uid !== null &&
    stats.uid === uid &&
    (stats.mode & 0o7777) === PRIVATE_RUNTIME_DIRECTORY_MODE &&
    Number.isSafeInteger(stats.dev) &&
    Number.isSafeInteger(stats.ino)
  );
}

function isPrivateRuntimeRootParentStats(stats: Stats): boolean {
  return isPrivateRuntimeSystemTempStats(stats) || isPrivateRuntimeUserRootStats(stats);
}

function isPrivateRuntimeUserDirectoryStats(stats: Stats): boolean {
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

function isPrivateRuntimeCursorParentStats(stats: Stats): boolean {
  const uid = currentUserId();
  return (
    stats.isDirectory() &&
    uid !== null &&
    stats.uid === uid &&
    (stats.mode & 0o022) === 0 &&
    Number.isSafeInteger(stats.dev) &&
    Number.isSafeInteger(stats.ino)
  );
}

function isPrivateRuntimeSystemTempStats(stats: Stats): boolean {
  return (
    stats.isDirectory() &&
    stats.uid === 0 &&
    (stats.mode & 0o7777) === 0o1777 &&
    Number.isSafeInteger(stats.dev) &&
    Number.isSafeInteger(stats.ino)
  );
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

export function privateRuntimeOwnerStartToken(bytes: Uint8Array): string | null {
  try {
    const match = PRIVATE_RUNTIME_OWNER_RECORD_PATTERN.exec(decodeUtf8(bytes));
    return match?.[2] ?? null;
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
      (!isPrivateRuntimeLockStats(lockStats) && !isPrivateRuntimeLockLinkStats(lockStats, 2)) ||
      lockStats.dev !== ownership.lockDevice ||
      lockStats.ino !== ownership.lockInode
    )
      return false;
    if (ownerDescriptor === null) return true;
    consumeCleanupBudget(budget);
    const descriptorStats = fstatSync(ownerDescriptor, { bigint: false });
    return (
      (isPrivateRuntimeLockStats(descriptorStats) ||
        isPrivateRuntimeLockLinkStats(descriptorStats, 2)) &&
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
    if (quarantine.parentDirectoryDescriptor === null || quarantine.parentLockDescriptor === null)
      return false;
    const parentStats = fstatSync(quarantine.parentDirectoryDescriptor, { bigint: false });
    const lockStats = fstatSync(quarantine.parentLockDescriptor, { bigint: false });
    const lockPath =
      process.platform === "linux"
        ? `/proc/self/fd/${String(quarantine.parentDirectoryDescriptor)}/${PRIVATE_RUNTIME_OWNER_FILE}`
        : join(dirname(quarantine.payload), PRIVATE_RUNTIME_OWNER_FILE);
    const lockPathStats = lstatSync(lockPath);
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

export function matchesPrivateRuntimeQuarantineDescriptors(
  quarantine: PrivateRuntimeQuarantine,
): boolean {
  try {
    if (quarantine.parentDirectoryDescriptor === null || quarantine.parentLockDescriptor === null)
      return false;
    const parentStats = fstatSync(quarantine.parentDirectoryDescriptor, { bigint: false });
    const lockStats = fstatSync(quarantine.parentLockDescriptor, { bigint: false });
    const parentPathStats = process.platform === "linux" ? null : lstatSync(quarantine.parent);
    return (
      isPrivateRuntimeDirectoryStats(parentStats) &&
      parentStats.dev === quarantine.parentOwnership.directoryDevice &&
      parentStats.ino === quarantine.parentOwnership.directoryInode &&
      (parentPathStats === null ||
        samePrivateRuntimeIdentity(
          parentPathStats,
          quarantine.parentOwnership.directoryDevice,
          quarantine.parentOwnership.directoryInode,
        )) &&
      isPrivateRuntimeLockStats(lockStats, true) &&
      lockStats.dev === quarantine.parentOwnership.lockDevice &&
      lockStats.ino === quarantine.parentOwnership.lockInode
    );
  } catch {
    return false;
  }
}

export function matchesPrivateRuntimeQuarantineOwner(
  quarantine: PrivateRuntimeQuarantine,
): boolean {
  try {
    const ownerPath =
      process.platform === "linux"
        ? quarantine.parentDirectoryDescriptor === null
          ? null
          : `/proc/self/fd/${String(quarantine.parentDirectoryDescriptor)}/${PRIVATE_RUNTIME_OWNER_FILE}`
        : join(dirname(quarantine.payload), PRIVATE_RUNTIME_OWNER_FILE);
    if (ownerPath === null) return false;
    const ownerStats = lstatSync(ownerPath);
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
