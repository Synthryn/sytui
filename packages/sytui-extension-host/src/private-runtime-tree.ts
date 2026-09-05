import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  opendirSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  type Dir,
  type Stats,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  CLEANUP_LIMIT,
  PRIVATE_RUNTIME_DIRECTORY_MODE,
  PRIVATE_RUNTIME_OWNER_BACKUP,
  PRIVATE_RUNTIME_OWNER_FILE,
  PRIVATE_RUNTIME_NOFOLLOW,
  closePrivateRuntimeDescriptor,
  consumeCleanupBudget,
  isPrivateRuntimeDirectoryStats,
  isPrivateRuntimeLockStats,
  isPrivateRuntimeOwnership,
  matchesPrivateRuntimeDirectoryOwnership,
  matchesPrivateRuntimeLock,
  matchesPrivateRuntimeQuarantineDescriptors,
  samePrivateRuntimeIdentity,
  currentUserId,
  type CleanupBudget,
  type PrivateRuntimeDirectoryOwnership,
  type PrivateRuntimeOwnership,
  type PrivateRuntimeQuarantine,
  type PrivateRuntimeTrashEntry,
} from "./private-runtime-shared.ts";

interface DirectoryFrame {
  readonly path: string;
  readonly device: number;
  readonly inode: number;
  readonly mode: number;
  readonly isRoot: boolean;
  directory: Dir | null;
}

const PRIVATE_RUNTIME_OWNER_BACKUP_COMMIT_WORK = 8;
const PRIVATE_RUNTIME_OWNER_BACKUP_COMMIT_NS = 25_000_000n;

function quarantineEntryPath(
  descriptor: number | null,
  fallback: string,
  name: string,
): string | null {
  if (process.platform === "linux")
    return descriptor === null ? null : `/proc/self/fd/${String(descriptor)}/${name}`;
  return fallback;
}

export function movePayloadOwnerToBackup(
  quarantine: PrivateRuntimeQuarantine,
  ownership: PrivateRuntimeDirectoryOwnership | PrivateRuntimeOwnership,
  ownerDescriptor: number | null,
  budget: CleanupBudget,
): void {
  const ownerPath = quarantineEntryPath(
    quarantine.payloadDescriptor,
    join(quarantine.payload, PRIVATE_RUNTIME_OWNER_FILE),
    PRIVATE_RUNTIME_OWNER_FILE,
  );
  const backupPath = quarantineEntryPath(
    quarantine.parentDirectoryDescriptor,
    quarantine.ownerBackup,
    PRIVATE_RUNTIME_OWNER_BACKUP,
  );
  if (ownerPath === null || backupPath === null)
    throw new Error("private runtime owner authority unavailable");
  const parentDescriptor = quarantine.parentDirectoryDescriptor;
  const payloadDescriptor = quarantine.payloadDescriptor;
  if (parentDescriptor === null || payloadDescriptor === null)
    throw new Error("private runtime owner move descriptors are unavailable");
  if (pathExists(backupPath, budget)) {
    moveExistingPayloadOwnerToBackup(quarantine, ownerPath, backupPath, ownerDescriptor, budget);
    return;
  }
  publishPayloadOwnerBackup(quarantine, ownership, ownerPath, backupPath, ownerDescriptor, budget);
}

