import {
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdtempSync,
  openSync,
  rmdirSync,
  type Stats,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  PRIVATE_RUNTIME_NOFOLLOW,
  PRIVATE_RUNTIME_OWNER_BACKUP,
  PRIVATE_RUNTIME_OWNER_BACKUP_STAGE_PREFIX,
  closePrivateRuntimeDescriptor,
  consumeCleanupBudget,
  isPrivateRuntimeDirectoryStats,
  isPrivateRuntimeLockLinkStats,
  isPrivateRuntimeLockStats,
  matchesPrivateRuntimeQuarantineDescriptors,
  privateRuntimePathExists as pathExists,
  samePrivateRuntimeIdentity,
  type CleanupBudget,
  type PrivateRuntimeQuarantine,
} from "./private-runtime-shared.ts";
import { readPrivateRuntimeDirectory } from "./private-runtime-tree.ts";
import {
  closePrivateRuntimeCleanupStage,
  commitPrivateRuntimeCleanupStage,
  finalizeHeldPrivateRuntimeCleanupStage,
  attestPrivateRuntimeCleanupStagePreserved,
  preservePrivateRuntimeCleanupStage,
  reservePrivateRuntimeCleanupStage,
  rollbackPrivateRuntimeCleanupStage,
} from "./private-runtime-cleanup-journal.ts";
import {
  removePrivateRuntimeEntry,
  retirePrivateRuntimeEntry,
} from "./private-runtime-retirement.ts";

interface OwnerBackupIdentity {
  readonly device: number;
  readonly inode: number;
}

type CleanupStage = NonNullable<ReturnType<typeof reservePrivateRuntimeCleanupStage>>;

interface OwnerBackupAuthority {
  readonly backupPath: string;
  readonly parentPath: string;
  readonly parentDescriptor: number;
  readonly parentDevice: number;
  readonly parentInode: number;
  readonly identity: OwnerBackupIdentity | null;
}

interface RetirementAttempt {
  readonly completed: boolean;
  readonly retired: boolean;
}

export function quarantineOwnerBackupPath(quarantine: PrivateRuntimeQuarantine): string | null {
  if (process.platform === "linux") {
    return quarantine.parentDirectoryDescriptor === null
      ? null
      : `/proc/self/fd/${String(quarantine.parentDirectoryDescriptor)}/${PRIVATE_RUNTIME_OWNER_BACKUP}`;
  }
  return quarantine.ownerBackup;
}

/** Remove only the owner backup identity after native no-replace retirement. */
export function unlinkQuarantineOwnerBackup(
  quarantine: PrivateRuntimeQuarantine,
  budget: CleanupBudget,
): boolean {
  try {
    const authority = ownerBackupAuthority(quarantine);
    if (authority === null) return false;
    const stages = ownerBackupStageNames(authority, budget);
    if (authority.identity === null)
      return !pathExists(authority.backupPath, budget) && stages.length === 0;
    if (!pathExists(authority.backupPath, budget) && stages.length === 0) return true;
    const journal = reservePrivateRuntimeCleanupStage("owner-backup");
    if (journal === null) return false;
    let retired = false;
    try {
      for (const stageName of stages) {
        if (
          !removeRetiredOwnerBackupStage(
            quarantine,
            join(authority.parentPath, stageName),
            authority.identity,
            journal,
            budget,
          )
        )
          return false;
      }
      if (!pathExists(authority.backupPath, budget)) return true;
      const attempt = retireCurrentOwnerBackup(quarantine, authority, journal, budget);
      retired = attempt.retired;
      return attempt.completed && !pathExists(authority.backupPath, budget);
    } finally {
      if (!retired) rollbackPrivateRuntimeCleanupStage(journal);
      closePrivateRuntimeCleanupStage(journal);
    }
  } catch {
    return false;
  }
}

