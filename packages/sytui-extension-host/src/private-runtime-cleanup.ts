import { constants, fstatSync, lstatSync, openSync, renameSync, unlinkSync } from "node:fs";
import { basename, join } from "node:path";
import {
  PRIVATE_RUNTIME_DIRECTORY_MODE,
  PRIVATE_RUNTIME_NOFOLLOW,
  PRIVATE_RUNTIME_OWNER_FILE,
  closePrivateRuntimeDescriptor,
  closePrivateRuntimeQuarantine,
  consumeCleanupBudget,
  isPrivateRuntimeLockStats,
  isPrivateRuntimeOwnership,
  isErrno,
  matchesPrivateRuntimeDirectoryStats,
  matchesPrivateRuntimeLock,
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
import { removePrivateRuntimeDirectoryEntry } from "./private-runtime-staging.ts";
import {
  createPrivateRuntimeQuarantine,
  finishPrivateRuntimeQuarantine,
  matchesPrivateRuntimeSourceDirectory,
  matchesPrivateRuntimeSourceIdentity,
  openPrivateRuntimeQuarantine,
  restoreQuarantineOwner,
  writePrivateRuntimeSourceReceipt,
} from "./private-runtime-quarantine.ts";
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
  PRIVATE_RUNTIME_QUARANTINE_PATTERN,
  PRIVATE_RUNTIME_ROOT,
  PRIVATE_RUNTIME_SOURCE_RECEIPT,
  PRIVATE_RUNTIME_SOURCE_RECEIPT_HEADER,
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
      const sourceIdentity = quarantine.sourceIdentity;
      if (
        sourceIdentity === undefined ||
        !matchesPrivateRuntimeSourceIdentity(quarantine.payload, sourceIdentity, quarantine, budget)
      )
        return { removed: false, quarantine: null };
      if (pathExists(quarantine.ownerBackup, budget)) restorePayloadOwner(quarantine, budget);
      ownerDescriptor = openSync(
        join(quarantine.payload, PRIVATE_RUNTIME_OWNER_FILE),
        constants.O_RDWR | PRIVATE_RUNTIME_NOFOLLOW,
      );
      const ownerStats = fstatSync(ownerDescriptor, { bigint: false });
      if (
        sourceIdentity.lockDevice === null ||
        sourceIdentity.lockInode === null ||
        !isPrivateRuntimeLockStats(ownerStats) ||
        ownerStats.dev !== sourceIdentity.lockDevice ||
        ownerStats.ino !== sourceIdentity.lockInode
      )
        return { removed: false, quarantine: null };
      ownership = {
        directoryDevice: sourceIdentity.directoryDevice,
        directoryInode: sourceIdentity.directoryInode,
        lockDevice: sourceIdentity.lockDevice,
        lockInode: sourceIdentity.lockInode,
      };
    }
    const result = removeQuarantinedPrivateRuntime(ownership, ownerDescriptor, budget, quarantine);
    return result.removed ? result : { removed: false, quarantine: null };
  } finally {
    if (ownerDescriptor !== null) closePrivateRuntimeDescriptor(ownerDescriptor);
    closePrivateRuntimeQuarantine(quarantine);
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
  writePrivateRuntimeSourceReceipt(quarantine, sourceIdentity, budget);
  quarantine.sourceIdentity = sourceIdentity;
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
  if (
    isPrivateRuntimeOwnership(ownership) &&
    !matchesPrivateRuntimeLock(directory, ownership, ownerDescriptor, budget)
  )
    throw new Error("private runtime ownership changed while preparing quarantine");
  consumeCleanupBudget(budget);
  renameSync(directory, quarantine.payload);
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
      if (privateRuntimePathMissing(quarantine.parent, budget))
        return { removed: false, quarantine };
      restoreQuarantineOwner(quarantine, budget);
      if (!matchesPrivateRuntimeQuarantineParent(quarantine)) return { removed: false, quarantine };
    }
    const changedModes = new Map<string, PrivateRuntimeTrashEntry>();
    try {
      if (
        quarantine.payloadMoved &&
        (quarantine.sourceIdentity === undefined ||
          !matchesPrivateRuntimeSourceIdentity(
            quarantine.payload,
            quarantine.sourceIdentity,
            quarantine,
            budget,
          ))
      )
        return { removed: false, quarantine };
      if (!quarantine.payloadRemoved) {
        if (!quarantine.payloadMoved) {
          if (pathExists(quarantine.payload, budget)) return { removed: false, quarantine };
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
      if (pathExists(quarantine.ownerBackup, budget)) {
        const entries = readPrivateRuntimeDirectory(quarantine.payload, budget);
        if (entries.length !== 0) throw new Error("private runtime payload was not emptied");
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
      !removePrivateRuntimeDirectoryEntry(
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
    if (quarantine.requireOwner) unlinkQuarantineOwnerBackup(quarantine, budget);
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