function moveExistingPayloadOwnerToBackup(
  quarantine: PrivateRuntimeQuarantine,
  ownerPath: string,
  backupPath: string,
  ownerDescriptor: number | null,
  budget: CleanupBudget,
): void {
  if (
    !matchesPrivateRuntimeQuarantineDescriptors(quarantine) ||
    !matchesPayloadOwnerDirectories(quarantine)
  )
    throw new Error("private runtime quarantine descriptors changed");
  let backupDescriptor: number | null = null;
  try {
    backupDescriptor = openSync(backupPath, constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW);
    const backupStats = fstatSync(backupDescriptor, { bigint: false });
    if (!isPrivateRuntimeOwnerLinkStats(backupStats, 2))
      throw new Error("private runtime owner backup is invalid");
    if (ownerDescriptor !== null) {
      const descriptorStats = ownerDescriptorStats(ownerDescriptor);
      if (!samePrivateRuntimeIdentity(backupStats, descriptorStats.dev, descriptorStats.ino))
        throw new Error("private runtime owner backup identity changed");
    }
    consumeCleanupBudget(budget);
    fsyncSync(backupDescriptor);
    consumeCleanupBudget(budget);
    fsyncSync(requireParentDescriptor(quarantine));
    if (!pathExists(ownerPath, budget)) return;
    removeExistingPayloadOwner(quarantine, ownerPath, backupDescriptor, backupStats, budget);
  } finally {
    if (backupDescriptor !== null) closePrivateRuntimeDescriptor(backupDescriptor);
  }
}

function removeExistingPayloadOwner(
  quarantine: PrivateRuntimeQuarantine,
  ownerPath: string,
  backupDescriptor: number,
  backupStats: Stats,
  budget: CleanupBudget,
): void {
  let existingOwnerDescriptor: number | null = null;
  try {
    existingOwnerDescriptor = openSync(ownerPath, constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW);
    const ownerStats = fstatSync(existingOwnerDescriptor, { bigint: false });
    if (
      !isPrivateRuntimeOwnerLinkStats(ownerStats, 2) ||
      !samePrivateRuntimeIdentity(ownerStats, backupStats.dev, backupStats.ino)
    )
      throw new Error("private runtime payload owner identity changed");
    if (!matchesPayloadOwnerDirectories(quarantine))
      throw new Error("private runtime quarantine descriptors changed");
    requirePayloadOwnerBackupCommitBudget(budget);
    consumeCleanupBudget(budget);
    unlinkSync(ownerPath);
    const removedOwner = fstatSync(existingOwnerDescriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(removedOwner) || pathExists(ownerPath, budget))
      throw new Error("private runtime payload owner could not be unlinked");
    syncPayloadOwnerDirectories(quarantine, budget);
    const finalBackup = fstatSync(backupDescriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(finalBackup))
      throw new Error("private runtime owner backup changed after unlink");
  } finally {
    if (existingOwnerDescriptor !== null) closePrivateRuntimeDescriptor(existingOwnerDescriptor);
  }
}

function publishPayloadOwnerBackup(
  quarantine: PrivateRuntimeQuarantine,
  ownership: PrivateRuntimeDirectoryOwnership | PrivateRuntimeOwnership,
  ownerPath: string,
  backupPath: string,
  ownerDescriptor: number | null,
  budget: CleanupBudget,
): void {
  if (!matchesPrivateRuntimeQuarantineParent(quarantine))
    throw new Error("private runtime quarantine parent changed");
  if (!matchesPayloadOwnerDirectories(quarantine))
    throw new Error("private runtime quarantine descriptors changed");
  if (
    isPrivateRuntimeOwnership(ownership) &&
    !matchesPrivateRuntimeLock(quarantine.payload, ownership, ownerDescriptor, budget)
  )
    throw new Error("private runtime payload owner changed before removal");
  if (!pathExists(ownerPath, budget)) throw new Error("private runtime payload owner is missing");
  let sourceDescriptor: number | null = ownerDescriptor;
  let backupDescriptor: number | null = null;
  try {
    if (sourceDescriptor === null) {
      consumeCleanupBudget(budget);
      sourceDescriptor = openSync(ownerPath, constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW);
    }
    const sourceStats = fstatSync(sourceDescriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(sourceStats) || sourceStats.nlink !== 1)
      throw new Error("private runtime payload owner is invalid");
    if (!matchesPrivateRuntimeQuarantineParent(quarantine))
      throw new Error("private runtime quarantine parent changed");
    if (!matchesPayloadOwnerDirectories(quarantine))
      throw new Error("private runtime quarantine descriptors changed");
    requirePayloadOwnerBackupCommitBudget(budget);
    consumeCleanupBudget(budget);
    // A hard-link publish refuses an occupied destination on every supported
    // platform; unlike rename it cannot replace a raced backup.
    linkSync(ownerPath, backupPath);
    consumeCleanupBudget(budget);
    backupDescriptor = openSync(backupPath, constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW);
    const linkedStats = fstatSync(backupDescriptor, { bigint: false });
    if (
      !isPrivateRuntimeOwnerLinkStats(linkedStats, 2) ||
      !samePrivateRuntimeIdentity(linkedStats, sourceStats.dev, sourceStats.ino)
    )
      throw new Error("private runtime owner backup identity changed before unlink");
    syncOwnerBackupBeforeUnlink(quarantine, backupDescriptor, ownerPath, sourceStats, budget);
    consumeCleanupBudget(budget);
    unlinkSync(ownerPath);
    const removedOwner = fstatSync(sourceDescriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(removedOwner) || pathExists(ownerPath, budget))
      throw new Error("private runtime payload owner could not be unlinked");
    const finalBackup = fstatSync(backupDescriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(finalBackup))
      throw new Error("private runtime owner backup could not be retained");
    syncPayloadOwnerDirectories(quarantine, budget);
  } finally {
    if (sourceDescriptor !== null && sourceDescriptor !== ownerDescriptor)
      closePrivateRuntimeDescriptor(sourceDescriptor);
    if (backupDescriptor !== null) closePrivateRuntimeDescriptor(backupDescriptor);
  }
}

