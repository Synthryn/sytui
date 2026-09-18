import {
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readSync,
  unlinkSync,
  type Stats,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import {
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
  isPrivateRuntimeLockLinkStats,
  isPrivateRuntimeLockStats,
  matchesPrivateRuntimeDirectoryOwnership,
  matchesPrivateRuntimeDirectoryStats,
  matchesPrivateRuntimeQuarantineOwner,
  matchesPrivateRuntimeQuarantineDescriptors,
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
  type PrivateRuntimeTrashState,
} from "./private-runtime-shared.ts";
import {
  createPrivateRuntimeTrashReceipt,
  ensurePrivateRuntimeTrashReceipt,
  readPrivateRuntimeTrashReceipt,
  removePrivateRuntimeTrashReceipt,
} from "./private-runtime-quarantine-receipt.ts";
import {
  createPrivateRuntimeTrash,
  removeOrphanedInitializingTrash,
  resolvePrivateRuntimeTrashPath,
  retirePreReceiptPrivateRuntimeTrash,
} from "./private-runtime-quarantine-trash.ts";
import {
  cleanupFailedPrivateRuntimeQuarantine,
  reclaimPrivateRuntimeRemovalStages,
  removePrivateRuntimeDirectoryEntryAttested,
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
    // /proc/self/fd paths expire with rootDescriptor; retain the canonical parent path.
    const stableParent = join(PRIVATE_RUNTIME_ROOT, basename(parent));
    parentOwnership = capturePrivateRuntimeDirectoryOwnership(parent);
    if (parentOwnership === null) throw new Error("private runtime quarantine is invalid");
    parentDirectoryDescriptor = openSync(
      parent,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    protectedParent = protectedPrivateRuntimePath(parent, parentDirectoryDescriptor);
    if (protectedParent === null)
      throw new Error("private runtime quarantine parent descriptor is unavailable");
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
    const initializedTrash = createPrivateRuntimeTrash(
      protectedParent,
      parentDirectoryDescriptor,
      null,
    );
    trash = initializedTrash.path;
    trashOwnership = initializedTrash.ownership;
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
      parent: stableParent,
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
      payloadDescriptor: null,
      trash,
      trashState: { kind: "present", ownership: trashOwnership },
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
    if (protectedParent === null)
      throw new Error("private runtime quarantine parent descriptor is unavailable");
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
    const payload = join(protectedParent, "payload");
    const payloadMoved = pathExists(payload, budget);
    const canonicalTrash = join(protectedParent, PRIVATE_RUNTIME_TRASH_DIRECTORY);
    let trash = canonicalTrash;
    const recordedTrashState = readPrivateRuntimeTrashReceipt(
      protectedParent,
      parentDirectoryDescriptor,
      budget,
    );
    if (recordedTrashState === "invalid")
      throw new Error("private runtime quarantine trash receipt changed");
    let trashState: PrivateRuntimeTrashState;
    if (recordedTrashState !== "missing") {
      trashState = recordedTrashState;
      if (trashState.kind === "present")
        trash = resolvePrivateRuntimeTrashPath(protectedParent, canonicalTrash, trashState, budget);
    } else {
      if (!retirePreReceiptPrivateRuntimeTrash(parentDirectoryDescriptor, canonicalTrash, budget))
        throw new Error("private runtime quarantine trash receipt is missing");
      if (!removeOrphanedInitializingTrash(protectedParent, parentDirectoryDescriptor, budget))
        throw new Error("private runtime quarantine trash initialization changed");
      if (payloadMoved) {
        const initializedTrash = createPrivateRuntimeTrash(
          protectedParent,
          parentDirectoryDescriptor,
          budget,
        );
        trash = initializedTrash.path;
        trashState = { kind: "present", ownership: initializedTrash.ownership };
      } else {
        trashState = { kind: "absent" };
        createPrivateRuntimeTrashReceipt(
          protectedParent,
          parentDirectoryDescriptor,
          trashState,
          budget,
        );
      }
    }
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
      payloadDescriptor: null,
      trash,
      trashState,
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

function protectedPrivateRuntimePath(parent: string, descriptor: number): string | null {
  if (process.platform !== "linux") return parent;
  const descriptorPath = `/proc/self/fd/${String(descriptor)}`;
  try {
    lstatSync(descriptorPath);
    return descriptorPath;
  } catch {
    return null;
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

export function retainPrivateRuntimePayloadDescriptor(
  quarantine: PrivateRuntimeQuarantine,
  identity: PrivateRuntimeSourceIdentity,
  budget: CleanupBudget,
): void {
  if (quarantine.payloadDescriptor !== null) {
    const current = fstatSync(quarantine.payloadDescriptor, { bigint: false });
    if (
      !isPrivateRuntimeDirectoryStats(current) ||
      !matchesPrivateRuntimeSourceDirectory(current, identity)
    )
      throw new Error("private runtime payload descriptor changed");
    if (process.platform !== "linux") {
      const pathStats = lstatSync(quarantine.payload);
      if (!matchesPrivateRuntimeSourceDirectory(pathStats, identity))
        throw new Error("private runtime payload path changed");
    }
    return;
  }
  if (quarantine.parentDirectoryDescriptor === null) return;
  const payloadPath =
    process.platform === "linux"
      ? `/proc/self/fd/${String(quarantine.parentDirectoryDescriptor)}/payload`
      : quarantine.payload;
  consumeCleanupBudget(budget);
  const descriptor = openSync(
    payloadPath,
    constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
  );
  try {
    const current = fstatSync(descriptor, { bigint: false });
    if (
      !isPrivateRuntimeDirectoryStats(current) ||
      !matchesPrivateRuntimeSourceDirectory(current, identity)
    )
      throw new Error("private runtime payload descriptor changed");
    quarantine.payloadDescriptor = descriptor;
  } catch (cause: unknown) {
    closePrivateRuntimeDescriptor(descriptor);
    throw cause;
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
  const parent = quarantineParentPath(quarantine);
  if (parent === null) throw new Error("private runtime quarantine parent authority unavailable");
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
  const payloadDescriptor = quarantine.payloadDescriptor;
  try {
    consumeCleanupBudget(budget);
    const stats =
      payloadDescriptor === null
        ? process.platform === "linux"
          ? null
          : lstatSync(path)
        : fstatSync(payloadDescriptor, { bigint: false });
    if (stats === null) return false;
    if (
      !isPrivateRuntimeDirectoryStats(stats) ||
      !matchesPrivateRuntimeSourceDirectory(stats, identity)
    )
      return false;
    if (identity.lockDevice === null || identity.lockInode === null) return true;
    const ownerPath =
      payloadDescriptor === null
        ? process.platform === "linux"
          ? null
          : join(path, PRIVATE_RUNTIME_OWNER_FILE)
        : process.platform === "linux"
          ? `/proc/self/fd/${String(payloadDescriptor)}/${PRIVATE_RUNTIME_OWNER_FILE}`
          : join(path, PRIVATE_RUNTIME_OWNER_FILE);
    const backupPath = quarantineOwnerBackupPath(quarantine);
    if (ownerPath === null || backupPath === null) return false;
    const ownerCandidates = [ownerPath, backupPath];
    for (const candidate of ownerCandidates) {
      try {
        consumeCleanupBudget(budget);
        const ownerStats = lstatSync(candidate);
        return (
          (isPrivateRuntimeLockStats(ownerStats) || isPrivateRuntimeLockLinkStats(ownerStats, 2)) &&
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
  const parent = quarantineParentPath(quarantine);
  if (parent === null) return false;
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

function finishPrivateRuntimeTrash(
  quarantine: PrivateRuntimeQuarantine,
  budget: CleanupBudget,
): boolean {
  const state = quarantine.trashState;
  if (state.kind === "absent") return privateRuntimePathMissing(quarantine.trash, budget);
  if (privateRuntimePathMissing(quarantine.trash, budget)) return true;
  if (
    !matchesPrivateRuntimeDirectoryOwnership(quarantine.trash, state.ownership) ||
    !privateRuntimeDirectoryEmptyOrMissing(quarantine.trash, budget)
  )
    return false;
  return (
    quarantine.parentDirectoryDescriptor !== null &&
    removePrivateRuntimeDirectoryEntryAttested(
      quarantine.parentDirectoryDescriptor,
      basename(quarantine.trash),
      state.ownership,
      budget,
      quarantine.trash,
    )
  );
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
    if (!ensurePrivateRuntimeTrashReceipt(quarantine, budget)) return false;
    if (!finishPrivateRuntimeTrash(quarantine, budget)) return false;
    const backupPath = quarantineOwnerBackupPath(quarantine);
    if (quarantine.requireOwner && backupPath === null) return false;
    if (quarantine.requireOwner && backupPath !== null && pathExists(backupPath, budget)) {
      if (!unlinkQuarantineOwnerBackup(quarantine, budget)) return false;
    }
    if (!removePrivateRuntimeSourceReceipt(quarantine, budget)) return false;
    if (!removePrivateRuntimeTrashReceipt(quarantine, budget)) return false;
    if (!matchesPrivateRuntimeQuarantineOwner(quarantine)) return false;
    if (quarantine.parentDirectoryDescriptor === null) return false;
    const parentDescriptorStats = fstatSync(quarantine.parentDirectoryDescriptor, {
      bigint: false,
    });
    if (
      !isPrivateRuntimeDirectoryStats(parentDescriptorStats) ||
      !samePrivateRuntimeIdentity(
        parentDescriptorStats,
        quarantine.parentOwnership.directoryDevice,
        quarantine.parentOwnership.directoryInode,
      )
    )
      return false;
    consumeCleanupBudget(budget);
    const ownerPath = quarantineParentEntryPath(quarantine, PRIVATE_RUNTIME_OWNER_FILE);
    if (ownerPath === null) return false;
    consumeCleanupBudget(budget);
    unlinkSync(ownerPath);
    if (quarantine.parentDirectoryDescriptor !== null) {
      consumeCleanupBudget(budget);
      fsyncSync(quarantine.parentDirectoryDescriptor);
    }
    consumeCleanupBudget(budget);
    if (
      !removePrivateRuntimeDirectoryEntryAttested(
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

function quarantineParentEntryPath(
  quarantine: PrivateRuntimeQuarantine,
  name: string,
): string | null {
  const parent = quarantineParentPath(quarantine);
  return parent === null ? null : join(parent, name);
}

function quarantineParentPath(quarantine: PrivateRuntimeQuarantine): string | null {
  if (process.platform === "linux") {
    return quarantine.parentDirectoryDescriptor === null
      ? null
      : `/proc/self/fd/${String(quarantine.parentDirectoryDescriptor)}`;
  }
  return dirname(quarantine.payload);
}

function quarantineOwnerBackupPath(quarantine: PrivateRuntimeQuarantine): string | null {
  if (process.platform === "linux") {
    return quarantine.parentDirectoryDescriptor === null
      ? null
      : `/proc/self/fd/${String(quarantine.parentDirectoryDescriptor)}/${PRIVATE_RUNTIME_OWNER_BACKUP}`;
  }
  return quarantine.ownerBackup;
}

function unlinkQuarantineOwnerBackup(
  quarantine: PrivateRuntimeQuarantine,
  budget: CleanupBudget,
): boolean {
  let descriptor: number | null = null;
  try {
    const backupPath = quarantineOwnerBackupPath(quarantine);
    if (backupPath === null) return false;
    if (!pathExists(backupPath, budget)) return true;
    consumeCleanupBudget(budget);
    descriptor = openSync(backupPath, constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW);
    const stats = fstatSync(descriptor, { bigint: false });
    const sourceIdentity = quarantine.sourceIdentity;
    if (
      (!isPrivateRuntimeLockStats(stats) && !isPrivateRuntimeLockLinkStats(stats, 2)) ||
      sourceIdentity === undefined ||
      sourceIdentity.lockDevice === null ||
      sourceIdentity.lockInode === null ||
      stats.dev !== sourceIdentity.lockDevice ||
      stats.ino !== sourceIdentity.lockInode
    )
      return false;
    consumeCleanupBudget(budget);
    unlinkSync(backupPath);
    const removedStats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(removedStats, true) || removedStats.nlink !== 0) return false;
    if (quarantine.parentDirectoryDescriptor !== null) {
      consumeCleanupBudget(budget);
      fsyncSync(quarantine.parentDirectoryDescriptor);
    }
    return !pathExists(backupPath, budget);
  } catch {
    // A removed payload is safe to retain until the quarantine is retried.
    return false;
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
  }
}

export function restoreQuarantineOwner(
  quarantine: PrivateRuntimeQuarantine,
  budget: CleanupBudget,
): void {
  const parentDirectoryDescriptor = quarantine.parentDirectoryDescriptor;
  if (parentDirectoryDescriptor === null) return;
  let descriptor: number | null = null;
  try {
    if (!matchesPrivateRuntimeQuarantineDescriptors(quarantine)) return;
    const parentStats = fstatSync(parentDirectoryDescriptor, { bigint: false });
    if (
      !isPrivateRuntimeDirectoryStats(parentStats) ||
      parentStats.nlink === 0 ||
      parentStats.dev !== quarantine.parentOwnership.directoryDevice ||
      parentStats.ino !== quarantine.parentOwnership.directoryInode
    )
      return;
    const ownerPath = quarantineParentEntryPath(quarantine, PRIVATE_RUNTIME_OWNER_FILE);
    if (ownerPath === null) return;
    try {
      consumeCleanupBudget(budget);
      descriptor = openSync(ownerPath, constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW);
      const existingStats = fstatSync(descriptor, { bigint: false });
      if (!isPrivateRuntimeLockStats(existingStats)) return;
      if (!matchesOwnerBytes(descriptor, quarantine.parentOwnerBytes)) return;
      consumeCleanupBudget(budget);
      fsyncSync(parentDirectoryDescriptor);
      adoptQuarantineOwnerDescriptor(quarantine, descriptor, existingStats);
      descriptor = null;
      return;
    } catch (cause: unknown) {
      if (!isErrno(cause, "ENOENT")) return;
    } finally {
      if (descriptor !== null) {
        closePrivateRuntimeDescriptor(descriptor);
        descriptor = null;
      }
    }
    consumeCleanupBudget(budget);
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
      if (
        !matchesPrivateRuntimeQuarantineDescriptors(quarantine) ||
        !matchesPrivateRuntimeDirectoryStats(
          fstatSync(parentDirectoryDescriptor, { bigint: false }),
          quarantine.parentOwnership,
        ) ||
        !matchesOwnerBytes(descriptor, quarantine.parentOwnerBytes)
      )
        return;
      const finalOwnerDescriptor = openSync(
        ownerPath,
        constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW,
      );
      const finalOwnerStats = fstatSync(finalOwnerDescriptor, { bigint: false });
      if (
        !isPrivateRuntimeLockStats(finalOwnerStats) ||
        finalOwnerStats.dev !== stats.dev ||
        finalOwnerStats.ino !== stats.ino ||
        !matchesOwnerBytes(finalOwnerDescriptor, quarantine.parentOwnerBytes)
      ) {
        closePrivateRuntimeDescriptor(finalOwnerDescriptor);
        return;
      }
      closePrivateRuntimeDescriptor(finalOwnerDescriptor);
      consumeCleanupBudget(budget);
      fsyncSync(parentDirectoryDescriptor);
      adoptQuarantineOwnerDescriptor(quarantine, descriptor, stats);
      descriptor = null;
    } finally {
      if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
    }
  } catch {
    // Retain the quarantine if its ownership record cannot be restored.
  }
}

function adoptQuarantineOwnerDescriptor(
  quarantine: PrivateRuntimeQuarantine,
  descriptor: number,
  stats: Stats,
): void {
  const previousDescriptor = quarantine.parentLockDescriptor;
  quarantine.parentOwnership = {
    ...quarantine.parentOwnership,
    lockDevice: stats.dev,
    lockInode: stats.ino,
  };
  quarantine.parentLockDescriptor = descriptor;
  if (previousDescriptor !== null && previousDescriptor !== descriptor)
    closePrivateRuntimeDescriptor(previousDescriptor);
}

function matchesOwnerBytes(descriptor: number, expected: Uint8Array): boolean {
  const bytes = new Uint8Array(expected.byteLength);
  const length = readSync(descriptor, bytes, 0, bytes.byteLength, 0);
  if (length !== expected.byteLength) return false;
  for (let index = 0; index < expected.byteLength; index += 1) {
    if (bytes[index] !== expected[index]) return false;
  }
  return true;
}
