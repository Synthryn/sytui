import {
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  unlinkSync,
  type Stats,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  PRIVATE_RUNTIME_DIRECTORY_MODE,
  PRIVATE_RUNTIME_LOCK_MODE,
  PRIVATE_RUNTIME_NOFOLLOW,
  PRIVATE_RUNTIME_OWNER_BACKUP,
  PRIVATE_RUNTIME_OWNER_FILE,
  PRIVATE_RUNTIME_QUARANTINE_PREFIX,
  PRIVATE_RUNTIME_ROOT,
  PRIVATE_RUNTIME_SOURCE_RECEIPT,
  PRIVATE_RUNTIME_SOURCE_RECEIPT_HEADER,
  PRIVATE_RUNTIME_TRASH_DIRECTORY,
  capturePrivateRuntimeDirectoryOwnership,
  closePrivateRuntimeDescriptor,
  consumeCleanupBudget,
  isErrno,
  isPrivateRuntimeDirectoryStats,
  isPrivateRuntimeLockStats,
  matchesPrivateRuntimeQuarantineDescriptors,
  matchesPrivateRuntimeQuarantineOwner,
  matchesPrivateRuntimeQuarantineParent,
  matchesPrivateRuntimeRoot,
  openPrivateRuntimeRoot,
  privateRuntimeOwnerPid,
  privateRuntimeOwnerStartToken,
  privateRuntimePathExists as pathExists,
  samePrivateRuntimeIdentity,
  writePrivateRuntimeBytes,
  type CleanupBudget,
  type PrivateRuntimeDirectoryOwnership,
  type PrivateRuntimeOwnership,
  type PrivateRuntimeQuarantine,
  type PrivateRuntimeSourceIdentity,
} from "./private-runtime-shared.ts";
import {
  cleanupFailedPrivateRuntimeQuarantine,
  reclaimPrivateRuntimeRemovalStages,
  removePrivateRuntimeDirectoryEntry,
} from "./private-runtime-staging.ts";
import {
  privateRuntimeDirectoryEmptyOrMissing,
  privateRuntimePathMissing,
} from "./private-runtime-tree.ts";
import { decodeUtf8, encodeUtf8 } from "./trusted-bytes.ts";

export function createPrivateRuntimeQuarantine(
  ownerBytes: Uint8Array,
  requireOwner: boolean,
): PrivateRuntimeQuarantine | null {
  let parent: string | null = null;
  let rootDescriptor: number | null = null;
  let parentOwnership: PrivateRuntimeDirectoryOwnership | null = null;
  let parentDirectoryDescriptor: number | null = null;
  let parentLockDescriptor: number | null = null;
  let protectedParent: string | null = null;
  let trash: string | null = null;
  let trashOwnership: PrivateRuntimeDirectoryOwnership | null = null;
  try {
    const root = openPrivateRuntimeRoot();
    if (root === null) throw new Error("private runtime root is not attested");
    rootDescriptor = root.descriptor;
    const rootPath = privateRuntimeDescriptorPath(rootDescriptor);
    if (rootPath === null) throw new Error("private runtime root descriptor is unavailable");
    const quarantinePid = privateRuntimeOwnerPid(ownerBytes);
    const quarantineStartToken = privateRuntimeOwnerStartToken(ownerBytes);
    if (quarantinePid === null || quarantineStartToken === null)
      throw new Error("private runtime quarantine owner is invalid");
    parent = mkdtempSync(
      join(
        rootPath,
        `${PRIVATE_RUNTIME_QUARANTINE_PREFIX}${String(quarantinePid)}-${quarantineStartToken}-`,
      ),
    );
    if (!matchesPrivateRuntimeRoot(rootDescriptor, root.identity))
      throw new Error("private runtime root changed while quarantine was created");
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
    writePrivateRuntimeBytes(parentLockDescriptor, ownerBytes);
    const parentLockStats = fstatSync(parentLockDescriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(parentLockStats))
      throw new Error("private runtime quarantine ownership is invalid");
    const finalParent = fstatSync(parentDirectoryDescriptor, { bigint: false });
    if (
      !isPrivateRuntimeDirectoryStats(finalParent) ||
      finalParent.dev !== parentOwnership.directoryDevice ||
      finalParent.ino !== parentOwnership.directoryInode
    )
      throw new Error("private runtime quarantine changed while it was created");
    trash = join(protectedParent, PRIVATE_RUNTIME_TRASH_DIRECTORY);
    mkdirSync(trash, PRIVATE_RUNTIME_DIRECTORY_MODE);
    trashOwnership = capturePrivateRuntimeDirectoryOwnership(trash);
    if (trashOwnership === null) throw new Error("private runtime quarantine trash is invalid");
    const retainedDirectoryDescriptor = parentDirectoryDescriptor;
    const retainedDescriptor = parentLockDescriptor;
    if (retainedDirectoryDescriptor === null || retainedDescriptor === null)
      throw new Error("private runtime quarantine descriptors were not retained");
    if (!matchesPrivateRuntimeRoot(rootDescriptor, root.identity))
      throw new Error("private runtime root changed while quarantine was finalized");
    parentLockDescriptor = null;
    parentDirectoryDescriptor = null;
    closePrivateRuntimeDescriptor(rootDescriptor);
    rootDescriptor = null;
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
      sourceIdentity: undefined,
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
    if (rootDescriptor !== null) closePrivateRuntimeDescriptor(rootDescriptor);
    return null;
  }
}

