import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  openSync,
  opendirSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  type Stats,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  CLEANUP_LIMIT,
  PRIVATE_RUNTIME_DIRECTORY_MODE,
  PRIVATE_RUNTIME_OWNER_FILE,
  consumeCleanupBudget,
  isPrivateRuntimeDirectoryStats,
  isPrivateRuntimeLockStats,
  matchesPrivateRuntimeDirectoryOwnership,
  samePrivateRuntimeIdentity,
  type CleanupBudget,
  type PrivateRuntimeQuarantine,
  type PrivateRuntimeTrashEntry,
} from "./private-runtime-shared.ts";

interface DirectoryFrame {
  readonly path: string;
  readonly device: number;
  readonly inode: number;
  readonly mode: number;
  readonly isRoot: boolean;
  readonly expanded: boolean;
}

export function removeKnownTrashEntries(
  quarantine: PrivateRuntimeQuarantine,
  changedModes: Map<string, PrivateRuntimeTrashEntry>,
  budget: CleanupBudget,
): void {
  for (const [path, entry] of quarantine.trashEntries) {
    if (entry.isDirectory) removePrivateRuntimeTree(path, entry, quarantine, changedModes, budget);
    else removePrivateRuntimeTrashFile(path, entry, quarantine, budget);
  }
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
      expanded: false,
    },
  ];
  while (stack.length > 0) {
    const frame = stack.pop();
    if (frame === undefined) continue;
    const current = requireDirectoryIdentity(frame.path, frame.device, frame.inode, budget);
    if (!frame.expanded) {
      rememberDirectoryMode(changedModes, frame.path, current, frame.mode);
      chmodPrivateRuntimePath(
        frame.path,
        PRIVATE_RUNTIME_DIRECTORY_MODE,
        budget,
        frame.device,
        frame.inode,
      );
      const entries = readPrivateRuntimeDirectory(frame.path, budget);
      if (!frame.isRoot) stack.push({ ...frame, expanded: true });
      for (const entry of entries) {
        if (frame.isRoot && quarantine.requireOwner && entry === PRIVATE_RUNTIME_OWNER_FILE)
          continue;
        movePrivateRuntimeEntryToTrash(frame.path, entry, quarantine, changedModes, budget, stack);
      }
    } else {
      consumeCleanupBudget(budget);
      const finalStats = lstatSync(frame.path);
      if (!samePrivateRuntimeIdentity(finalStats, frame.device, frame.inode))
        throw new Error("private runtime trash directory identity changed");
      rmdirSync(frame.path);
      quarantine.trashEntries.delete(frame.path);
    }
  }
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
  if (
    !matchesPrivateRuntimeQuarantineParent(quarantine) ||
    !matchesPrivateRuntimeDirectoryOwnership(quarantine.trash, quarantine.trashOwnership)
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
    !matchesPrivateRuntimeDirectoryOwnership(quarantine.trash, quarantine.trashOwnership)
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
      expanded: false,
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
  consumeCleanupBudget(budget);
  const current = lstatSync(path);
  if (!samePrivateRuntimeIdentity(current, expected.device, expected.inode))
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