function ownerBackupAuthority(quarantine: PrivateRuntimeQuarantine): OwnerBackupAuthority | null {
  try {
    const backupPath = quarantineOwnerBackupPath(quarantine);
    const parentDescriptor = quarantine.parentDirectoryDescriptor;
    if (
      backupPath === null ||
      parentDescriptor === null ||
      !matchesPrivateRuntimeQuarantineDescriptors(quarantine)
    )
      return null;
    const parentStats = fstatSync(parentDescriptor, { bigint: false });
    if (
      !isPrivateRuntimeDirectoryStats(parentStats) ||
      parentStats.dev !== quarantine.parentOwnership.directoryDevice ||
      parentStats.ino !== quarantine.parentOwnership.directoryInode
    )
      return null;
    const identity = quarantine.sourceIdentity;
    const backupIdentity =
      identity?.lockDevice === null ||
      identity?.lockDevice === undefined ||
      identity.lockInode === null ||
      identity.lockInode === undefined
        ? null
        : { device: identity.lockDevice, inode: identity.lockInode };
    return {
      backupPath,
      parentPath: dirname(backupPath),
      parentDescriptor,
      parentDevice: parentStats.dev,
      parentInode: parentStats.ino,
      identity: backupIdentity,
    };
  } catch {
    return null;
  }
}

function ownerBackupStageNames(
  authority: OwnerBackupAuthority,
  budget: CleanupBudget,
): readonly string[] {
  const identity = authority.identity;
  if (identity === null) return [];
  const prefix = `${PRIVATE_RUNTIME_OWNER_BACKUP_STAGE_PREFIX}${String(identity.device)}-${String(identity.inode)}-`;
  return readPrivateRuntimeDirectory(authority.parentPath, budget)
    .filter((name) => name.startsWith(prefix) && /^[A-Za-z0-9_]+$/u.test(name.slice(prefix.length)))
    .toSorted();
}

