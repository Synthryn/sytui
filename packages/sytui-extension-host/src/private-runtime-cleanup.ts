import {
  constants,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  readSync,
  unlinkSync,
  type Stats,
} from "node:fs";
import { basename, join } from "node:path";
import {
  PRIVATE_RUNTIME_DIRECTORY_MODE,
  PRIVATE_RUNTIME_NOFOLLOW,
  PRIVATE_RUNTIME_OWNER_BACKUP,
  PRIVATE_RUNTIME_OWNER_FILE,
  closePrivateRuntimeDescriptor,
  closePrivateRuntimeQuarantine,
  consumeCleanupBudget,
  isPrivateRuntimeDirectoryStats,
  isPrivateRuntimeLockLinkStats,
  isPrivateRuntimeLockStats,
  isPrivateRuntimeOwnership,
  isErrno,
  matchesPrivateRuntimeDirectoryStats,
  matchesPrivateRuntimeLock,
  matchesPrivateRuntimeQuarantineDescriptors,
  matchesPrivateRuntimeQuarantineParent,
  privateRuntimePathExists as pathExists,
  requirePrivateRuntimeDirectory,
  samePrivateRuntimeIdentity,
  type CleanupBudget,
  type PrivateRuntimeDirectoryOwnership,
  type PrivateRuntimeLease,
  type PrivateRuntimeOwnership,
  type PrivateRuntimeQuarantine,
  type PrivateRuntimeSourceIdentity,
  type PrivateRuntimeTrashEntry,
} from "./private-runtime-shared.ts";
import {
  chmodPrivateRuntimePath,
  readPrivateRuntimeDirectory,
  rememberPrivateRuntimeDirectoryMode,
  removeKnownTrashEntries,
  movePayloadOwnerToBackup,
  removePrivateRuntimeTree,
  restorePrivateRuntimeModes,
  privateRuntimePathMissing,
} from "./private-runtime-tree.ts";
import { removePrivateRuntimeDirectoryEntryAttested } from "./private-runtime-staging.ts";
import { retirePrivateRuntimeEntry } from "./private-runtime-retirement.ts";
import {
  createPrivateRuntimeQuarantine,
  finishPrivateRuntimeQuarantine,
  matchesPrivateRuntimeSourceDirectory,
  matchesPrivateRuntimeSourceIdentity,
  openPrivateRuntimeQuarantine,
  retainPrivateRuntimePayloadDescriptor,
  restoreQuarantineOwner,
} from "./private-runtime-quarantine.ts";
import { writePrivateRuntimeSourceReceipt } from "./private-runtime-source.ts";
export type {
  CleanupBudget,
  PrivateRuntimeDirectoryOwnership,
  PrivateRuntimeLease,
  PrivateRuntimeOwnership,
  PrivateRuntimeQuarantine,
  PrivateRuntimeSourceIdentity,
};