export function openPrivateRuntimeQuarantine(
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
    let trashOwnership = capturePrivateRuntimeDirectoryOwnership(trash);
    if (trashOwnership === null) {
      // A completed payload cleanup can leave the quarantine owner behind if
      // the final parent removal ran out of budget. Recreate the attested
      // empty trash directory so the quarantine remains resumable.
      if (pathExists(trash, budget)) throw new Error("private runtime quarantine trash changed");
      consumeCleanupBudget(budget);
      mkdirSync(trash, PRIVATE_RUNTIME_DIRECTORY_MODE);
      trashOwnership = capturePrivateRuntimeDirectoryOwnership(trash);
      if (trashOwnership === null) throw new Error("private runtime quarantine trash is invalid");
    }
    const payload = join(protectedParent, "payload");
    const payloadMoved = pathExists(payload, budget);
    const sourceIdentity = readPrivateRuntimeSourceIdentity(protectedParent, payloadMoved, budget);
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
      sourceIdentity: sourceIdentity ?? undefined,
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

function privateRuntimeDescriptorPath(descriptor: number): string | null {
  if (process.platform !== "linux") return PRIVATE_RUNTIME_ROOT;
  const descriptorPath = `/proc/self/fd/${String(descriptor)}`;
  try {
    lstatSync(descriptorPath);
    return descriptorPath;
  } catch {
    return null;
  }
}

const PRIVATE_RUNTIME_SOURCE_RECEIPT_BYTES = 256;
const PRIVATE_RUNTIME_SOURCE_RECEIPT_PATTERN = new RegExp(
  `^${PRIVATE_RUNTIME_SOURCE_RECEIPT_HEADER}\\ndirectory-dev=(\\d+)\\ndirectory-ino=(\\d+)\\nlock-dev=(none|\\d+)\\nlock-ino=(none|\\d+)\\n$`,
  "u",
);

export function writePrivateRuntimeSourceReceipt(
  quarantine: PrivateRuntimeQuarantine,
  identity: PrivateRuntimeSourceIdentity,
  budget: CleanupBudget,
): void {
  const parent = dirname(quarantine.payload);
  const path = join(parent, PRIVATE_RUNTIME_SOURCE_RECEIPT);
  if (pathExists(path, budget)) {
    const existing = readPrivateRuntimeSourceIdentity(parent, true, budget);
    if (existing === null || !samePrivateRuntimeSourceIdentity(existing, identity))
      throw new Error("private runtime source receipt changed");
    return;
  }
  if (!matchesPrivateRuntimeQuarantineParent(quarantine))
    throw new Error("private runtime quarantine parent changed before source receipt");
  consumeCleanupBudget(budget);
  const descriptor = openSync(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | PRIVATE_RUNTIME_NOFOLLOW,
    PRIVATE_RUNTIME_LOCK_MODE,
  );
  try {
    const lockDevice = identity.lockDevice === null ? "none" : String(identity.lockDevice);
    const lockInode = identity.lockInode === null ? "none" : String(identity.lockInode);
    writePrivateRuntimeBytes(
      descriptor,
      encodeUtf8(
        `${PRIVATE_RUNTIME_SOURCE_RECEIPT_HEADER}\ndirectory-dev=${String(identity.directoryDevice)}\ndirectory-ino=${String(identity.directoryInode)}\nlock-dev=${lockDevice}\nlock-ino=${lockInode}\n`,
      ),
    );
  } finally {
    closePrivateRuntimeDescriptor(descriptor);
  }
  if (quarantine.parentDirectoryDescriptor === null)
    throw new Error("private runtime quarantine descriptor is closed");
  consumeCleanupBudget(budget);
  fsyncSync(quarantine.parentDirectoryDescriptor);
}

function readPrivateRuntimeSourceIdentity(
  parent: string,
  required: boolean,
  budget: CleanupBudget,
): PrivateRuntimeSourceIdentity | null {
  const path = join(parent, PRIVATE_RUNTIME_SOURCE_RECEIPT);
  let descriptor: number | null = null;
  try {
    consumeCleanupBudget(budget);
    descriptor = openSync(path, constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW);
    const stats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(stats) || stats.nlink !== 1) return null;
    const bytes = new Uint8Array(PRIVATE_RUNTIME_SOURCE_RECEIPT_BYTES);
    const length = readSync(descriptor, bytes, 0, bytes.byteLength, 0);
    if (length <= 0 || length >= bytes.byteLength) return null;
    const match = PRIVATE_RUNTIME_SOURCE_RECEIPT_PATTERN.exec(
      decodeUtf8(bytes.subarray(0, length)),
    );
    if (
      match?.[1] === undefined ||
      match[2] === undefined ||
      match[3] === undefined ||
      match[4] === undefined
    )
      return null;
    const directoryDevice = Number(match[1]);
    const directoryInode = Number(match[2]);
    const lockDevice = match[3] === "none" ? null : Number(match[3]);
    const lockInode = match[4] === "none" ? null : Number(match[4]);
    if (
      !Number.isSafeInteger(directoryDevice) ||
      !Number.isSafeInteger(directoryInode) ||
      (lockDevice !== null && !Number.isSafeInteger(lockDevice)) ||
      (lockInode !== null && !Number.isSafeInteger(lockInode)) ||
      (lockDevice === null) !== (lockInode === null)
    )
      return null;
    return { directoryDevice, directoryInode, lockDevice, lockInode };
  } catch (cause: unknown) {
    if (!required && isErrno(cause, "ENOENT")) return null;
    return null;
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
  }
}

