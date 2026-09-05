import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  readlinkSync,
  unlinkSync,
  writeSync,
  type Stats,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, normalize } from "node:path";
import { decodeUtf8, encodeUtf8 } from "./trusted-bytes.ts";

const TEST_PRIVATE_RUNTIME_ROOT = process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT;
const CONFIGURED_PRIVATE_RUNTIME_ROOT =
  process.env.NODE_ENV === "test" ? (TEST_PRIVATE_RUNTIME_ROOT ?? "/tmp") : tmpdir();
const CANONICAL_PRIVATE_RUNTIME_ROOT = canonicalPrivateRuntimeRoot(CONFIGURED_PRIVATE_RUNTIME_ROOT);

export const PRIVATE_RUNTIME_ROOT =
  CANONICAL_PRIVATE_RUNTIME_ROOT ?? CONFIGURED_PRIVATE_RUNTIME_ROOT;
export const PRIVATE_RUNTIME_CURSOR_DIRECTORY = ".sytui" as const;
export const PRIVATE_RUNTIME_PREFIX = "sytui-node-worker-" as const;
export const PRIVATE_RUNTIME_QUARANTINE_PREFIX = "sytui-node-worker-quarantine-" as const;
export const PRIVATE_RUNTIME_QUARANTINE_PATTERN =
  /^sytui-node-worker-quarantine-(\d+)-([A-Za-z0-9_-]+)-([A-Za-z0-9]+)$/u;
export const PRIVATE_RUNTIME_LEGACY_QUARANTINE_PATTERN =
  /^sytui-node-worker-quarantine-(\d+)-([A-Za-z0-9]+)$/u;
export const PRIVATE_RUNTIME_OWNER_FILE = ".sytui-owner" as const;
export const PRIVATE_RUNTIME_OWNER_BACKUP = ".sytui-owner-backup" as const;
export const PRIVATE_RUNTIME_TRASH_DIRECTORY = ".sytui-trash" as const;
export const PRIVATE_RUNTIME_TRASH_RECEIPT = ".sytui-trash-receipt" as const;
export const PRIVATE_RUNTIME_TRASH_RECEIPT_HEADER = "sytui-node-worker-trash-v1" as const;
export const PRIVATE_RUNTIME_SOURCE_RECEIPT = ".sytui-source-receipt" as const;
export const PRIVATE_RUNTIME_SOURCE_RECEIPT_HEADER = "sytui-node-worker-source-v1" as const;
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
export const PRIVATE_RUNTIME_SCAVENGE_MAX_MS = 250;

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

const PRIVATE_RUNTIME_TRASH_RECEIPT_BYTES = 256;
const PRIVATE_RUNTIME_TRASH_RECEIPT_FINALIZATION_WORK = 32;
const PRIVATE_RUNTIME_TRASH_RECEIPT_FINALIZATION_NS = 25_000_000n;
const PRIVATE_RUNTIME_TRASH_RECEIPT_PATTERN = new RegExp(
  `^${PRIVATE_RUNTIME_TRASH_RECEIPT_HEADER}\\nstate=(absent|present)\\ndirectory-dev=(none|\\d+)\\ndirectory-ino=(none|\\d+)\\n$`,
  "u",
);

export type PrivateRuntimeTrashReceiptRead = PrivateRuntimeTrashState | "invalid" | "missing";

export function readPrivateRuntimeTrashReceipt(
  parent: string,
  budget: CleanupBudget,
): PrivateRuntimeTrashReceiptRead {
  const path = join(parent, PRIVATE_RUNTIME_TRASH_RECEIPT);
  let descriptor: number | null = null;
  try {
    consumeCleanupBudget(budget);
    descriptor = openSync(path, constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW);
    const stats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(stats) || stats.nlink !== 1) return "invalid";
    const bytes = new Uint8Array(PRIVATE_RUNTIME_TRASH_RECEIPT_BYTES);
    const length = readSync(descriptor, bytes, 0, bytes.byteLength, 0);
    if (length <= 0 || length >= bytes.byteLength) return "invalid";
    return parsePrivateRuntimeTrashReceipt(decodeUtf8(bytes.subarray(0, length))) ?? "invalid";
  } catch (cause: unknown) {
    return isErrno(cause, "ENOENT") ? "missing" : "invalid";
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
  }
}

function parsePrivateRuntimeTrashReceipt(value: string): PrivateRuntimeTrashState | null {
  const match = PRIVATE_RUNTIME_TRASH_RECEIPT_PATTERN.exec(value);
  if (match?.[1] === undefined || match[2] === undefined || match[3] === undefined) return null;
  if (match[1] === "absent")
    return match[2] === "none" && match[3] === "none" ? { kind: "absent" } : null;
  if (match[2] === "none" || match[3] === "none") return null;
  const directoryDevice = Number(match[2]);
  const directoryInode = Number(match[3]);
  return Number.isSafeInteger(directoryDevice) && Number.isSafeInteger(directoryInode)
    ? { kind: "present", ownership: { directoryDevice, directoryInode } }
    : null;
}