function requirePayloadOwnerBackupCommitBudget(budget: CleanupBudget): void {
  if (
    budget.maxWork - budget.work < PRIVATE_RUNTIME_OWNER_BACKUP_COMMIT_WORK ||
    process.hrtime.bigint() + PRIVATE_RUNTIME_OWNER_BACKUP_COMMIT_NS >= budget.deadline
  )
    throw CLEANUP_LIMIT;
}

function syncOwnerBackupBeforeUnlink(
  quarantine: PrivateRuntimeQuarantine,
  backupDescriptor: number,
  ownerPath: string,
  sourceStats: Stats,
  budget: CleanupBudget,
): void {
  consumeCleanupBudget(budget);
  fsyncSync(backupDescriptor);
  const parentDescriptor = requireParentDescriptor(quarantine);
  consumeCleanupBudget(budget);
  fsyncSync(parentDescriptor);
  if (!matchesPrivateRuntimeQuarantineParent(quarantine))
    throw new Error("private runtime quarantine parent changed while moving owner");
  if (!matchesPayloadOwnerDirectories(quarantine))
    throw new Error("private runtime quarantine descriptors changed while moving owner");
  const ownerPathStats = lstatSync(ownerPath);
  if (
    !isPrivateRuntimeOwnerLinkStats(ownerPathStats, 2) ||
    !samePrivateRuntimeIdentity(ownerPathStats, sourceStats.dev, sourceStats.ino)
  )
    throw new Error("private runtime payload owner changed before unlink");
}

function requireParentDescriptor(quarantine: PrivateRuntimeQuarantine): number {
  const descriptor = quarantine.parentDirectoryDescriptor;
  if (descriptor === null) throw new Error("private runtime quarantine descriptor is closed");
  return descriptor;
}

function ownerDescriptorStats(descriptor: number): Stats {
  return fstatSync(descriptor, { bigint: false });
}