function samePrivateRuntimeSourceIdentity(
  first: PrivateRuntimeSourceIdentity,
  second: PrivateRuntimeSourceIdentity,
): boolean {
  return (
    first.directoryDevice === second.directoryDevice &&
    first.directoryInode === second.directoryInode &&
    first.lockDevice === second.lockDevice &&
    first.lockInode === second.lockInode
  );
}

export function matchesPrivateRuntimeSourceDirectory(
  stats: Pick<Stats, "dev" | "ino">,
  identity: PrivateRuntimeSourceIdentity,
): boolean {
  return stats.dev === identity.directoryDevice && stats.ino === identity.directoryInode;
}

export function matchesPrivateRuntimeSourceIdentity(
  path: string,
  identity: PrivateRuntimeSourceIdentity,
  quarantine: PrivateRuntimeQuarantine,
  budget: CleanupBudget,
): boolean {
  try {
    consumeCleanupBudget(budget);
    const stats = lstatSync(path);
    if (
      !isPrivateRuntimeDirectoryStats(stats) ||
      !matchesPrivateRuntimeSourceDirectory(stats, identity)
    )
      return false;
    if (identity.lockDevice === null || identity.lockInode === null) return true;
    const ownerPath = join(path, PRIVATE_RUNTIME_OWNER_FILE);
    const ownerCandidates = [ownerPath, quarantine.ownerBackup];
    for (const candidate of ownerCandidates) {
      try {
        consumeCleanupBudget(budget);
        const ownerStats = lstatSync(candidate);
        return (
          isPrivateRuntimeLockStats(ownerStats) &&
          ownerStats.dev === identity.lockDevice &&
          ownerStats.ino === identity.lockInode
        );
      } catch (cause: unknown) {
        if (!isErrno(cause, "ENOENT")) return false;
      }
    }
    return false;
  } catch {
    return false;
  }
}