export {
  cleanupFailedPrivateRuntimeQuarantine,
  PRIVATE_RUNTIME_REMOVE_STAGE_PREFIX,
  reclaimPrivateRuntimeOwnerlessQuarantine,
  reclaimPrivateRuntimeOwnerlessStaging,
  reclaimPrivateRuntimeRemovalStage,
  reclaimPrivateRuntimeRemovalStages,
  removePrivateRuntimeDirectoryEntry,
} from "./private-runtime-staging.ts";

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
  PRIVATE_RUNTIME_OWNERLESS_RECLAIM_PATTERN,
  PRIVATE_RUNTIME_OWNERLESS_RECLAIM_PREFIX,
  PRIVATE_RUNTIME_PREFIX,
  PRIVATE_RUNTIME_LEGACY_QUARANTINE_PATTERN,
  PRIVATE_RUNTIME_LEGACY_ROOT,
  PRIVATE_RUNTIME_QUARANTINE_PATTERN,
  PRIVATE_RUNTIME_ROOT,
  PRIVATE_RUNTIME_SOURCE_RECEIPT,
  PRIVATE_RUNTIME_SOURCE_RECEIPT_HEADER,
  PRIVATE_RUNTIME_SOURCE_RECEIPT_LEGACY_HEADER,
  PRIVATE_RUNTIME_SCAVENGE_MAX_ENTRIES,
  PRIVATE_RUNTIME_SCAVENGE_MAX_MS,
  PRIVATE_RUNTIME_SCAVENGE_MAX_WORK,
  capturePrivateRuntimeDirectoryOwnership,
  closePrivateRuntimeDescriptor,
  closePrivateRuntimeQuarantine,
  createCleanupBudget,
  ensurePrivateRuntimeRoot,
  hasCleanupBudget,
  isPrivateRuntimeDirectoryStats,
  isPrivateRuntimeLockStats,
  isPrivateRuntimeRootAttested,
  matchesPrivateRuntimeRoot,
  openPrivateRuntimeRoot,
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
    if (!resumed.removed && resumed.quarantine === null)
      return { ...resumed, quarantine: existingQuarantine };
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
  let preserveQuarantine = false;
  const failed = (): CleanupResult => {
    preserveQuarantine = true;
    return { removed: false, quarantine };
  };
  try {
    if (quarantine.payloadMoved) {
      const sourceIdentity = quarantine.sourceIdentity;
      if (sourceIdentity === undefined) {
        return failed();
      }
      retainPrivateRuntimePayloadDescriptor(quarantine, sourceIdentity, budget);
      if (
        !matchesPrivateRuntimeSourceIdentity(quarantine.payload, sourceIdentity, quarantine, budget)
      ) {
        return failed();
      }
      const backupPath = quarantineOwnerBackupPath(quarantine);
      if (backupPath === null) {
        return failed();
      }
      if (pathExists(backupPath, budget)) restorePayloadOwner(quarantine, budget);
      const ownerPath = quarantineOwnerPath(quarantine);
      if (ownerPath === null) {
        return failed();
      }
      ownerDescriptor = openSync(ownerPath, constants.O_RDWR | PRIVATE_RUNTIME_NOFOLLOW);
      const ownerStats = fstatSync(ownerDescriptor, { bigint: false });
      if (
        sourceIdentity.lockDevice === null ||
        sourceIdentity.lockInode === null ||
        (!isPrivateRuntimeLockStats(ownerStats) && !isPrivateRuntimeLockLinkStats(ownerStats, 2)) ||
        ownerStats.dev !== sourceIdentity.lockDevice ||
        ownerStats.ino !== sourceIdentity.lockInode
      ) {
        return failed();
      }
      ownership = {
        directoryDevice: sourceIdentity.directoryDevice,
        directoryInode: sourceIdentity.directoryInode,
        lockDevice: sourceIdentity.lockDevice,
        lockInode: sourceIdentity.lockInode,
      };
    }
    const result = removeQuarantinedPrivateRuntime(ownership, ownerDescriptor, budget, quarantine);
    return result.removed ? result : failed();
  } catch {
    return failed();
  } finally {
    if (ownerDescriptor !== null) closePrivateRuntimeDescriptor(ownerDescriptor);
    if (!preserveQuarantine) closePrivateRuntimeQuarantine(quarantine);
  }
}

export interface CleanupResult {
  readonly removed: boolean;
  readonly quarantine: PrivateRuntimeQuarantine | null;
}

function quarantineOwnerBackupPath(quarantine: PrivateRuntimeQuarantine): string | null {
  if (process.platform === "linux") {
    return quarantine.parentDirectoryDescriptor === null
      ? null
      : `/proc/self/fd/${String(quarantine.parentDirectoryDescriptor)}/${PRIVATE_RUNTIME_OWNER_BACKUP}`;
  }
  return quarantine.ownerBackup;
}

