import {
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  PRIVATE_RUNTIME_CLEANUP_MAX_MS,
  PRIVATE_RUNTIME_CLEANUP_MAX_WORK,
  PRIVATE_RUNTIME_DIRECTORY_MODE,
  PRIVATE_RUNTIME_LOCK_MODE,
  PRIVATE_RUNTIME_NOFOLLOW,
  PRIVATE_RUNTIME_OWNER_BACKUP,
  PRIVATE_RUNTIME_OWNER_FILE,
  PRIVATE_RUNTIME_QUARANTINE_PREFIX,
  PRIVATE_RUNTIME_ROOT,
  PRIVATE_RUNTIME_TRASH_DIRECTORY,
  capturePrivateRuntimeDirectoryOwnership,
  closePrivateRuntimeDescriptor,
  closePrivateRuntimeQuarantine,
  createCleanupBudget,
  consumeCleanupBudget,
  isPrivateRuntimeDirectoryStats,
  isPrivateRuntimeLockStats,
  isPrivateRuntimeRootAttested,
  isPrivateRuntimeOwnership,
  isErrno,
  matchesPrivateRuntimeDirectoryOwnership,
  matchesPrivateRuntimeDirectoryStats,
  matchesPrivateRuntimeLock,
  matchesPrivateRuntimeQuarantineDescriptors,
  matchesPrivateRuntimeQuarantineOwner,
  matchesPrivateRuntimeQuarantineParent,
  privateRuntimePathExists as pathExists,
  privateRuntimeOwnerPid,
  privateRuntimeOwnerStartToken,
  requirePrivateRuntimeDirectory,
  samePrivateRuntimeIdentity,
  type CleanupBudget,
  type PrivateRuntimeDirectoryOwnership,
  type PrivateRuntimeLease,
  type PrivateRuntimeOwnership,
  type PrivateRuntimeQuarantine,
  type PrivateRuntimeTrashEntry,
} from "./private-runtime-shared.ts";
import {
  chmodPrivateRuntimePath,
  isPrivateRuntimeDirectoryEmpty,
  readPrivateRuntimeDirectory,
  rememberPrivateRuntimeDirectoryMode,
  removeKnownTrashEntries,
  movePayloadOwnerToBackup,
  removePrivateRuntimeTree,
  restorePrivateRuntimeModes,
  privateRuntimeDirectoryEmptyOrMissing,
  privateRuntimePathMissing,
} from "./private-runtime-tree.ts";
export type {
  CleanupBudget,
  PrivateRuntimeDirectoryOwnership,
  PrivateRuntimeLease,
  PrivateRuntimeOwnership,
  PrivateRuntimeQuarantine,
};

export {
  PRIVATE_RUNTIME_CLEANUP_MAX_MS,
  PRIVATE_RUNTIME_CLEANUP_MAX_WORK,
  PRIVATE_RUNTIME_DIRECTORY_MODE,
  PRIVATE_RUNTIME_LOCK_MODE,
  PRIVATE_RUNTIME_NOFOLLOW,
  PRIVATE_RUNTIME_OWNER_BYTES,
  PRIVATE_RUNTIME_OWNER_FILE,
  PRIVATE_RUNTIME_OWNER_HEADER,
  PRIVATE_RUNTIME_OWNER_READ_BYTES,
  PRIVATE_RUNTIME_PREFIX,
  PRIVATE_RUNTIME_LEGACY_QUARANTINE_PATTERN,
  PRIVATE_RUNTIME_QUARANTINE_PATTERN,
  PRIVATE_RUNTIME_ROOT,
  PRIVATE_RUNTIME_SCAVENGE_MAX_ENTRIES,
  PRIVATE_RUNTIME_SCAVENGE_MAX_MS,
  PRIVATE_RUNTIME_SCAVENGE_MAX_WORK,
  capturePrivateRuntimeDirectoryOwnership,
  closePrivateRuntimeDescriptor,
  closePrivateRuntimeQuarantine,
  createCleanupBudget,
  hasCleanupBudget,
  isPrivateRuntimeDirectoryStats,
  isPrivateRuntimeLockStats,
  isPrivateRuntimeRootAttested,
  samePrivateRuntimeDirectoryOwnership,
  writePrivateRuntimeBytes,
} from "./private-runtime-shared.ts";