function removePrivateRuntimeSourceReceipt(
  quarantine: PrivateRuntimeQuarantine,
  budget: CleanupBudget,
): boolean {
  const parent = dirname(quarantine.payload);
  const path = join(parent, PRIVATE_RUNTIME_SOURCE_RECEIPT);
  if (!pathExists(path, budget)) return true;
  const identity = quarantine.sourceIdentity;
  if (identity === undefined) return false;
  const receipt = readPrivateRuntimeSourceIdentity(parent, true, budget);
  if (receipt === null || !samePrivateRuntimeSourceIdentity(receipt, identity)) return false;
  try {
    consumeCleanupBudget(budget);
    unlinkSync(path);
    if (quarantine.parentDirectoryDescriptor === null) return false;
    consumeCleanupBudget(budget);
    fsyncSync(quarantine.parentDirectoryDescriptor);
    return !pathExists(path, budget);
  } catch {
    return false;
  }
}

export function finishPrivateRuntimeQuarantine(
  quarantine: PrivateRuntimeQuarantine,
  budget: CleanupBudget,
): boolean {
  let rootDescriptor: number | null = null;
  try {
    const root = openPrivateRuntimeRoot();
    if (root === null) return false;
    rootDescriptor = root.descriptor;
    if (!matchesPrivateRuntimeRoot(rootDescriptor, root.identity)) return false;
    if (privateRuntimePathMissing(quarantine.parent, budget)) return true;
    if (quarantine.parentDirectoryDescriptor !== null)
      reclaimPrivateRuntimeRemovalStages(
        quarantine.parentDirectoryDescriptor,
        quarantine.parent,
        budget,
      );
    if (pathExists(quarantine.payload, budget)) return false;
    if (!privateRuntimeDirectoryEmptyOrMissing(quarantine.trash, budget)) return false;
    if (!privateRuntimePathMissing(quarantine.trash, budget)) {
      if (
        quarantine.parentDirectoryDescriptor === null ||
        !removePrivateRuntimeDirectoryEntry(
          quarantine.parentDirectoryDescriptor,
          basename(quarantine.trash),
          quarantine.trashOwnership,
          budget,
          quarantine.trash,
        )
      )
        return false;
    }
    if (quarantine.requireOwner && pathExists(quarantine.ownerBackup, budget)) {
      unlinkQuarantineOwnerBackup(quarantine, budget);
      if (pathExists(quarantine.ownerBackup, budget)) return false;
    }
    if (!removePrivateRuntimeSourceReceipt(quarantine, budget)) return false;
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
    if (
      !removePrivateRuntimeDirectoryEntry(
        rootDescriptor,
        basename(quarantine.parent),
        quarantine.parentOwnership,
        budget,
        quarantine.parent,
        quarantine.parentLockDescriptor,
      )
    ) {
      restoreQuarantineOwner(quarantine, budget);
      return false;
    }
    return true;
  } catch {
    restoreQuarantineOwner(quarantine, budget);
    return false;
  } finally {
    if (rootDescriptor !== null) closePrivateRuntimeDescriptor(rootDescriptor);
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

export function restoreQuarantineOwner(
  quarantine: PrivateRuntimeQuarantine,
  budget: CleanupBudget,
): void {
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
      writePrivateRuntimeBytes(descriptor, quarantine.parentOwnerBytes);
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