function matchesPayloadOwnerDirectories(quarantine: PrivateRuntimeQuarantine): boolean {
  const parentDescriptor = quarantine.parentDirectoryDescriptor;
  const payloadDescriptor = quarantine.payloadDescriptor;
  const sourceIdentity = quarantine.sourceIdentity;
  if (parentDescriptor === null || payloadDescriptor === null || sourceIdentity === undefined)
    return false;
  try {
    const parentStats = fstatSync(parentDescriptor, { bigint: false });
    const payloadStats = fstatSync(payloadDescriptor, { bigint: false });
    if (
      !isPrivateRuntimeDirectoryStats(parentStats) ||
      !isPrivateRuntimeDirectoryStats(payloadStats) ||
      !samePrivateRuntimeIdentity(
        parentStats,
        quarantine.parentOwnership.directoryDevice,
        quarantine.parentOwnership.directoryInode,
      ) ||
      !samePrivateRuntimeIdentity(
        payloadStats,
        sourceIdentity.directoryDevice,
        sourceIdentity.directoryInode,
      )
    )
      return false;
    if (process.platform === "linux") return true;
    const parentPathStats = lstatSync(quarantine.parent);
    const payloadPathStats = lstatSync(quarantine.payload);
    return (
      samePrivateRuntimeIdentity(
        parentPathStats,
        quarantine.parentOwnership.directoryDevice,
        quarantine.parentOwnership.directoryInode,
      ) &&
      samePrivateRuntimeIdentity(
        payloadPathStats,
        sourceIdentity.directoryDevice,
        sourceIdentity.directoryInode,
      )
    );
  } catch {
    return false;
  }
}