export function createPrivateRuntimeTrashReceipt(
  parent: string,
  parentDescriptor: number,
  state: PrivateRuntimeTrashState,
  budget: CleanupBudget | null,
): void {
  const path = join(parent, PRIVATE_RUNTIME_TRASH_RECEIPT);
  let descriptor: number | null = null;
  try {
    if (budget !== null) consumeCleanupBudget(budget);
    descriptor = openSync(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | PRIVATE_RUNTIME_NOFOLLOW,
      PRIVATE_RUNTIME_LOCK_MODE,
    );
    writePrivateRuntimeBytes(descriptor, encodePrivateRuntimeTrashReceipt(state));
    const stats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(stats) || stats.nlink !== 1)
      throw new Error("private runtime trash receipt is invalid");
    if (budget !== null) consumeCleanupBudget(budget);
    const pathStats = lstatSync(path);
    if (
      !isPrivateRuntimeLockStats(pathStats) ||
      !samePrivateRuntimeIdentity(pathStats, stats.dev, stats.ino)
    )
      throw new Error("private runtime trash receipt changed");
    if (budget !== null) consumeCleanupBudget(budget);
    fsyncSync(parentDescriptor);
  } catch (cause: unknown) {
    if (descriptor !== null) unlinkPrivateRuntimeTrashReceiptAfterFailedCreate(path, descriptor);
    throw cause;
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
  }
}

function encodePrivateRuntimeTrashReceipt(state: PrivateRuntimeTrashState): Uint8Array {
  const directoryDevice =
    state.kind === "present" ? String(state.ownership.directoryDevice) : "none";
  const directoryInode = state.kind === "present" ? String(state.ownership.directoryInode) : "none";
  return encodeUtf8(
    `${PRIVATE_RUNTIME_TRASH_RECEIPT_HEADER}\nstate=${state.kind}\ndirectory-dev=${directoryDevice}\ndirectory-ino=${directoryInode}\n`,
  );
}

function unlinkPrivateRuntimeTrashReceiptAfterFailedCreate(path: string, descriptor: number): void {
  try {
    const stats = fstatSync(descriptor, { bigint: false });
    const pathStats = lstatSync(path);
    if (samePrivateRuntimeIdentity(pathStats, stats.dev, stats.ino)) unlinkSync(path);
  } catch {
    // Preserve an uncertain receipt rather than unlinking a replacement.
  }
}

function samePrivateRuntimeTrashState(
  first: PrivateRuntimeTrashState,
  second: PrivateRuntimeTrashState,
): boolean {
  return (
    first.kind === second.kind &&
    (first.kind === "absent" ||
      (second.kind === "present" &&
        samePrivateRuntimeDirectoryOwnership(first.ownership, second.ownership)))
  );
}

export function ensurePrivateRuntimeTrashReceipt(
  quarantine: PrivateRuntimeQuarantine,
  budget: CleanupBudget,
): boolean {
  const parent = privateRuntimeTrashReceiptParentPath(quarantine);
  const parentDescriptor = quarantine.parentDirectoryDescriptor;
  if (
    parent === null ||
    parentDescriptor === null ||
    !matchesPrivateRuntimeQuarantineParent(quarantine)
  )
    return false;
  const receipt = readPrivateRuntimeTrashReceipt(parent, budget);
  if (receipt === "invalid") return false;
  if (receipt !== "missing") return samePrivateRuntimeTrashState(receipt, quarantine.trashState);
  try {
    createPrivateRuntimeTrashReceipt(parent, parentDescriptor, quarantine.trashState, budget);
    return true;
  } catch {
    return false;
  }
}