function quarantineOwnerPath(quarantine: PrivateRuntimeQuarantine): string | null {
  if (process.platform === "linux") {
    return quarantine.payloadDescriptor === null
      ? null
      : `/proc/self/fd/${String(quarantine.payloadDescriptor)}/${PRIVATE_RUNTIME_OWNER_FILE}`;
  }
  return join(quarantine.payload, PRIVATE_RUNTIME_OWNER_FILE);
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
  const sourceIdentity: PrivateRuntimeSourceIdentity = {
    directoryDevice: sourceStats.dev,
    directoryInode: sourceStats.ino,
    lockDevice: isPrivateRuntimeOwnership(ownership) ? ownership.lockDevice : null,
    lockInode: isPrivateRuntimeOwnership(ownership) ? ownership.lockInode : null,
  };
  quarantine.sourceIdentity = sourceIdentity;
  const parentDirectoryDescriptor = quarantine.parentDirectoryDescriptor;
  if (parentDirectoryDescriptor === null)
    throw new Error("private runtime quarantine parent descriptor is unavailable");
  const receiptParent =
    process.platform === "linux"
      ? `/proc/self/fd/${String(parentDirectoryDescriptor)}`
      : quarantine.parent;
  writePrivateRuntimeSourceReceipt(receiptParent, parentDirectoryDescriptor, sourceIdentity, null);
  // macOS requires the source directory to be writable for rename. Change
  // it through an identity-checked descriptor before the path can be moved;
  // the subsequent rename itself is safe even if a caller swaps the path.
  if (process.platform === "darwin") {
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
    if (
      isPrivateRuntimeOwnership(ownership) &&
      !matchesPrivateRuntimeLock(directory, ownership, ownerDescriptor, budget)
    )
      throw new Error("private runtime ownership changed while preparing quarantine");
  }
  consumeCleanupBudget(budget);
  const retired = retirePrivateRuntimeEntry(
    directory,
    sourceStats.dev,
    sourceStats.ino,
    quarantine.payload,
    parentDirectoryDescriptor,
    quarantine.parentOwnership.directoryDevice,
    quarantine.parentOwnership.directoryInode,
    budget,
  );
  if (retired.outcome !== "retired")
    throw new Error(`private runtime quarantine retirement ${retired.outcome}`);
  quarantine.payloadMoved = true;
  consumeCleanupBudget(budget);
  const payloadStats = lstatSync(quarantine.payload);
  if (
    !payloadStats.isDirectory() ||
    !matchesPrivateRuntimeSourceDirectory(payloadStats, sourceIdentity)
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
  if (!matchesPrivateRuntimeSourceDirectory(writableStats, sourceIdentity))
    throw new Error("private runtime quarantine payload changed while preparing removal");
  retainPrivateRuntimePayloadDescriptor(quarantine, sourceIdentity, budget);
  consumeCleanupBudget(budget);
  if (!matchesPrivateRuntimeQuarantineParent(quarantine))
    throw new Error("private runtime quarantine parent changed while moving");
  if (
    !matchesPrivateRuntimeSourceIdentity(quarantine.payload, sourceIdentity, quarantine, budget) ||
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
      if (privateRuntimePathMissing(quarantine.parent, budget)) {
        return { removed: false, quarantine };
      }
      restoreQuarantineOwner(quarantine, budget);
      if (!matchesPrivateRuntimeQuarantineParent(quarantine)) {
        return { removed: false, quarantine };
      }
    }
    const changedModes = new Map<string, PrivateRuntimeTrashEntry>();
    try {
      if (
        quarantine.payloadMoved &&
        !quarantine.payloadRemoved &&
        (quarantine.sourceIdentity === undefined ||
          !matchesPrivateRuntimeSourceIdentity(
            quarantine.payload,
            quarantine.sourceIdentity,
            quarantine,
            budget,
          ))
      ) {
        return { removed: false, quarantine };
      }
      if (!quarantine.payloadRemoved) {
        if (!quarantine.payloadMoved) {
          if (pathExists(quarantine.payload, budget)) {
            return { removed: false, quarantine };
          }
          quarantine.payloadRemoved = true;
        }
      }
      if (!quarantine.payloadRemoved) {
        const payloadOwnership = privateRuntimeQuarantinePayloadOwnership(ownership, quarantine);
        const payloadState = inspectPrivateRuntimeDirectory(
          quarantine.payload,
          payloadOwnership,
          ownerDescriptor,
          budget,
        );
        if (payloadState === "missing") quarantine.payloadRemoved = true;
        else if (payloadState !== "valid") {
          return { removed: false, quarantine };
        }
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
    if (!finishPrivateRuntimeQuarantine(quarantine, budget)) {
      return { removed: false, quarantine };
    }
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
    const payloadOwnership = privateRuntimeQuarantinePayloadOwnership(ownership, quarantine);
    const payload = requirePrivateRuntimeDirectory(
      quarantine.payload,
      payloadOwnership,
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
      const backupPath = quarantineOwnerBackupPath(quarantine);
      if (backupPath === null)
        throw new Error("private runtime owner backup authority unavailable");
      if (pathExists(backupPath, budget)) {
        const entries = readPrivateRuntimeDirectory(quarantine.payload, budget);
        if (
          entries.length !== 0 &&
          (entries.length !== 1 || entries[0] !== PRIVATE_RUNTIME_OWNER_FILE)
        )
          throw new Error("private runtime payload was not emptied");
      } else {
        ensurePayloadOwnerIsOnlyEntry(quarantine, payloadOwnership, ownerDescriptor, budget);
      }
      movePayloadOwnerToBackup(quarantine, payloadOwnership, ownerDescriptor, budget);
    } else {
      const entries = readPrivateRuntimeDirectory(quarantine.payload, budget);
      if (entries.length !== 0) throw new Error("private runtime payload was not emptied");
    }
    if (
      quarantine.parentDirectoryDescriptor === null ||
      !removePrivateRuntimeDirectoryEntryAttested(
        quarantine.parentDirectoryDescriptor,
        basename(quarantine.payload),
        payloadOwnership,
        budget,
        quarantine.payload,
        ownerDescriptor,
      )
    )
      throw new Error("private runtime payload could not be removed");
    quarantine.payloadRemoved = true;
    if (quarantine.requireOwner && !unlinkQuarantineOwnerBackup(quarantine, budget))
      throw new Error("private runtime owner backup could not be retired");
  } catch (cause: unknown) {
    if (!quarantine.payloadRemoved) restorePayloadOwner(quarantine, budget);
    restorePrivateRuntimeModes(changedModes);
    throw cause;
  }
}

function privateRuntimeQuarantinePayloadOwnership(
  ownership: PrivateRuntimeDirectoryOwnership | PrivateRuntimeOwnership,
  quarantine: PrivateRuntimeQuarantine,
): PrivateRuntimeDirectoryOwnership | PrivateRuntimeOwnership {
  const sourceIdentity = quarantine.sourceIdentity;
  if (!quarantine.payloadMoved || sourceIdentity === undefined) return ownership;
  if (sourceIdentity.lockDevice === null || sourceIdentity.lockInode === null)
    return {
      directoryDevice: sourceIdentity.directoryDevice,
      directoryInode: sourceIdentity.directoryInode,
    };
  return {
    directoryDevice: sourceIdentity.directoryDevice,
    directoryInode: sourceIdentity.directoryInode,
    lockDevice: sourceIdentity.lockDevice,
    lockInode: sourceIdentity.lockInode,
  };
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
    const ownerPath = quarantineOwnerPath(quarantine);
    if (ownerPath === null) throw new Error("private runtime payload owner authority unavailable");
    const ownerStats = lstatSync(ownerPath);
    if (!isPrivateRuntimeLockStats(ownerStats))
      throw new Error("private runtime payload owner is invalid");
  }
}

interface PayloadOwnerRestoreAuthority {
  readonly parentDescriptor: number;
  readonly payloadDescriptor: number;
  readonly backupPath: string;
  readonly ownerPath: string;
  readonly lockDevice: number;
  readonly lockInode: number;
}

function restorePayloadOwner(quarantine: PrivateRuntimeQuarantine, budget: CleanupBudget): void {
  const authority = payloadOwnerRestoreAuthority(quarantine);
  if (authority === null) return;
  let backupDescriptor: number | null = null;
  let ownerDescriptor: number | null = null;
  try {
    if (!matchesPayloadOwnerRestoreDirectories(quarantine, authority)) return;
    backupDescriptor = openAttestedOwnerBackup(quarantine, authority, budget);
    if (backupDescriptor === null) return;
    const backupStats = fstatSync(backupDescriptor, { bigint: false });
    if (!matchesPayloadOwnerRestoreDirectories(quarantine, authority)) return;
    const existing = inspectRestoredPayloadOwner(
      authority,
      backupStats,
      quarantine.parentOwnerBytes,
      budget,
    );
    if (existing) return;
    // link(2) publishes a second name atomically and refuses an existing
    // destination, leaving the backup available for retry.
    if (!matchesPayloadOwnerRestoreDirectories(quarantine, authority)) return;
    consumeCleanupBudget(budget);
    linkSync(authority.backupPath, authority.ownerPath);
    consumeCleanupBudget(budget);
    ownerDescriptor = openSync(authority.ownerPath, constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW);
    const publishedStats = fstatSync(ownerDescriptor, { bigint: false });
    if (
      !isPrivateRuntimeLockStats(publishedStats) ||
      publishedStats.dev !== authority.lockDevice ||
      publishedStats.ino !== authority.lockInode ||
      !matchesPrivateRuntimeOwnerBytes(ownerDescriptor, quarantine.parentOwnerBytes)
    )
      return;
    if (!matchesPayloadOwnerRestoreDirectories(quarantine, authority)) return;
    consumeCleanupBudget(budget);
    fsyncSync(authority.payloadDescriptor);
    consumeCleanupBudget(budget);
    fsyncSync(authority.parentDescriptor);
  } catch {
    // Retain the attested backup when publishing or re-attestation is uncertain.
  } finally {
    if (ownerDescriptor !== null) closePrivateRuntimeDescriptor(ownerDescriptor);
    if (backupDescriptor !== null) closePrivateRuntimeDescriptor(backupDescriptor);
  }
}

function payloadOwnerRestoreAuthority(
  quarantine: PrivateRuntimeQuarantine,
): PayloadOwnerRestoreAuthority | null {
  const parentDescriptor = quarantine.parentDirectoryDescriptor;
  const parentLockDescriptor = quarantine.parentLockDescriptor;
  const sourceIdentity = quarantine.sourceIdentity;
  if (
    parentDescriptor === null ||
    parentLockDescriptor === null ||
    sourceIdentity === undefined ||
    quarantine.payloadDescriptor === null ||
    sourceIdentity.lockDevice === null ||
    sourceIdentity.lockInode === null
  )
    return null;
  try {
    const parentStats = fstatSync(parentDescriptor, { bigint: false });
    if (
      !isPrivateRuntimeDirectoryStats(parentStats) ||
      parentStats.nlink === 0 ||
      parentStats.dev !== quarantine.parentOwnership.directoryDevice ||
      parentStats.ino !== quarantine.parentOwnership.directoryInode
    )
      return null;
    const payloadStats = fstatSync(quarantine.payloadDescriptor, { bigint: false });
    if (
      !isPrivateRuntimeDirectoryStats(payloadStats) ||
      payloadStats.nlink === 0 ||
      !matchesPrivateRuntimeSourceDirectory(payloadStats, sourceIdentity)
    )
      return null;
    const retainedLockStats = fstatSync(parentLockDescriptor, { bigint: false });
    if (
      !isPrivateRuntimeLockStats(retainedLockStats, true) ||
      retainedLockStats.dev !== quarantine.parentOwnership.lockDevice ||
      retainedLockStats.ino !== quarantine.parentOwnership.lockInode ||
      !matchesPrivateRuntimeOwnerBytes(parentLockDescriptor, quarantine.parentOwnerBytes)
    )
      return null;
    if (!matchesPrivateRuntimeQuarantineDescriptors(quarantine)) return null;
    const backupPath =
      process.platform === "linux"
        ? descriptorPath(parentDescriptor, PRIVATE_RUNTIME_OWNER_BACKUP)
        : quarantine.ownerBackup;
    const ownerPath =
      process.platform === "linux"
        ? descriptorPath(quarantine.payloadDescriptor, PRIVATE_RUNTIME_OWNER_FILE)
        : join(quarantine.payload, PRIVATE_RUNTIME_OWNER_FILE);
    return backupPath === null || ownerPath === null
      ? null
      : {
          parentDescriptor,
          payloadDescriptor: quarantine.payloadDescriptor,
          backupPath,
          ownerPath,
          lockDevice: sourceIdentity.lockDevice,
          lockInode: sourceIdentity.lockInode,
        };
  } catch {
    return null;
  }
}

function openAttestedOwnerBackup(
  quarantine: PrivateRuntimeQuarantine,
  authority: PayloadOwnerRestoreAuthority,
  budget: CleanupBudget,
): number | null {
  let descriptor: number | null = null;
  try {
    if (!matchesPayloadOwnerRestoreDirectories(quarantine, authority)) return null;
    consumeCleanupBudget(budget);
    descriptor = openSync(authority.backupPath, constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW);
    const stats = fstatSync(descriptor, { bigint: false });
    if (
      (!isPrivateRuntimeLockStats(stats) && !isPrivateRuntimeLockLinkStats(stats, 2)) ||
      stats.dev !== authority.lockDevice ||
      stats.ino !== authority.lockInode ||
      !matchesPrivateRuntimeOwnerBytes(descriptor, quarantine.parentOwnerBytes)
    ) {
      closePrivateRuntimeDescriptor(descriptor);
      return null;
    }
    const retainedDescriptor = descriptor;
    descriptor = null;
    return retainedDescriptor;
  } catch {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
    return null;
  }
}

function matchesPayloadOwnerRestoreDirectories(
  quarantine: PrivateRuntimeQuarantine,
  authority: PayloadOwnerRestoreAuthority,
): boolean {
  try {
    const parentStats = fstatSync(authority.parentDescriptor, { bigint: false });
    const payloadStats = fstatSync(authority.payloadDescriptor, { bigint: false });
    const sourceIdentity = quarantine.sourceIdentity;
    if (
      sourceIdentity === undefined ||
      !isPrivateRuntimeDirectoryStats(parentStats) ||
      !isPrivateRuntimeDirectoryStats(payloadStats) ||
      !samePrivateRuntimeIdentity(
        parentStats,
        quarantine.parentOwnership.directoryDevice,
        quarantine.parentOwnership.directoryInode,
      ) ||
      !matchesPrivateRuntimeSourceDirectory(payloadStats, sourceIdentity)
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
      ) && matchesPrivateRuntimeSourceDirectory(payloadPathStats, sourceIdentity)
    );
  } catch {
    return false;
  }
}