function retireCurrentOwnerBackup(
  quarantine: PrivateRuntimeQuarantine,
  authority: OwnerBackupAuthority,
  journal: CleanupStage,
  budget: CleanupBudget,
): RetirementAttempt {
  let backupDescriptor: number | null = null;
  let stageDescriptor: number | null = null;
  let stageDirectory: string | null = null;
  let retired = false;
  try {
    const identity = authority.identity;
    if (identity === null) return { completed: false, retired: false };
    consumeCleanupBudget(budget);
    backupDescriptor = openSync(
      authority.backupPath,
      constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const stats = fstatSync(backupDescriptor, { bigint: false });
    if (!isOwnerBackupStats(stats, identity)) return { completed: false, retired: false };
    consumeCleanupBudget(budget);
    stageDirectory = mkdtempSync(
      join(
        authority.parentPath,
        `${PRIVATE_RUNTIME_OWNER_BACKUP_STAGE_PREFIX}${String(stats.dev)}-${String(stats.ino)}-`,
      ),
    );
    consumeCleanupBudget(budget);
    stageDescriptor = openSync(
      stageDirectory,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const stageStats = fstatSync(stageDescriptor, { bigint: false });
    if (!isPrivateRuntimeDirectoryStats(stageStats)) return { completed: false, retired: false };
    const stageEntry = join(stageDirectory, "entry");
    consumeCleanupBudget(budget);
    const retirement = retirePrivateRuntimeEntry(
      authority.backupPath,
      stats.dev,
      stats.ino,
      stageEntry,
      stageDescriptor,
      stageStats.dev,
      stageStats.ino,
      budget,
      null,
      {
        path: authority.parentPath,
        descriptor: authority.parentDescriptor,
        device: authority.parentDevice,
        inode: authority.parentInode,
      },
    );
    if (
      retirement.outcome !== "retired" ||
      retirement.device !== BigInt(stats.dev) ||
      retirement.inode !== BigInt(stats.ino)
    )
      return { completed: false, retired: false };
    retired = true;
    consumeCleanupBudget(budget);
    fsyncSync(stageDescriptor);
    consumeCleanupBudget(budget);
    fsyncSync(authority.parentDescriptor);
    if (!commitPrivateRuntimeCleanupStage(journal, stageStats.dev, stageStats.ino))
      return { completed: false, retired: true };
    if (
      !removeRetiredOwnerBackupStageEntry(
        quarantine,
        stageDirectory,
        stageDescriptor,
        stageStats,
        backupDescriptor,
        identity,
        journal,
        budget,
      )
    )
      return { completed: false, retired: true };
    stageDirectory = null;
    return { completed: true, retired: true };
  } catch {
    return { completed: false, retired };
  } finally {
    if (!retired && stageDirectory !== null)
      removeEmptyOwnerBackupStage(quarantine, stageDirectory, stageDescriptor, budget);
    if (backupDescriptor !== null) closePrivateRuntimeDescriptor(backupDescriptor);
    if (stageDescriptor !== null) closePrivateRuntimeDescriptor(stageDescriptor);
  }
}

function removeRetiredOwnerBackupStage(
  quarantine: PrivateRuntimeQuarantine,
  stageDirectory: string,
  identity: OwnerBackupIdentity,
  journal: CleanupStage,
  budget: CleanupBudget,
): boolean {
  let descriptor: number | null = null;
  let stageDirectoryDescriptor: number | null = null;
  try {
    consumeCleanupBudget(budget);
    const stageStats = lstatSync(stageDirectory);
    if (!isPrivateRuntimeDirectoryStats(stageStats)) return false;
    const entries = readPrivateRuntimeDirectory(stageDirectory, budget);
    if (entries.length === 0)
      return removeEmptyRetiredOwnerBackupStage(
        quarantine,
        stageDirectory,
        stageStats,
        journal,
        budget,
      );
    if (entries.length !== 1 || entries[0] !== "entry") return false;
    const stageEntry = join(stageDirectory, "entry");
    consumeCleanupBudget(budget);
    stageDirectoryDescriptor = openSync(
      stageDirectory,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const retainedStage = fstatSync(stageDirectoryDescriptor, { bigint: false });
    if (
      !isPrivateRuntimeDirectoryStats(retainedStage) ||
      !samePrivateRuntimeIdentity(retainedStage, stageStats.dev, stageStats.ino)
    )
      return false;
    const preservation = attestPrivateRuntimeCleanupStagePreserved(
      journal,
      retainedStage.dev,
      retainedStage.ino,
    );
    if (preservation === "preserved") return true;
    if (preservation !== "retained") return false;
    consumeCleanupBudget(budget);
    descriptor = openSync(stageEntry, constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW);
    const stats = fstatSync(descriptor, { bigint: false });
    if (!isOwnerBackupStats(stats, identity)) return false;
    return removeRetiredOwnerBackupStageEntry(
      quarantine,
      stageDirectory,
      stageDirectoryDescriptor,
      stageStats,
      descriptor,
      identity,
      journal,
      budget,
    );
  } catch {
    return false;
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
    if (stageDirectoryDescriptor !== null) closePrivateRuntimeDescriptor(stageDirectoryDescriptor);
  }
}

function removeEmptyRetiredOwnerBackupStage(
  quarantine: PrivateRuntimeQuarantine,
  stageDirectory: string,
  stageStats: Stats,
  journal: CleanupStage,
  budget: CleanupBudget,
): boolean {
  try {
    consumeCleanupBudget(budget);
    rmdirSync(stageDirectory);
    const parentDescriptor = quarantine.parentDirectoryDescriptor;
    if (parentDescriptor === null) return false;
    consumeCleanupBudget(budget);
    fsyncSync(parentDescriptor);
    finalizeHeldPrivateRuntimeCleanupStage(journal, stageStats.dev, stageStats.ino);
    return true;
  } catch {
    return false;
  }
}

function removeRetiredOwnerBackupStageEntry(
  quarantine: PrivateRuntimeQuarantine,
  stageDirectory: string,
  stageDirectoryDescriptor: number,
  stageStats: Stats,
  descriptor: number,
  identity: OwnerBackupIdentity,
  journal: CleanupStage,
  budget: CleanupBudget,
): boolean {
  try {
    const parentDescriptor = quarantine.parentDirectoryDescriptor;
    if (parentDescriptor === null || !matchesPrivateRuntimeQuarantineDescriptors(quarantine))
      return false;
    const directoryStats = fstatSync(stageDirectoryDescriptor, { bigint: false });
    if (
      !isPrivateRuntimeDirectoryStats(directoryStats) ||
      !samePrivateRuntimeIdentity(directoryStats, stageStats.dev, stageStats.ino)
    )
      return false;
    const stageEntry = join(stageDirectory, "entry");
    const retained = fstatSync(descriptor, { bigint: false });
    if (!isOwnerBackupStats(retained, identity) || retained.nlink < 1) return false;
    consumeCleanupBudget(budget);
    const removal = removePrivateRuntimeEntry(
      stageEntry,
      retained.dev,
      retained.ino,
      retained.nlink,
      stageDirectoryDescriptor,
      stageStats.dev,
      stageStats.ino,
      budget,
    );
    if (removal.outcome !== "removed") {
      if (
        removal.outcome === "preserved" ||
        removal.outcome === "conflict" ||
        removal.outcome === "unsupported"
      )
        return (
          preservePrivateRuntimeCleanupStage(journal, stageStats.dev, stageStats.ino) ===
          "preserved"
        );
      return false;
    }
    if (removal.device !== BigInt(retained.dev) || removal.inode !== BigInt(retained.ino))
      return (
        preservePrivateRuntimeCleanupStage(journal, stageStats.dev, stageStats.ino) === "preserved"
      );
    const removed = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(removed, true) || pathExists(stageEntry, budget)) return false;
    syncOwnerBackupDirectory(stageDirectory, stageDirectoryDescriptor, budget);
    consumeCleanupBudget(budget);
    rmdirSync(stageDirectory);
    consumeCleanupBudget(budget);
    fsyncSync(parentDescriptor);
    return finalizeHeldPrivateRuntimeCleanupStage(journal, stageStats.dev, stageStats.ino);
  } catch {
    return false;
  }
}

function syncOwnerBackupDirectory(
  stageDirectory: string,
  descriptor: number | null,
  budget: CleanupBudget,
): void {
  consumeCleanupBudget(budget);
  if (descriptor !== null) {
    fsyncSync(descriptor);
    return;
  }
  consumeCleanupBudget(budget);
  const stageDescriptor = openSync(
    stageDirectory,
    constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
  );
  try {
    fsyncSync(stageDescriptor);
  } finally {
    closePrivateRuntimeDescriptor(stageDescriptor);
  }
}

function removeEmptyOwnerBackupStage(
  quarantine: PrivateRuntimeQuarantine,
  stageDirectory: string,
  descriptor: number | null,
  budget: CleanupBudget,
): boolean {
  try {
    const parentDescriptor = quarantine.parentDirectoryDescriptor;
    if (parentDescriptor === null || !matchesPrivateRuntimeQuarantineDescriptors(quarantine))
      return false;
    const stageStats =
      descriptor === null ? lstatSync(stageDirectory) : fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeDirectoryStats(stageStats)) return false;
    if (readPrivateRuntimeDirectory(stageDirectory, budget).length !== 0) return false;
    consumeCleanupBudget(budget);
    rmdirSync(stageDirectory);
    consumeCleanupBudget(budget);
    fsyncSync(parentDescriptor);
    return true;
  } catch {
    return false;
  }
}

function isOwnerBackupStats(stats: Stats, identity: OwnerBackupIdentity): boolean {
  return (
    (isPrivateRuntimeLockStats(stats) || isPrivateRuntimeLockLinkStats(stats, 2)) &&
    stats.dev === identity.device &&
    stats.ino === identity.inode
  );
}