export function removePrivateRuntimeTrashReceipt(
  quarantine: PrivateRuntimeQuarantine,
  budget: CleanupBudget,
): boolean {
  const parent = privateRuntimeTrashReceiptParentPath(quarantine);
  const parentDescriptor = quarantine.parentDirectoryDescriptor;
  if (
    parent === null ||
    parentDescriptor === null ||
    !matchesPrivateRuntimeQuarantineParent(quarantine) ||
    !hasPrivateRuntimeTrashReceiptFinalizationBudget(budget)
  )
    return false;
  const path = join(parent, PRIVATE_RUNTIME_TRASH_RECEIPT);
  let descriptor: number | null = null;
  try {
    consumeCleanupBudget(budget);
    descriptor = openSync(path, constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW);
    const stats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(stats) || stats.nlink !== 1) return false;
    const bytes = new Uint8Array(PRIVATE_RUNTIME_TRASH_RECEIPT_BYTES);
    const length = readSync(descriptor, bytes, 0, bytes.byteLength, 0);
    if (length <= 0 || length >= bytes.byteLength) return false;
    const state = parsePrivateRuntimeTrashReceipt(decodeUtf8(bytes.subarray(0, length)));
    if (state === null || !samePrivateRuntimeTrashState(state, quarantine.trashState)) return false;
    consumeCleanupBudget(budget);
    const pathStats = lstatSync(path);
    if (
      !isPrivateRuntimeLockStats(pathStats) ||
      !samePrivateRuntimeIdentity(pathStats, stats.dev, stats.ino)
    )
      return false;
    consumeCleanupBudget(budget);
    unlinkSync(path);
    const removedStats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(removedStats, true) || removedStats.nlink !== 0) return false;
    consumeCleanupBudget(budget);
    fsyncSync(parentDescriptor);
    return !privateRuntimePathExists(path, budget);
  } catch (cause: unknown) {
    return descriptor === null && isErrno(cause, "ENOENT");
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
  }
}

function privateRuntimeTrashReceiptParentPath(quarantine: PrivateRuntimeQuarantine): string | null {
  if (process.platform === "linux") {
    return quarantine.parentDirectoryDescriptor === null
      ? null
      : `/proc/self/fd/${String(quarantine.parentDirectoryDescriptor)}`;
  }
  return dirname(quarantine.payload);
}

function hasPrivateRuntimeTrashReceiptFinalizationBudget(budget: CleanupBudget): boolean {
  return (
    budget.maxWork - budget.work >= PRIVATE_RUNTIME_TRASH_RECEIPT_FINALIZATION_WORK &&
    process.hrtime.bigint() + PRIVATE_RUNTIME_TRASH_RECEIPT_FINALIZATION_NS < budget.deadline
  );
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
  let descriptor: number | null = null;
  try {
    descriptor = openSync(
      PRIVATE_RUNTIME_ROOT,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const stats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeRootStats(stats)) throw new Error("private runtime root is invalid");
    const pathStats = lstatSync(PRIVATE_RUNTIME_ROOT);
    if (
      !isPrivateRuntimeRootStats(pathStats) ||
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
  try {
    const descriptorStats = fstatSync(descriptor, { bigint: false });
    const pathStats = lstatSync(PRIVATE_RUNTIME_ROOT);
    return (
      isPrivateRuntimeRootStats(descriptorStats) &&
      descriptorStats.dev === identity.device &&
      descriptorStats.ino === identity.inode &&
      isPrivateRuntimeRootStats(pathStats) &&
      pathStats.dev === identity.device &&
      pathStats.ino === identity.inode
    );
  } catch {
    return false;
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
  const uid = currentUserId();
  return (
    stats.isFile() &&
    uid !== null &&
    stats.uid === uid &&
    (stats.mode & 0o077) === 0 &&
    (stats.nlink === 1 || (allowUnlinked && stats.nlink === 0)) &&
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

/** Validate the configured runtime root without following a final symlink. */
export function isPrivateRuntimeRootAttested(): boolean {
  try {
    const stats = lstatSync(PRIVATE_RUNTIME_ROOT);
    return isPrivateRuntimeRootStats(stats);
  } catch {
    return false;
  }
}

export function currentUserId(): number | null {
  return typeof process.getuid === "function" ? process.getuid() : null;
}

function canonicalPrivateRuntimeRoot(candidate: string): string | null {
  if (!isAbsolute(candidate)) return null;
  const normalized = normalize(candidate);
  try {
    const stats = lstatSync(normalized);
    if (stats.isSymbolicLink()) {
      if (process.platform !== "darwin" || normalized !== "/tmp") return null;
      const linkTarget = readlinkSync(normalized);
      const target = normalize(
        isAbsolute(linkTarget) ? linkTarget : join(dirname(normalized), linkTarget),
      );
      if (target !== "/private/tmp") return null;
      const targetStats = lstatSync(target);
      return isPrivateRuntimeSystemTempStats(targetStats) ? target : null;
    }
    return isPrivateRuntimeRootStats(stats) ? normalized : null;
  } catch {
    return null;
  }
}

export function isPrivateRuntimeRootStats(stats: Stats): boolean {
  return isPrivateRuntimeUserDirectoryStats(stats) || isPrivateRuntimeSystemTempStats(stats);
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
    (stats.mode & 0o0777) === 0o777 &&
    (stats.mode & 0o1000) !== 0 &&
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