function inspectRestoredPayloadOwner(
  authority: PayloadOwnerRestoreAuthority,
  backupStats: Stats,
  expectedOwnerBytes: Uint8Array,
  budget: CleanupBudget,
): boolean {
  let descriptor: number | null = null;
  try {
    consumeCleanupBudget(budget);
    descriptor = openSync(authority.ownerPath, constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW);
    const ownerStats = fstatSync(descriptor, { bigint: false });
    return (
      (isPrivateRuntimeLockStats(ownerStats) || isPrivateRuntimeLockLinkStats(ownerStats, 2)) &&
      ownerStats.dev === backupStats.dev &&
      ownerStats.ino === backupStats.ino &&
      matchesPrivateRuntimeOwnerBytes(descriptor, expectedOwnerBytes)
    );
  } catch (cause: unknown) {
    if (isErrno(cause, "ENOENT")) return false;
    return true;
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
  }
}

function descriptorPath(descriptor: number, name: string): string | null {
  return process.platform === "linux" ? `/proc/self/fd/${String(descriptor)}/${name}` : null;
}

function matchesPrivateRuntimeOwnerBytes(descriptor: number, expected: Uint8Array): boolean {
  const actual = new Uint8Array(expected.byteLength);
  const length = readSync(descriptor, actual, 0, actual.byteLength, 0);
  if (length !== expected.byteLength) return false;
  for (let index = 0; index < expected.byteLength; index += 1) {
    if (actual[index] !== expected[index]) return false;
  }
  return true;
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