export function removePrivateRuntimeDirectory(
  directory: string,
  ownership: PrivateRuntimeDirectoryOwnership | PrivateRuntimeOwnership,
  ownerDescriptor: number | null,
  budget: CleanupBudget,
  existingQuarantine: PrivateRuntimeQuarantine | null,
  quarantineOwnerBytes: Uint8Array,
): CleanupResult {
  if (existingQuarantine !== null) {
    const payloadMoved = existingQuarantine.payloadMoved;
    const resumed = removeQuarantinedPrivateRuntime(
      ownership,
      ownerDescriptor,
      budget,
      existingQuarantine,
    );
    if (resumed.quarantine !== null || (resumed.removed && payloadMoved)) return resumed;
  }

  const sourceState = inspectPrivateRuntimeDirectory(directory, ownership, ownerDescriptor, budget);
  if (sourceState === "missing") return { removed: true, quarantine: null };
  if (sourceState === "invalid") return { removed: false, quarantine: null };

  const quarantine = createPrivateRuntimeQuarantine(
    quarantineOwnerBytes,
    isPrivateRuntimeOwnership(ownership),
  );
  if (quarantine === null) return { removed: false, quarantine: null };
  try {
    movePrivateRuntimeToQuarantine(directory, ownership, ownerDescriptor, quarantine, budget);
  } catch {
    if (!quarantine.payloadMoved) {
      return cleanupUnmovedQuarantine(quarantine, ownership, ownerDescriptor, budget);
    }
    return { removed: false, quarantine };
  }
  return removeQuarantinedPrivateRuntime(ownership, ownerDescriptor, budget, quarantine);
}

export function reclaimPrivateRuntimeQuarantine(
  directory: string,
  owner: PrivateRuntimeOwnership,
  ownerBytes: Uint8Array,
  budget: CleanupBudget,
): CleanupResult {
  const quarantine = openPrivateRuntimeQuarantine(directory, owner, ownerBytes, budget);
  if (quarantine === null) return { removed: false, quarantine: null };
  let ownerDescriptor: number | null = null;
  let ownership: PrivateRuntimeDirectoryOwnership | PrivateRuntimeOwnership = {
    directoryDevice: quarantine.parentOwnership.directoryDevice,
    directoryInode: quarantine.parentOwnership.directoryInode,
  };
  try {
    if (quarantine.payloadMoved) {
      if (pathExists(quarantine.ownerBackup, budget)) restorePayloadOwner(quarantine, budget);
      ownerDescriptor = openSync(
        join(quarantine.payload, PRIVATE_RUNTIME_OWNER_FILE),
        constants.O_RDWR | PRIVATE_RUNTIME_NOFOLLOW,
      );
      const payloadStats = lstatSync(quarantine.payload);
      const ownerStats = fstatSync(ownerDescriptor, { bigint: false });
      if (!isPrivateRuntimeDirectoryStats(payloadStats) || !isPrivateRuntimeLockStats(ownerStats))
        return { removed: false, quarantine: null };
      ownership = {
        directoryDevice: payloadStats.dev,
        directoryInode: payloadStats.ino,
        lockDevice: ownerStats.dev,
        lockInode: ownerStats.ino,
      };
    }
    const result = removeQuarantinedPrivateRuntime(ownership, ownerDescriptor, budget, quarantine);
    return result.removed ? result : { removed: false, quarantine: null };
  } finally {
    if (ownerDescriptor !== null) closePrivateRuntimeDescriptor(ownerDescriptor);
    closePrivateRuntimeQuarantine(quarantine);
  }
}