function isPrivateRuntimeOwnerLinkStats(stats: Stats, links: number): boolean {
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

function syncPayloadOwnerDirectories(
  quarantine: PrivateRuntimeQuarantine,
  budget: CleanupBudget,
): void {
  const parentDescriptor = quarantine.parentDirectoryDescriptor;
  const payloadDescriptor = quarantine.payloadDescriptor;
  if (parentDescriptor === null || payloadDescriptor === null)
    throw new Error("private runtime owner move descriptors are unavailable");
  consumeCleanupBudget(budget);
  fsyncSync(payloadDescriptor);
  consumeCleanupBudget(budget);
  fsyncSync(parentDescriptor);
}

export function privateRuntimePathMissing(path: string, budget: CleanupBudget): boolean {
  try {
    consumeCleanupBudget(budget);
    lstatSync(path);
    return false;
  } catch (cause: unknown) {
    if (isErrno(cause, "ENOENT")) return true;
    throw cause;
  }
}

export function privateRuntimeDirectoryEmptyOrMissing(
  path: string,
  budget: CleanupBudget,
): boolean {
  try {
    return isPrivateRuntimeDirectoryEmpty(path, budget);
  } catch (cause: unknown) {
    if (isErrno(cause, "ENOENT")) return true;
    throw cause;
  }
}

export function removeKnownTrashEntries(
  quarantine: PrivateRuntimeQuarantine,
  changedModes: Map<string, PrivateRuntimeTrashEntry>,
  budget: CleanupBudget,
): void {
  const trashOwnership = privateRuntimeTrashOwnershipForRemoval(quarantine, budget);
  if (trashOwnership === null) return;
  for (const [path, entry] of quarantine.trashEntries) {
    try {
      if (!matchesPrivateRuntimeDirectoryOwnership(quarantine.trash, trashOwnership))
        throw new Error("private runtime quarantine trash changed");
      if (entry.isDirectory)
        removePrivateRuntimeTree(path, entry, quarantine, changedModes, budget);
      else removePrivateRuntimeTrashFile(path, entry, quarantine, budget);
    } catch (cause: unknown) {
      if (!isErrno(cause, "ENOENT")) throw cause;
      quarantine.trashEntries.delete(path);
    }
  }
  removeUntrackedTrashEntries(quarantine, trashOwnership, changedModes, budget);
}

function privateRuntimeTrashOwnershipForRemoval(
  quarantine: PrivateRuntimeQuarantine,
  budget: CleanupBudget,
): PrivateRuntimeDirectoryOwnership | null {
  const state = quarantine.trashState;
  if (state.kind === "present") {
    if (matchesPrivateRuntimeDirectoryOwnership(quarantine.trash, state.ownership))
      return state.ownership;
    if (privateRuntimePathMissing(quarantine.trash, budget)) return null;
  } else if (privateRuntimePathMissing(quarantine.trash, budget)) return null;
  throw new Error("private runtime quarantine trash changed");
}

export function removePrivateRuntimeTree(
  root: string,
  rootEntry: PrivateRuntimeTrashEntry | Stats,
  quarantine: PrivateRuntimeQuarantine,
  changedModes: Map<string, PrivateRuntimeTrashEntry>,
  budget: CleanupBudget,
): void {
  const rootIsPayload = root === quarantine.payload;
  const rootDevice = "dev" in rootEntry ? rootEntry.dev : rootEntry.device;
  const rootInode = "ino" in rootEntry ? rootEntry.ino : rootEntry.inode;
  const rootMode = rootEntry.mode & 0o7777;
  const stack: DirectoryFrame[] = [
    {
      path: root,
      device: rootDevice,
      inode: rootInode,
      mode: rootMode,
      isRoot: rootIsPayload,
      directory: null,
    },
  ];
  try {
    while (stack.length > 0) {
      const frame = stack.at(-1);
      if (frame === undefined) continue;
      if (frame.directory === null) {
        const current = requireDirectoryIdentity(frame.path, frame.device, frame.inode, budget);
        rememberDirectoryMode(changedModes, frame.path, current, frame.mode);
        chmodPrivateRuntimePath(
          frame.path,
          PRIVATE_RUNTIME_DIRECTORY_MODE,
          budget,
          frame.device,
          frame.inode,
        );
        frame.directory = opendirSync(frame.path, { bufferSize: 16 });
      }
      consumeCleanupBudget(budget);
      const entry = frame.directory.readSync();
      if (entry !== null) {
        if (frame.isRoot && quarantine.requireOwner && entry.name === PRIVATE_RUNTIME_OWNER_FILE)
          continue;
        movePrivateRuntimeEntryToTrash(
          frame.path,
          entry.name,
          quarantine,
          changedModes,
          budget,
          stack,
        );
        continue;
      }
      frame.directory.closeSync();
      frame.directory = null;
      if (frame.isRoot) return;
      consumeCleanupBudget(budget);
      const finalStats = lstatSync(frame.path);
      if (!samePrivateRuntimeIdentity(finalStats, frame.device, frame.inode))
        throw new Error("private runtime trash directory identity changed");
      rmdirSync(frame.path);
      quarantine.trashEntries.delete(frame.path);
      stack.pop();
    }
  } finally {
    for (const frame of stack) {
      if (frame.directory !== null) {
        try {
          frame.directory.closeSync();
        } catch {
          // The directory may already have been closed while unwinding cleanup.
        }
        frame.directory = null;
      }
    }
  }
}

function removeUntrackedTrashEntries(
  quarantine: PrivateRuntimeQuarantine,
  trashOwnership: PrivateRuntimeDirectoryOwnership,
  changedModes: Map<string, PrivateRuntimeTrashEntry>,
  budget: CleanupBudget,
): void {
  if (!matchesPrivateRuntimeDirectoryOwnership(quarantine.trash, trashOwnership)) {
    try {
      lstatSync(quarantine.trash);
    } catch (cause: unknown) {
      if (isErrno(cause, "ENOENT")) return;
      throw cause;
    }
    throw new Error("private runtime quarantine trash changed");
  }
  const directory = opendirSync(quarantine.trash, { bufferSize: 16 });
  try {
    if (!matchesPrivateRuntimeDirectoryOwnership(quarantine.trash, trashOwnership))
      throw new Error("private runtime quarantine trash changed");
    while (true) {
      consumeCleanupBudget(budget);
      const entry = directory.readSync();
      if (entry === null) return;
      const path = join(quarantine.trash, entry.name);
      if (quarantine.trashEntries.has(path)) continue;
      if (!matchesPrivateRuntimeDirectoryOwnership(quarantine.trash, trashOwnership))
        throw new Error("private runtime quarantine trash changed");
      const stats = lstatSync(path);
      const expected = {
        device: stats.dev,
        inode: stats.ino,
        isDirectory: stats.isDirectory(),
        mode: stats.mode & 0o7777,
      };
      rememberTrashEntryNumber(quarantine, entry.name);
      quarantine.trashEntries.set(path, expected);
      if (expected.isDirectory)
        removePrivateRuntimeTree(path, expected, quarantine, changedModes, budget);
      else removePrivateRuntimeTrashFile(path, expected, quarantine, budget);
    }
  } finally {
    directory.closeSync();
  }
}

function rememberTrashEntryNumber(quarantine: PrivateRuntimeQuarantine, name: string): void {
  const match = /^entry-(\d+)$/u.exec(name);
  if (match?.[1] === undefined) return;
  const value = Number(match[1]);
  if (Number.isSafeInteger(value))
    quarantine.nextTrashEntry = Math.max(quarantine.nextTrashEntry, value + 1);
}

function movePrivateRuntimeEntryToTrash(
  parent: string,
  name: string,
  quarantine: PrivateRuntimeQuarantine,
  changedModes: Map<string, PrivateRuntimeTrashEntry>,
  budget: CleanupBudget,
  stack: DirectoryFrame[],
): void {
  consumeCleanupBudget(budget);
  const trashState = quarantine.trashState;
  if (
    trashState.kind !== "present" ||
    !matchesPrivateRuntimeQuarantineParent(quarantine) ||
    !matchesPrivateRuntimeDirectoryOwnership(quarantine.trash, trashState.ownership)
  )
    throw new Error("private runtime quarantine changed");
  const source = join(parent, name);
  const sourceStats = lstatSync(source);
  const destination = join(quarantine.trash, `entry-${String(quarantine.nextTrashEntry)}`);
  quarantine.nextTrashEntry += 1;
  if (pathExists(destination, budget)) throw new Error("private runtime trash is occupied");
  renameSync(source, destination);
  const movedEntry = {
    device: sourceStats.dev,
    inode: sourceStats.ino,
    isDirectory: sourceStats.isDirectory(),
    mode: sourceStats.mode & 0o7777,
  };
  quarantine.trashEntries.set(destination, movedEntry);
  consumeCleanupBudget(budget);
  if (
    !matchesPrivateRuntimeQuarantineParent(quarantine) ||
    !matchesPrivateRuntimeDirectoryOwnership(quarantine.trash, trashState.ownership)
  )
    throw new Error("private runtime quarantine changed while moving an entry");
  const destinationStats = lstatSync(destination);
  if (!samePrivateRuntimeIdentity(destinationStats, sourceStats.dev, sourceStats.ino))
    throw new Error("private runtime trash entry identity changed");
  const entry = movedEntry;
  if (entry.isDirectory) {
    chmodPrivateRuntimePath(
      destination,
      PRIVATE_RUNTIME_DIRECTORY_MODE,
      budget,
      sourceStats.dev,
      sourceStats.ino,
    );
    stack.push({
      path: destination,
      device: entry.device,
      inode: entry.inode,
      mode: entry.mode,
      isRoot: false,
      directory: null,
    });
  } else {
    removePrivateRuntimeTrashFile(destination, entry, quarantine, budget);
  }
}

function removePrivateRuntimeTrashFile(
  path: string,
  expected: PrivateRuntimeTrashEntry,
  quarantine: PrivateRuntimeQuarantine,
  budget: CleanupBudget,
): void {
  const trashState = quarantine.trashState;
  if (
    trashState.kind !== "present" ||
    !matchesPrivateRuntimeDirectoryOwnership(quarantine.trash, trashState.ownership)
  )
    throw new Error("private runtime quarantine trash changed");
  consumeCleanupBudget(budget);
  const current = lstatSync(path);
  if (
    !samePrivateRuntimeIdentity(current, expected.device, expected.inode) ||
    !matchesPrivateRuntimeDirectoryOwnership(quarantine.trash, trashState.ownership)
  )
    throw new Error("private runtime trash file identity changed");
  unlinkSync(path);
  quarantine.trashEntries.delete(path);
}

export function readPrivateRuntimeDirectory(
  path: string,
  budget: CleanupBudget,
): readonly string[] {
  const directory = opendirSync(path, { bufferSize: 16 });
  const entries: string[] = [];
  let complete = false;
  try {
    while (true) {
      consumeCleanupBudget(budget);
      const entry = directory.readSync();
      if (entry === null) {
        complete = true;
        break;
      }
      entries.push(entry.name);
    }
  } finally {
    directory.closeSync();
  }
  if (!complete) throw CLEANUP_LIMIT;
  return entries;
}

export function isPrivateRuntimeDirectoryEmpty(path: string, budget: CleanupBudget): boolean {
  const directory = opendirSync(path, { bufferSize: 16 });
  try {
    consumeCleanupBudget(budget);
    return directory.readSync() === null;
  } finally {
    directory.closeSync();
  }
}

function requireDirectoryIdentity(
  path: string,
  device: number,
  inode: number,
  budget: CleanupBudget,
): Stats {
  consumeCleanupBudget(budget);
  const stats = lstatSync(path);
  if (!stats.isDirectory() || !samePrivateRuntimeIdentity(stats, device, inode))
    throw new Error("private runtime directory identity changed");
  return stats;
}

function rememberDirectoryMode(
  changedModes: Map<string, PrivateRuntimeTrashEntry>,
  path: string,
  stats: Stats,
  mode = stats.mode & 0o7777,
): void {
  if (!changedModes.has(path))
    changedModes.set(path, {
      device: stats.dev,
      inode: stats.ino,
      isDirectory: true,
      mode,
    });
}

export function rememberPrivateRuntimeDirectoryMode(
  changedModes: Map<string, PrivateRuntimeTrashEntry>,
  path: string,
  stats: Stats,
  mode = stats.mode & 0o7777,
): void {
  rememberDirectoryMode(changedModes, path, stats, mode);
}

export function restorePrivateRuntimeModes(
  changedModes: Map<string, PrivateRuntimeTrashEntry>,
): void {
  for (const [path, expected] of [...changedModes].toReversed()) {
    try {
      const stats = lstatSync(path);
      if (stats.isDirectory() && samePrivateRuntimeIdentity(stats, expected.device, expected.inode))
        chmodSync(path, expected.mode);
    } catch {
      // The path was removed or replaced; never restore through a replacement.
    }
  }
}

export function chmodPrivateRuntimePath(
  path: string,
  mode: number,
  budget: CleanupBudget,
  expectedDevice?: number,
  expectedInode?: number,
): void {
  consumeCleanupBudget(budget);
  const descriptor = openSync(
    path,
    constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | constants.O_NOFOLLOW,
  );
  try {
    const stats = fstatSync(descriptor, { bigint: false });
    if (
      !stats.isDirectory() ||
      (expectedDevice !== undefined && stats.dev !== expectedDevice) ||
      (expectedInode !== undefined && stats.ino !== expectedInode)
    )
      throw new Error("private runtime path identity changed");
    fchmodSync(descriptor, mode);
    consumeCleanupBudget(budget);
    const finalStats = fstatSync(descriptor, { bigint: false });
    if (!samePrivateRuntimeIdentity(finalStats, stats.dev, stats.ino))
      throw new Error("private runtime path changed while permissions were restored");
  } finally {
    closeSync(descriptor);
  }
}

function matchesPrivateRuntimeQuarantineParent(quarantine: PrivateRuntimeQuarantine): boolean {
  try {
    if (quarantine.parentDirectoryDescriptor === null || quarantine.parentLockDescriptor === null)
      return false;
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

function pathExists(path: string, budget: CleanupBudget): boolean {
  try {
    consumeCleanupBudget(budget);
    lstatSync(path);
    return true;
  } catch (cause: unknown) {
    if (isErrno(cause, "ENOENT")) return false;
    throw cause;
  }
}

function isErrno(cause: unknown, code: string): boolean {
  return cause instanceof Error && "code" in cause && cause.code === code;
}