export function reclaimPrivateRuntimeOwnerlessQuarantine(
  directory: string,
  ownership: PrivateRuntimeDirectoryOwnership,
  budget: CleanupBudget,
): boolean {
  let descriptor: number | null = null;
  try {
    descriptor = openSync(
      directory,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const stats = fstatSync(descriptor, { bigint: false });
    if (!matchesPrivateRuntimeDirectoryStats(stats, ownership)) return false;
    const entries = readPrivateRuntimeDirectory(directory, budget);
    if (entries.length !== 0) return false;
    consumeCleanupBudget(budget);
    const finalStats = lstatSync(directory);
    if (!matchesPrivateRuntimeDirectoryStats(finalStats, ownership)) return false;

    // Node does not expose unlinkat(AT_REMOVEDIR). Move the attested entry
    // into a fresh private directory before removing it so a swap at the
    // final pathname can only move a foreign entry into quarantine; it can
    // never make rmdirSync delete that replacement.
    let stagingDirectory: string | null = null;
    let stagedDirectory: string | null = null;
    try {
      consumeCleanupBudget(budget);
      stagingDirectory = mkdtempSync(join(PRIVATE_RUNTIME_ROOT, ".sytui-ownerless-reclaim-"));
      stagedDirectory = join(stagingDirectory, "directory");
      consumeCleanupBudget(budget);
      renameSync(directory, stagedDirectory);
      consumeCleanupBudget(budget);
      const stagedStats = lstatSync(stagedDirectory);
      consumeCleanupBudget(budget);
      const descriptorStats = fstatSync(descriptor, { bigint: false });
      if (
        !matchesPrivateRuntimeDirectoryStats(stagedStats, ownership) ||
        !matchesPrivateRuntimeDirectoryStats(descriptorStats, ownership)
      )
        return false;
      consumeCleanupBudget(budget);
      rmdirSync(stagedDirectory);
      consumeCleanupBudget(budget);
      rmdirSync(stagingDirectory);
      stagingDirectory = null;
    } catch {
      return false;
    }
    return !pathExists(directory, budget);
  } catch {
    return false;
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
  }
}

export interface CleanupResult {
  readonly removed: boolean;
  readonly quarantine: PrivateRuntimeQuarantine | null;
}

type DirectoryInspection = "valid" | "missing" | "invalid";

function inspectPrivateRuntimeDirectory(
  directory: string,
  ownership: PrivateRuntimeDirectoryOwnership | PrivateRuntimeOwnership,
  ownerDescriptor: number | null,
  budget: CleanupBudget,
): DirectoryInspection {
  try {
    consumeCleanupBudget(budget);
    const stats = lstatSync(directory);
    if (!matchesPrivateRuntimeDirectoryStats(stats, ownership)) return "invalid";
    if (
      isPrivateRuntimeOwnership(ownership) &&
      !matchesPrivateRuntimeLock(directory, ownership, ownerDescriptor, budget)
    ) {
      return "invalid";
    }
    return "valid";
  } catch (cause: unknown) {
    return isErrno(cause, "ENOENT") ? "missing" : "invalid";
  }
}

function createPrivateRuntimeQuarantine(
  ownerBytes: Uint8Array,
  requireOwner: boolean,
): PrivateRuntimeQuarantine | null {
  let parent: string | null = null;
  let parentOwnership: PrivateRuntimeDirectoryOwnership | null = null;
  let parentDirectoryDescriptor: number | null = null;
  let parentLockDescriptor: number | null = null;
  let protectedParent: string | null = null;
  let trash: string | null = null;
  let trashOwnership: PrivateRuntimeDirectoryOwnership | null = null;
  try {
    if (!isPrivateRuntimeRootAttested()) throw new Error("private runtime root is not attested");
    const quarantinePid = privateRuntimeOwnerPid(ownerBytes);
    const quarantineStartToken = privateRuntimeOwnerStartToken(ownerBytes);
    if (quarantinePid === null || quarantineStartToken === null)
      throw new Error("private runtime quarantine owner is invalid");
    parent = mkdtempSync(
      join(
        PRIVATE_RUNTIME_ROOT,
        `${PRIVATE_RUNTIME_QUARANTINE_PREFIX}${String(quarantinePid)}-${quarantineStartToken}-`,
      ),
    );
    parentOwnership = capturePrivateRuntimeDirectoryOwnership(parent);
    if (parentOwnership === null) throw new Error("private runtime quarantine is invalid");
    parentDirectoryDescriptor = openSync(
      parent,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    protectedParent = protectedPrivateRuntimePath(parent, parentDirectoryDescriptor);
    parentLockDescriptor = openSync(
      join(protectedParent, PRIVATE_RUNTIME_OWNER_FILE),
      constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | PRIVATE_RUNTIME_NOFOLLOW,
      PRIVATE_RUNTIME_LOCK_MODE,
    );
    writePrivateRuntimeOwner(parentLockDescriptor, ownerBytes);
    const parentLockStats = fstatSync(parentLockDescriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(parentLockStats)) {
      throw new Error("private runtime quarantine ownership is invalid");
    }
    const finalParent = fstatSync(parentDirectoryDescriptor, { bigint: false });
    if (
      !isPrivateRuntimeDirectoryStats(finalParent) ||
      finalParent.dev !== parentOwnership.directoryDevice ||
      finalParent.ino !== parentOwnership.directoryInode
    ) {
      throw new Error("private runtime quarantine changed while it was created");
    }
    trash = join(protectedParent, PRIVATE_RUNTIME_TRASH_DIRECTORY);
    mkdirSync(trash, PRIVATE_RUNTIME_DIRECTORY_MODE);
    trashOwnership = capturePrivateRuntimeDirectoryOwnership(trash);
    if (trashOwnership === null) throw new Error("private runtime quarantine trash is invalid");
    const retainedDirectoryDescriptor = parentDirectoryDescriptor;
    const retainedDescriptor = parentLockDescriptor;
    if (retainedDirectoryDescriptor === null || retainedDescriptor === null)
      throw new Error("private runtime quarantine descriptors were not retained");
    parentLockDescriptor = null;
    parentDirectoryDescriptor = null;
    return {
      parent,
      parentOwnership: {
        directoryDevice: parentOwnership.directoryDevice,
        directoryInode: parentOwnership.directoryInode,
        lockDevice: parentLockStats.dev,
        lockInode: parentLockStats.ino,
      },
      parentDirectoryDescriptor: retainedDirectoryDescriptor,
      parentLockDescriptor: retainedDescriptor,
      parentOwnerBytes: Uint8Array.from(ownerBytes),
      payload: join(protectedParent, "payload"),
      trash,
      trashOwnership,
      ownerBackup: join(protectedParent, PRIVATE_RUNTIME_OWNER_BACKUP),
      trashEntries: new Map(),
      requireOwner,
      nextTrashEntry: 0,
      payloadMoved: false,
      payloadRemoved: false,
    };
  } catch {
    if (parent !== null && parentOwnership !== null && parentDirectoryDescriptor !== null) {
      cleanupFailedPrivateRuntimeQuarantine(
        parent,
        parentOwnership,
        parentDirectoryDescriptor,
        parentLockDescriptor,
        protectedParent,
        trash,
        trashOwnership,
      );
    }
    if (parentLockDescriptor !== null) closePrivateRuntimeDescriptor(parentLockDescriptor);
    if (parentDirectoryDescriptor !== null)
      closePrivateRuntimeDescriptor(parentDirectoryDescriptor);
    return null;
  }
}

function cleanupFailedPrivateRuntimeQuarantine(
  parent: string,
  parentOwnership: PrivateRuntimeDirectoryOwnership,
  parentDirectoryDescriptor: number,
  parentLockDescriptor: number | null,
  protectedParent: string | null,
  trash: string | null,
  trashOwnership: PrivateRuntimeDirectoryOwnership | null,
): void {
  const budget = createCleanupBudget(
    PRIVATE_RUNTIME_CLEANUP_MAX_WORK,
    PRIVATE_RUNTIME_CLEANUP_MAX_MS,
  );
  try {
    const parentStats = fstatSync(parentDirectoryDescriptor, { bigint: false });
    if (
      !isPrivateRuntimeDirectoryStats(parentStats) ||
      parentStats.dev !== parentOwnership.directoryDevice ||
      parentStats.ino !== parentOwnership.directoryInode
    )
      return;
    const parentPathStats = lstatSync(parent);
    if (!samePrivateRuntimeIdentity(parentPathStats, parentStats.dev, parentStats.ino)) return;
    if (parentLockDescriptor !== null && protectedParent !== null) {
      const lockStats = fstatSync(parentLockDescriptor, { bigint: false });
      const ownerPath = join(protectedParent, PRIVATE_RUNTIME_OWNER_FILE);
      const ownerStats = lstatSync(ownerPath);
      if (
        isPrivateRuntimeLockStats(lockStats) &&
        isPrivateRuntimeLockStats(ownerStats) &&
        samePrivateRuntimeIdentity(ownerStats, lockStats.dev, lockStats.ino)
      ) {
        unlinkSync(ownerPath);
      }
    }
    if (trash !== null && trashOwnership !== null) {
      if (matchesPrivateRuntimeDirectoryOwnership(trash, trashOwnership)) {
        if (isPrivateRuntimeDirectoryEmpty(trash, budget)) rmdirSync(trash);
      }
    }
    if (isPrivateRuntimeDirectoryEmpty(parent, budget)) {
      const finalParentStats = lstatSync(parent);
      if (samePrivateRuntimeIdentity(finalParentStats, parentStats.dev, parentStats.ino))
        rmdirSync(parent);
    }
  } catch {
    // Never remove an incompletely attested quarantine or one containing data.
  }
}

function protectedPrivateRuntimePath(parent: string, descriptor: number): string {
  if (process.platform !== "linux") return parent;
  const descriptorPath = `/proc/self/fd/${String(descriptor)}`;
  try {
    lstatSync(descriptorPath);
    return descriptorPath;
  } catch {
    return parent;
  }
}

function openPrivateRuntimeQuarantine(
  parent: string,
  owner: PrivateRuntimeOwnership,
  ownerBytes: Uint8Array,
  budget: CleanupBudget,
): PrivateRuntimeQuarantine | null {
  let parentDirectoryDescriptor: number | null = null;
  let parentLockDescriptor: number | null = null;
  try {
    parentDirectoryDescriptor = openSync(
      parent,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const parentStats = fstatSync(parentDirectoryDescriptor, { bigint: false });
    if (
      !isPrivateRuntimeDirectoryStats(parentStats) ||
      parentStats.dev !== owner.directoryDevice ||
      parentStats.ino !== owner.directoryInode
    )
      throw new Error("private runtime quarantine parent identity changed");
    const protectedParent = protectedPrivateRuntimePath(parent, parentDirectoryDescriptor);
    parentLockDescriptor = openSync(
      join(protectedParent, PRIVATE_RUNTIME_OWNER_FILE),
      constants.O_RDWR | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const parentLockStats = fstatSync(parentLockDescriptor, { bigint: false });
    if (
      !isPrivateRuntimeLockStats(parentLockStats) ||
      parentLockStats.dev !== owner.lockDevice ||
      parentLockStats.ino !== owner.lockInode
    )
      throw new Error("private runtime quarantine owner changed");
    const trash = join(protectedParent, PRIVATE_RUNTIME_TRASH_DIRECTORY);
    const trashOwnership = capturePrivateRuntimeDirectoryOwnership(trash);
    if (trashOwnership === null) throw new Error("private runtime quarantine trash is invalid");
    const payload = join(protectedParent, "payload");
    const payloadMoved = pathExists(payload, budget);
    const retainedDirectoryDescriptor = parentDirectoryDescriptor;
    const retainedLockDescriptor = parentLockDescriptor;
    if (retainedDirectoryDescriptor === null || retainedLockDescriptor === null)
      throw new Error("private runtime quarantine descriptors were not retained");
    parentDirectoryDescriptor = null;
    parentLockDescriptor = null;
    return {
      parent,
      parentOwnership: {
        directoryDevice: parentStats.dev,
        directoryInode: parentStats.ino,
        lockDevice: parentLockStats.dev,
        lockInode: parentLockStats.ino,
      },
      parentDirectoryDescriptor: retainedDirectoryDescriptor,
      parentLockDescriptor: retainedLockDescriptor,
      parentOwnerBytes: Uint8Array.from(ownerBytes),
      payload,
      trash,
      trashOwnership,
      ownerBackup: join(protectedParent, PRIVATE_RUNTIME_OWNER_BACKUP),
      trashEntries: new Map(),
      requireOwner: true,
      nextTrashEntry: 0,
      payloadMoved,
      payloadRemoved: !payloadMoved,
    };
  } catch {
    if (parentLockDescriptor !== null) closePrivateRuntimeDescriptor(parentLockDescriptor);
    if (parentDirectoryDescriptor !== null)
      closePrivateRuntimeDescriptor(parentDirectoryDescriptor);
    return null;
  }
}

function writePrivateRuntimeOwner(descriptor: number, bytes: Uint8Array): void {
  let offset = 0;
  while (offset < bytes.byteLength) {
    const written = requireWrite(descriptor, bytes, offset);
    if (!Number.isSafeInteger(written) || written <= 0)
      throw new Error("private owner write made no progress");
    offset += written;
  }
  fsyncSync(descriptor);
}

function requireWrite(descriptor: number, bytes: Uint8Array, offset: number): number {
  return writeSync(descriptor, bytes, offset, bytes.byteLength - offset);
}

function movePrivateRuntimeToQuarantine(
  directory: string,
  ownership: PrivateRuntimeDirectoryOwnership | PrivateRuntimeOwnership,
  ownerDescriptor: number | null,
  quarantine: PrivateRuntimeQuarantine,
  budget: CleanupBudget,
): void {
  consumeCleanupBudget(budget);
  if (!matchesPrivateRuntimeQuarantineParent(quarantine))
    throw new Error("private runtime quarantine parent changed");
  consumeCleanupBudget(budget);
  const sourceStats = lstatSync(directory);
  if (!matchesPrivateRuntimeDirectoryStats(sourceStats, ownership))
    throw new Error("private runtime directory changed before quarantine");
  if (
    isPrivateRuntimeOwnership(ownership) &&
    !matchesPrivateRuntimeLock(directory, ownership, ownerDescriptor, budget)
  )
    throw new Error("private runtime ownership changed before quarantine");
  if (pathExists(quarantine.payload, budget))
    throw new Error("private runtime quarantine is occupied");
  // macOS requires the source directory to be writable for rename. Change
  // it through an identity-checked descriptor before the path can be moved;
  // the subsequent rename itself is safe even if a caller swaps the path.
  chmodPrivateRuntimePath(
    directory,
    PRIVATE_RUNTIME_DIRECTORY_MODE,
    budget,
    sourceStats.dev,
    sourceStats.ino,
  );
  consumeCleanupBudget(budget);
  const writableSource = lstatSync(directory);
  if (!samePrivateRuntimeIdentity(writableSource, sourceStats.dev, sourceStats.ino))
    throw new Error("private runtime directory changed while preparing quarantine");
  consumeCleanupBudget(budget);
  renameSync(directory, quarantine.payload);
  quarantine.payloadMoved = true;
  consumeCleanupBudget(budget);
  const payloadStats = lstatSync(quarantine.payload);
  if (
    !payloadStats.isDirectory() ||
    !samePrivateRuntimeIdentity(payloadStats, sourceStats.dev, sourceStats.ino)
  )
    throw new Error("private runtime directory changed while entering quarantine");
  // The entry is now below a host-owned quarantine directory, so changing
  // its mode cannot follow a caller-controlled replacement path.
  chmodPrivateRuntimePath(
    quarantine.payload,
    PRIVATE_RUNTIME_DIRECTORY_MODE,
    budget,
    payloadStats.dev,
    payloadStats.ino,
  );
  consumeCleanupBudget(budget);
  const writableStats = lstatSync(quarantine.payload);
  if (!samePrivateRuntimeIdentity(writableStats, sourceStats.dev, sourceStats.ino))
    throw new Error("private runtime quarantine payload changed while preparing removal");
  consumeCleanupBudget(budget);
  if (!matchesPrivateRuntimeQuarantineParent(quarantine))
    throw new Error("private runtime quarantine parent changed while moving");
  if (
    inspectPrivateRuntimeDirectory(quarantine.payload, ownership, ownerDescriptor, budget) !==
    "valid"
  )
    throw new Error("private runtime quarantine payload changed");
}

function cleanupUnmovedQuarantine(
  quarantine: PrivateRuntimeQuarantine,
  ownership: PrivateRuntimeDirectoryOwnership | PrivateRuntimeOwnership,
  ownerDescriptor: number | null,
  budget: CleanupBudget,
): CleanupResult {
  const result = removeQuarantinedPrivateRuntime(ownership, ownerDescriptor, budget, quarantine);
  if (result.removed) {
    closePrivateRuntimeQuarantine(quarantine);
    return { removed: false, quarantine: null };
  }
  return result;
}

function removeQuarantinedPrivateRuntime(
  ownership: PrivateRuntimeDirectoryOwnership | PrivateRuntimeOwnership,
  ownerDescriptor: number | null,
  budget: CleanupBudget,
  quarantine: PrivateRuntimeQuarantine,
): CleanupResult {
  try {
    if (!matchesPrivateRuntimeQuarantineParent(quarantine)) {
      if (privateRuntimePathMissing(quarantine.parent, budget))
        return { removed: false, quarantine };
      restoreQuarantineOwner(quarantine, budget);
      if (!matchesPrivateRuntimeQuarantineParent(quarantine)) return { removed: false, quarantine };
    }
    const changedModes = new Map<string, PrivateRuntimeTrashEntry>();
    try {
      if (!quarantine.payloadRemoved) {
        if (!quarantine.payloadMoved) {
          if (pathExists(quarantine.payload, budget)) return { removed: false, quarantine };
          quarantine.payloadRemoved = true;
        }
      }
      if (!quarantine.payloadRemoved) {
        const payloadState = inspectPrivateRuntimeDirectory(
          quarantine.payload,
          ownership,
          ownerDescriptor,
          budget,
        );
        if (payloadState === "missing") quarantine.payloadRemoved = true;
        else if (payloadState !== "valid") return { removed: false, quarantine };
      }
      if (!quarantine.payloadRemoved) {
        removeKnownTrashEntries(quarantine, changedModes, budget);
        removeQuarantinedPayload(ownership, ownerDescriptor, quarantine, budget);
      }
      if (quarantine.payloadRemoved) removeKnownTrashEntries(quarantine, changedModes, budget);
    } catch (cause: unknown) {
      restorePrivateRuntimeModes(changedModes);
      throw cause;
    }
    if (!finishPrivateRuntimeQuarantine(quarantine, budget)) return { removed: false, quarantine };
    closePrivateRuntimeQuarantine(quarantine);
    return { removed: true, quarantine: null };
  } catch {
    return { removed: false, quarantine };
  }
}

function removeQuarantinedPayload(
  ownership: PrivateRuntimeDirectoryOwnership | PrivateRuntimeOwnership,
  ownerDescriptor: number | null,
  quarantine: PrivateRuntimeQuarantine,
  budget: CleanupBudget,
): void {
  const changedModes = new Map<string, PrivateRuntimeTrashEntry>();
  try {
    const payload = requirePrivateRuntimeDirectory(
      quarantine.payload,
      ownership,
      ownerDescriptor,
      budget,
    );
    rememberPrivateRuntimeDirectoryMode(changedModes, quarantine.payload, payload);
    chmodPrivateRuntimePath(
      quarantine.payload,
      PRIVATE_RUNTIME_DIRECTORY_MODE,
      budget,
      payload.dev,
      payload.ino,
    );
    removePrivateRuntimeTree(quarantine.payload, payload, quarantine, changedModes, budget);
    if (quarantine.requireOwner) {
      if (pathExists(quarantine.ownerBackup, budget)) {
        const entries = readPrivateRuntimeDirectory(quarantine.payload, budget);
        if (entries.length !== 0) throw new Error("private runtime payload was not emptied");
      } else {
        ensurePayloadOwnerIsOnlyEntry(quarantine, ownership, ownerDescriptor, budget);
      }
      movePayloadOwnerToBackup(quarantine, ownership, ownerDescriptor, budget);
    } else {
      const entries = readPrivateRuntimeDirectory(quarantine.payload, budget);
      if (entries.length !== 0) throw new Error("private runtime payload was not emptied");
    }
    consumeCleanupBudget(budget);
    rmdirSync(quarantine.payload);
    if (pathExists(quarantine.payload, budget))
      throw new Error("private runtime payload remained after removal");
    quarantine.payloadRemoved = true;
    if (quarantine.requireOwner) unlinkQuarantineOwnerBackup(quarantine, budget);
  } catch (cause: unknown) {
    if (!quarantine.payloadRemoved) restorePayloadOwner(quarantine, budget);
    restorePrivateRuntimeModes(changedModes);
    throw cause;
  }
}

function ensurePayloadOwnerIsOnlyEntry(
  quarantine: PrivateRuntimeQuarantine,
  ownership: PrivateRuntimeDirectoryOwnership | PrivateRuntimeOwnership,
  ownerDescriptor: number | null,
  budget: CleanupBudget,
): void {
  const entries = readPrivateRuntimeDirectory(quarantine.payload, budget);
  if (entries.length !== 1 || entries[0] !== PRIVATE_RUNTIME_OWNER_FILE)
    throw new Error("private runtime payload contains unexpected entries");
  if (isPrivateRuntimeOwnership(ownership)) {
    if (!matchesPrivateRuntimeLock(quarantine.payload, ownership, ownerDescriptor, budget))
      throw new Error("private runtime payload owner changed");
  } else {
    const ownerStats = lstatSync(join(quarantine.payload, PRIVATE_RUNTIME_OWNER_FILE));
    if (!isPrivateRuntimeLockStats(ownerStats))
      throw new Error("private runtime payload owner is invalid");
  }
}

function restorePayloadOwner(quarantine: PrivateRuntimeQuarantine, budget: CleanupBudget): void {
  try {
    if (!pathExists(quarantine.ownerBackup, budget) || !pathExists(quarantine.payload, budget))
      return;
    const ownerPath = join(quarantine.payload, PRIVATE_RUNTIME_OWNER_FILE);
    if (pathExists(ownerPath, budget)) return;
    consumeCleanupBudget(budget);
    renameSync(quarantine.ownerBackup, ownerPath);
  } catch {
    // Retain the backup in the protected quarantine for a later retry.
  }
}

function unlinkQuarantineOwnerBackup(
  quarantine: PrivateRuntimeQuarantine,
  budget: CleanupBudget,
): void {
  try {
    if (pathExists(quarantine.ownerBackup, budget)) {
      consumeCleanupBudget(budget);
      unlinkSync(quarantine.ownerBackup);
    }
  } catch {
    // A removed payload is safe to retain until the quarantine is retried.
  }
}

function finishPrivateRuntimeQuarantine(
  quarantine: PrivateRuntimeQuarantine,
  budget: CleanupBudget,
): boolean {
  try {
    if (privateRuntimePathMissing(quarantine.parent, budget)) return true;
    if (pathExists(quarantine.payload, budget)) return false;
    if (!privateRuntimeDirectoryEmptyOrMissing(quarantine.trash, budget)) return false;
    if (!privateRuntimePathMissing(quarantine.trash, budget)) {
      consumeCleanupBudget(budget);
      rmdirSync(quarantine.trash);
    }
    if (quarantine.requireOwner && pathExists(quarantine.ownerBackup, budget)) {
      unlinkQuarantineOwnerBackup(quarantine, budget);
      if (pathExists(quarantine.ownerBackup, budget)) return false;
    }
    if (!matchesPrivateRuntimeQuarantineOwner(quarantine)) return false;
    const parentPathStats = lstatSync(quarantine.parent);
    if (
      !samePrivateRuntimeIdentity(
        parentPathStats,
        quarantine.parentOwnership.directoryDevice,
        quarantine.parentOwnership.directoryInode,
      )
    )
      return false;
    consumeCleanupBudget(budget);
    unlinkSync(join(dirname(quarantine.payload), PRIVATE_RUNTIME_OWNER_FILE));
    consumeCleanupBudget(budget);
    const finalParentPathStats = lstatSync(quarantine.parent);
    if (
      !samePrivateRuntimeIdentity(
        finalParentPathStats,
        quarantine.parentOwnership.directoryDevice,
        quarantine.parentOwnership.directoryInode,
      )
    ) {
      restoreQuarantineOwner(quarantine, budget);
      return false;
    }
    rmdirSync(quarantine.parent);
    return !pathExists(quarantine.parent, budget);
  } catch {
    restoreQuarantineOwner(quarantine, budget);
    return false;
  }
}

function restoreQuarantineOwner(quarantine: PrivateRuntimeQuarantine, budget: CleanupBudget): void {
  let descriptor: number | null = null;
  try {
    if (
      !matchesPrivateRuntimeQuarantineParent(quarantine) &&
      !matchesPrivateRuntimeQuarantineDescriptors(quarantine)
    )
      return;
    const ownerPath = join(dirname(quarantine.payload), PRIVATE_RUNTIME_OWNER_FILE);
    if (pathExists(ownerPath, budget)) return;
    const parentPathStats = lstatSync(quarantine.parent);
    if (
      !samePrivateRuntimeIdentity(
        parentPathStats,
        quarantine.parentOwnership.directoryDevice,
        quarantine.parentOwnership.directoryInode,
      )
    )
      return;
    descriptor = openSync(
      ownerPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | PRIVATE_RUNTIME_NOFOLLOW,
      PRIVATE_RUNTIME_LOCK_MODE,
    );
    try {
      writePrivateRuntimeOwner(descriptor, quarantine.parentOwnerBytes);
      const stats = fstatSync(descriptor, { bigint: false });
      if (!isPrivateRuntimeLockStats(stats))
        throw new Error("private runtime owner restore is invalid");
      const finalParentPathStats = lstatSync(quarantine.parent);
      if (
        !samePrivateRuntimeIdentity(
          finalParentPathStats,
          quarantine.parentOwnership.directoryDevice,
          quarantine.parentOwnership.directoryInode,
        )
      )
        return;
      const previousDescriptor = quarantine.parentLockDescriptor;
      quarantine.parentOwnership = {
        ...quarantine.parentOwnership,
        lockDevice: stats.dev,
        lockInode: stats.ino,
      };
      quarantine.parentLockDescriptor = descriptor;
      descriptor = null;
      if (previousDescriptor !== null) closePrivateRuntimeDescriptor(previousDescriptor);
    } finally {
      if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
    }
  } catch {
    // Retain the quarantine if its ownership record cannot be restored.
  }
}
