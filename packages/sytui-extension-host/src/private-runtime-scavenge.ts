import {
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  opendirSync,
  unlinkSync,
  type Stats,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  PRIVATE_RUNTIME_LEGACY_QUARANTINE_PATTERN,
  PRIVATE_RUNTIME_NOFOLLOW,
  PRIVATE_RUNTIME_OWNERLESS_RECLAIM_PATTERN,
  PRIVATE_RUNTIME_QUARANTINE_PATTERN,
  PRIVATE_RUNTIME_REMOVE_STAGE_PREFIX,
  PRIVATE_RUNTIME_SCAVENGE_MAX_ENTRIES,
  PRIVATE_RUNTIME_SCAVENGE_MAX_MS,
  PRIVATE_RUNTIME_SCAVENGE_MAX_WORK,
  closePrivateRuntimeDescriptor,
  createCleanupBudget,
  isPrivateRuntimeDirectoryStats,
  isPrivateRuntimeLockStats,
  reclaimPrivateRuntimeRemovalStage,
  reclaimPrivateRuntimeOwnerlessStaging,
  type CleanupBudget,
} from "./private-runtime-cleanup.ts";
import {
  canonicalPrivateRuntimePath,
  consumeCleanupBudget,
  currentUserId,
  isPrivateRuntimeRootStats,
  privateRuntimeCursorDirectory,
} from "./private-runtime-shared.ts";
import { retirePrivateRuntimeEntry } from "./private-runtime-retirement.ts";
import {
  defaultScavengeRuntimeRoot,
  ensureScavengeRootMarker,
  PRIVATE_RUNTIME_SCAVENGE_ROOT_MARKER,
  removeScavengeRootMarker,
} from "./private-runtime-scavenge-root.ts";
import { removePrivateRuntimeDirectoryEntryAttested } from "./private-runtime-staging.ts";
import {
  PRIVATE_RUNTIME_CURSOR_FILE,
  PRIVATE_RUNTIME_CURSOR_MAX_RESTARTS,
  PRIVATE_RUNTIME_CURSOR_PARTITIONS,
  PRIVATE_RUNTIME_CURSOR_RETIRED_PATTERN,
  PRIVATE_RUNTIME_CURSOR_TEMP_PREFIX,
  partitionForName,
  readScavengeCursor,
  writeScavengeCursor,
  removeScavengeCursor,
  inspectScavengeCursorPath,
  matchesScavengeCursorLocation,
} from "./private-runtime-scavenge-cursor.ts";

const PRIVATE_RUNTIME_DIRECTORY_MAX_WORK = PRIVATE_RUNTIME_SCAVENGE_MAX_WORK;
const PRIVATE_RUNTIME_DIRECTORY_MAX_MS = PRIVATE_RUNTIME_SCAVENGE_MAX_MS;
const PRIVATE_RUNTIME_DIRECTORY_PATTERN = /^sytui-node-worker-(\d+)-[A-Za-z0-9]+$/u;
const PRIVATE_RUNTIME_CURSOR_RESERVE_WORK = 8;
const PRIVATE_RUNTIME_CURSOR_RESERVE_NS = 25_000_000n;
const PRIVATE_RUNTIME_SCAVENGE_MAX_PRIORITY_ENTRIES = 64;
const PRIVATE_RUNTIME_PRIORITY_MAX_WORK = 512;
const PRIVATE_RUNTIME_PRIORITY_RESERVE_NS = 50_000_000n;

export type ScavengeAction = (
  directory: string,
  directoryPid: number,
  budget: CleanupBudget,
  ownerStartToken: string | null,
) => void;

export interface ScavengeParent {
  readonly path: string;
  readonly descriptor: number;
  readonly device: number;
  readonly inode: number;
  readonly cursor: ScavengeCursorLocation | null;
}

export interface ScavengeCursorLocation {
  readonly path: string;
  readonly descriptor: number;
  readonly device: number;
  readonly inode: number;
  readonly ownsDescriptor: boolean;
}

export interface ScavengeCursorEntry {
  readonly kind: "entry";
  readonly partition: number;
  readonly name: string;
  readonly device: string;
  readonly inode: string;
  readonly restarts: number;
}

export interface ScavengeCursorStart {
  readonly kind: "start";
  readonly partition: number;
}

export type ScavengeCursor = ScavengeCursorEntry | ScavengeCursorStart;

interface ScavengeCandidate {
  readonly name: string;
  readonly kind: "runtime" | "quarantine" | "ownerless-staging" | "removal-stage";
  readonly pid: number | null;
  readonly ownerStartToken: string | null;
}

interface ScavengeScan {
  readonly anchorFound: boolean;
  readonly reachedEnd: boolean;
  readonly resumeCursor: ScavengeCursor;
  readonly priorityRetryCursor: ScavengeCursorEntry | null;
  readonly activeSurvivor: ScavengeCursorEntry | null;
  readonly candidateSeen: boolean;
  readonly restartFromStart: boolean;
}

type ScavengeAnchor =
  | { readonly kind: "before" }
  | { readonly kind: "anchor"; readonly cursor: ScavengeCursor }
  | { readonly kind: "retry"; readonly cursor: ScavengeCursor }
  | { readonly kind: "restart"; readonly cursor: ScavengeCursor }
  | { readonly kind: "rotate"; readonly cursor: ScavengeCursor };

const DEFAULT_SCAVENGE_RUNTIME_ROOT = defaultScavengeRuntimeRoot(
  (name) => scavengeCandidate(name) !== null,
);

export function scavengePrivateRuntimeDirectories(
  scavengeRuntimeDirectory: ScavengeAction,
  scavengeRuntimeQuarantine: ScavengeAction,
  runtimeRoot = DEFAULT_SCAVENGE_RUNTIME_ROOT,
): void {
  const budget = createCleanupBudget(
    PRIVATE_RUNTIME_SCAVENGE_MAX_WORK,
    PRIVATE_RUNTIME_SCAVENGE_MAX_MS,
  );
  const parent = openScavengeParent(runtimeRoot);
  if (parent === null) return;
  try {
    if (!ensureScavengeRootMarker(parent, budget)) return;
    recoverScavengeCursorRetiredStages(parent, budget);
    const cursorRead = readScavengeCursor(parent);
    const activeCursor = cursorRead.cursor ?? { kind: "start" as const, partition: 0 };
    const scan = scanScavengeRoot(
      parent,
      activeCursor,
      cursorRead.priorityRetryCursor,
      scavengeRuntimeDirectory,
      scavengeRuntimeQuarantine,
      budget,
    );
    if (scan.restartFromStart) {
      writeScavengeCursor(parent, scan.resumeCursor, budget, scan.priorityRetryCursor);
      return;
    }
    if (!scan.reachedEnd) {
      writeScavengeCursor(parent, scan.resumeCursor, budget, scan.priorityRetryCursor);
      return;
    }
    const nextPartition = activeCursor.partition + 1;
    if (nextPartition < PRIVATE_RUNTIME_CURSOR_PARTITIONS) {
      writeScavengeCursor(
        parent,
        { kind: "start", partition: nextPartition },
        budget,
        scan.priorityRetryCursor,
      );
      return;
    }
    const activeSurvivor = scan.activeSurvivor ?? scan.priorityRetryCursor;
    if (activeSurvivor !== null) {
      writeScavengeCursor(parent, null, budget, activeSurvivor);
      return;
    }
    if (cursorRead.needsMigration && !writeScavengeCursor(parent, scan.resumeCursor, budget))
      return;
    removeScavengeCursor(parent, budget);
    if (
      parent.cursor !== null &&
      inspectScavengeCursorPath(join(parent.cursor.path, PRIVATE_RUNTIME_CURSOR_FILE)) === "missing"
    )
      removeScavengeRootMarker(parent, budget);
  } finally {
    if (parent.cursor?.ownsDescriptor === true)
      closePrivateRuntimeDescriptor(parent.cursor.descriptor);
    closePrivateRuntimeDescriptor(parent.descriptor);
  }
}

function scanScavengeRoot(
  parent: ScavengeParent,
  cursor: ScavengeCursor,
  persistedPriorityRetryCursor: ScavengeCursorEntry | null,
  scavengeRuntimeDirectory: ScavengeAction,
  scavengeRuntimeQuarantine: ScavengeAction,
  budget: CleanupBudget,
): ScavengeScan {
  let root: ReturnType<typeof opendirSync> | null = null;
  let anchorFound = cursor.kind === "start";
  let reachedEnd = false;
  let resumeCursor: ScavengeCursor = cursor;
  let activeSurvivor = cursor.kind === "entry" ? cursor : null;
  let priorityRetryCursor: ScavengeCursorEntry | null = null;
  let candidateSeen = false;
  let restartFromStart = false;
  let priorityEntries = 0;
  const priorityBudget = createPriorityBudget(budget);
  const priorityProcessed = new Set<string>();
  let persistedRetryResult: ScavengeCursorEntry | null = null;
  if (persistedPriorityRetryCursor !== null) {
    const candidate = scavengeCandidate(persistedPriorityRetryCursor.name);
    const identity =
      candidate === null
        ? null
        : readScavengeEntryIdentity(parent.path, candidate.name, priorityBudget);
    if (
      candidate !== null &&
      identity !== null &&
      identity.device64 === persistedPriorityRetryCursor.device &&
      identity.inode64 === persistedPriorityRetryCursor.inode
    ) {
      priorityProcessed.add(candidate.name);
      priorityEntries = 1;
      persistedRetryResult = scavengeCandidateEntry(
        parent,
        candidate,
        identity,
        scavengeRuntimeDirectory,
        scavengeRuntimeQuarantine,
        priorityBudget,
      );
      budget.work += priorityBudget.work;
      if (persistedRetryResult !== null) candidateSeen = true;
    }
  }
  let retainedPriorityRetryCursor = persistedRetryResult;
  try {
    root = opendirSync(parent.path, { bufferSize: 16 });
    let partitionEntries = 0;
    while (
      partitionEntries < PRIVATE_RUNTIME_SCAVENGE_MAX_ENTRIES &&
      hasScavengeScanBudget(budget)
    ) {
      const entry = root.readSync();
      if (entry === null) {
        reachedEnd = true;
        break;
      }
      if (
        entry.name === PRIVATE_RUNTIME_CURSOR_FILE ||
        entry.name.startsWith(PRIVATE_RUNTIME_CURSOR_TEMP_PREFIX) ||
        entry.name === PRIVATE_RUNTIME_SCAVENGE_ROOT_MARKER
      )
        continue;
      const candidate = entry.isDirectory() ? scavengeCandidate(entry.name) : null;
      const activePartition = partitionForName(entry.name) === cursor.partition;
      if (!activePartition) {
        const priority = processPriorityScanEntry(
          parent,
          entry.name,
          candidate,
          scavengeRuntimeDirectory,
          scavengeRuntimeQuarantine,
          budget,
          priorityBudget,
          priorityProcessed,
          priorityEntries,
        );
        priorityEntries = priority.nextEntries;
        if (priority.survived !== null) {
          retainedPriorityRetryCursor = priority.survived;
          candidateSeen = true;
        }
        continue;
      }
      partitionEntries += 1;
      consumeCleanupBudget(budget);
      if (!anchorFound && cursor.kind === "entry" && entry.name === cursor.name) {
        const anchor = resolveScavengeAnchor(parent, cursor, entry.name, budget);
        if (anchor.kind === "before") {
          activeSurvivor = null;
          if (candidate !== null) candidateSeen = true;
          continue;
        }
        if (anchor.kind === "restart" || anchor.kind === "rotate") {
          activeSurvivor = null;
          restartFromStart = anchor.kind === "restart";
          resumeCursor = anchor.cursor;
          break;
        }
        if (anchor.cursor !== undefined) {
          anchorFound = true;
          resumeCursor = anchor.cursor;
          if (anchor.kind === "anchor") continue;
        }
      }
      if (!anchorFound) {
        if (candidate !== null) candidateSeen = true;
        continue;
      }
      if (candidate === null) continue;
      candidateSeen = true;
      const survived = processScavengeCandidate(
        parent,
        candidate,
        scavengeRuntimeDirectory,
        scavengeRuntimeQuarantine,
        budget,
      );
      if (survived !== null) {
        resumeCursor = {
          ...survived,
          partition: cursor.partition,
          restarts:
            cursor.kind === "entry" && survived.name === cursor.name
              ? Math.min(PRIVATE_RUNTIME_CURSOR_MAX_RESTARTS, cursor.restarts + 1)
              : cursor.kind === "entry"
                ? cursor.restarts
                : 0,
        };
        activeSurvivor = resumeCursor;
      } else if (cursor.kind === "entry" && candidate.name === cursor.name) {
        activeSurvivor = null;
        resumeCursor = { kind: "start", partition: cursor.partition };
      }
    }
  } catch {
    // A bounded scavenger leaves unresolved entries for the next process.
  } finally {
    if (root !== null) {
      try {
        root.closeSync();
      } catch {
        // The root descriptor may already have been closed after a read error.
      }
    }
  }
  if (!anchorFound && cursor.kind === "entry") activeSurvivor = null;
  return {
    anchorFound,
    reachedEnd,
    resumeCursor,
    priorityRetryCursor: retainedPriorityRetryCursor,
    activeSurvivor,
    candidateSeen,
    restartFromStart,
  };
}

interface PriorityScanResult {
  readonly nextEntries: number;
  readonly survived: ScavengeCursorEntry | null;
}

function processPriorityScanEntry(
  parent: ScavengeParent,
  name: string,
  candidate: ScavengeCandidate | null,
  scavengeRuntimeDirectory: ScavengeAction,
  scavengeRuntimeQuarantine: ScavengeAction,
  budget: CleanupBudget,
  priorityBudget: CleanupBudget,
  processed: Set<string>,
  priorityEntries: number,
): PriorityScanResult {
  if (
    !isPriorityCandidate(candidate) ||
    priorityEntries >= PRIVATE_RUNTIME_SCAVENGE_MAX_PRIORITY_ENTRIES ||
    processed.has(name) ||
    !hasScavengeScanBudget(priorityBudget)
  )
    return { nextEntries: priorityEntries, survived: null };
  processed.add(name);
  const priorityWork = priorityBudget.work;
  const survived = processPriorityCandidate(
    parent,
    candidate,
    scavengeRuntimeDirectory,
    scavengeRuntimeQuarantine,
    priorityBudget,
  );
  budget.work += priorityBudget.work - priorityWork;
  return { nextEntries: priorityEntries + 1, survived };
}

function createPriorityBudget(parent: CleanupBudget): CleanupBudget {
  const deadline =
    parent.deadline > PRIVATE_RUNTIME_PRIORITY_RESERVE_NS
      ? parent.deadline - PRIVATE_RUNTIME_PRIORITY_RESERVE_NS
      : 0n;
  return {
    deadline,
    maxWork: Math.min(
      PRIVATE_RUNTIME_PRIORITY_MAX_WORK,
      Math.max(0, parent.maxWork - parent.work - PRIVATE_RUNTIME_CURSOR_RESERVE_WORK),
    ),
    work: 0,
  };
}

function isPriorityCandidate(candidate: ScavengeCandidate | null): boolean {
  return candidate !== null;
}

function processPriorityCandidate(
  parent: ScavengeParent,
  candidate: ScavengeCandidate | null,
  scavengeRuntimeDirectory: ScavengeAction,
  scavengeRuntimeQuarantine: ScavengeAction,
  budget: CleanupBudget,
): ScavengeCursorEntry | null {
  if (candidate === null) return null;
  const identity = readScavengeEntryIdentity(parent.path, candidate.name, budget);
  if (identity === null) return null;
  return scavengeCandidateEntry(
    parent,
    candidate,
    identity,
    scavengeRuntimeDirectory,
    scavengeRuntimeQuarantine,
    budget,
  );
}

function resolveScavengeAnchor(
  parent: ScavengeParent,
  cursor: ScavengeCursorEntry,
  name: string,
  budget: CleanupBudget,
): ScavengeAnchor {
  const identity = readScavengeEntryIdentity(parent.path, name, budget);
  if (identity !== null && identity.device64 === cursor.device && identity.inode64 === cursor.inode)
    return {
      kind: cursor.restarts === 0 ? "anchor" : "retry",
      cursor: {
        kind: "entry",
        partition: cursor.partition,
        name,
        device: identity.device64,
        inode: identity.inode64,
        restarts: cursor.restarts,
      },
    };
  if (cursor.restarts < PRIVATE_RUNTIME_CURSOR_MAX_RESTARTS)
    return { kind: "restart", cursor: { kind: "start", partition: cursor.partition } };
  return {
    kind: "rotate",
    cursor: {
      kind: "start",
      partition: (cursor.partition + 1) % PRIVATE_RUNTIME_CURSOR_PARTITIONS,
    },
  };
}

function processScavengeCandidate(
  parent: ScavengeParent,
  candidate: ScavengeCandidate,
  scavengeRuntimeDirectory: ScavengeAction,
  scavengeRuntimeQuarantine: ScavengeAction,
  budget: CleanupBudget,
): ScavengeCursorEntry | null {
  const identity = readScavengeEntryIdentity(parent.path, candidate.name, budget);
  if (identity === null) return null;
  return scavengeCandidateEntry(
    parent,
    candidate,
    identity,
    scavengeRuntimeDirectory,
    scavengeRuntimeQuarantine,
    budget,
  );
}

function scavengeCandidateEntry(
  parent: ScavengeParent,
  candidate: ScavengeCandidate,
  identity: {
    readonly device: number;
    readonly inode: number;
    readonly device64: string;
    readonly inode64: string;
  },
  scavengeRuntimeDirectory: ScavengeAction,
  scavengeRuntimeQuarantine: ScavengeAction,
  budget: CleanupBudget,
): ScavengeCursorEntry | null {
  try {
    runScavengeDirectory(budget, (directoryBudget) => {
      if (candidate.kind === "runtime")
        scavengeRuntimeDirectory(
          join(parent.path, candidate.name),
          candidate.pid ?? 0,
          directoryBudget,
          candidate.ownerStartToken,
        );
      else if (candidate.kind === "quarantine")
        scavengeRuntimeQuarantine(
          join(parent.path, candidate.name),
          candidate.pid ?? 0,
          directoryBudget,
          candidate.ownerStartToken,
        );
      else if (candidate.kind === "ownerless-staging")
        reclaimPrivateRuntimeOwnerlessStaging(
          join(parent.path, candidate.name),
          directoryBudget,
          identity,
        );
      else
        reclaimPrivateRuntimeRemovalStage(
          parent.descriptor,
          join(parent.path, candidate.name),
          directoryBudget,
          identity,
        );
    });
  } catch {
    // A malformed candidate must not prevent later quarantines from running.
  }
  const survivingIdentity = readScavengeEntryIdentity(parent.path, candidate.name, budget);
  return survivingIdentity !== null &&
    survivingIdentity.device === identity.device &&
    survivingIdentity.inode === identity.inode
    ? {
        kind: "entry",
        partition: partitionForName(candidate.name),
        name: candidate.name,
        device: survivingIdentity.device64,
        inode: survivingIdentity.inode64,
        restarts: 0,
      }
    : null;
}

function runScavengeDirectory(
  parent: CleanupBudget,
  action: (budget: CleanupBudget) => void,
): void {
  const remainingWork = Math.max(
    0,
    parent.maxWork - parent.work - PRIVATE_RUNTIME_CURSOR_RESERVE_WORK,
  );
  const directoryDeadline =
    process.hrtime.bigint() + BigInt(PRIVATE_RUNTIME_DIRECTORY_MAX_MS) * 1_000_000n;
  const scanDeadline =
    parent.deadline > PRIVATE_RUNTIME_CURSOR_RESERVE_NS
      ? parent.deadline - PRIVATE_RUNTIME_CURSOR_RESERVE_NS
      : 0n;
  const budget: CleanupBudget = {
    deadline:
      directoryDeadline < scanDeadline
        ? directoryDeadline
        : scanDeadline < parent.deadline
          ? scanDeadline
          : parent.deadline,
    maxWork: Math.min(PRIVATE_RUNTIME_DIRECTORY_MAX_WORK, remainingWork),
    work: 0,
  };
  try {
    action(budget);
  } finally {
    parent.work += budget.work;
  }
}

function hasScavengeScanBudget(budget: CleanupBudget): boolean {
  return (
    budget.work + PRIVATE_RUNTIME_CURSOR_RESERVE_WORK < budget.maxWork &&
    process.hrtime.bigint() + PRIVATE_RUNTIME_CURSOR_RESERVE_NS < budget.deadline
  );
}

function openScavengeParent(runtimeRoot: string): ScavengeParent | null {
  let descriptor: number | null = null;
  try {
    const canonicalRoot = canonicalPrivateRuntimePath(runtimeRoot);
    descriptor = openSync(
      canonicalRoot,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const stats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeScavengeParent(stats)) throw new Error("private runtime parent invalid");
    const path = privateRuntimeDescriptorPath(canonicalRoot, descriptor);
    const finalStats =
      path === canonicalRoot ? lstatSync(path) : fstatSync(descriptor, { bigint: false });
    if (
      !isPrivateRuntimeScavengeParent(finalStats) ||
      finalStats.dev !== stats.dev ||
      finalStats.ino !== stats.ino
    )
      throw new Error("private runtime parent changed");
    return {
      path,
      descriptor,
      device: stats.dev,
      inode: stats.ino,
      cursor: openScavengeCursorLocation({ path, descriptor, stats }),
    };
  } catch {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
    return null;
  }
}

function isPrivateRuntimeScavengeParent(stats: Stats): boolean {
  return isPrivateRuntimeRootStats(stats);
}

function openScavengeCursorLocation(parent: {
  readonly path: string;
  readonly descriptor: number;
  readonly stats: Stats;
}): ScavengeCursorLocation | null {
  const testRoot =
    process.env.NODE_ENV === "test" ? process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT : undefined;
  if (testRoot !== undefined) {
    return isPrivateRuntimeCursorDirectoryStats(parent.stats)
      ? {
          path: parent.path,
          descriptor: parent.descriptor,
          device: parent.stats.dev,
          inode: parent.stats.ino,
          ownsDescriptor: false,
        }
      : null;
  }
  const configured = privateRuntimeCursorDirectory();
  if (configured === null || !ensurePrivateRuntimeCursorDirectory(configured)) return null;
  let descriptor: number | null = null;
  try {
    descriptor = openSync(
      configured,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const stats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeCursorDirectoryStats(stats)) throw new Error("cursor directory invalid");
    const path = privateRuntimeDescriptorPath(configured, descriptor);
    const pathStats =
      path === configured ? lstatSync(path) : fstatSync(descriptor, { bigint: false });
    if (
      !isPrivateRuntimeCursorDirectoryStats(pathStats) ||
      pathStats.dev !== stats.dev ||
      pathStats.ino !== stats.ino
    )
      throw new Error("cursor directory changed");
    return {
      path,
      descriptor,
      device: stats.dev,
      inode: stats.ino,
      ownsDescriptor: true,
    };
  } catch {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
    return null;
  }
}

function isPrivateRuntimeCursorDirectoryStats(stats: Stats): boolean {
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

function ensurePrivateRuntimeCursorDirectory(path: string): boolean {
  try {
    const parentPath = dirname(path);
    const parentStats = lstatSync(parentPath);
    if (!isPrivateRuntimeCursorParentStats(parentStats)) return false;
    try {
      mkdirSync(path, 0o700);
    } catch (cause: unknown) {
      if (!isErrno(cause, "EEXIST")) return false;
    }
    const stats = lstatSync(path);
    return isPrivateRuntimeCursorDirectoryStats(stats) && (stats.mode & 0o077) === 0;
  } catch {
    return false;
  }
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

function privateRuntimeDescriptorPath(path: string, descriptor: number): string {
  if (process.platform !== "linux") return path;
  const descriptorPath = `/proc/self/fd/${String(descriptor)}`;
  try {
    lstatSync(descriptorPath);
    return descriptorPath;
  } catch {
    return path;
  }
}

function readScavengeEntryIdentity(
  parent: string,
  name: string,
  budget: CleanupBudget,
): {
  readonly device: number;
  readonly inode: number;
  readonly device64: string;
  readonly inode64: string;
} | null {
  try {
    consumeCleanupBudget(budget);
    const stats = lstatSync(join(parent, name), { bigint: true });
    const device = Number(stats.dev);
    const inode = Number(stats.ino);
    return Number.isSafeInteger(device) && Number.isSafeInteger(inode)
      ? { device, inode, device64: String(stats.dev), inode64: String(stats.ino) }
      : null;
  } catch {
    return null;
  }
}

function scavengeCandidate(name: string): ScavengeCandidate | null {
  const runtimeMatch = PRIVATE_RUNTIME_DIRECTORY_PATTERN.exec(name);
  if (runtimeMatch?.[1] !== undefined) {
    const pid = Number(runtimeMatch[1]);
    return Number.isSafeInteger(pid) && pid > 0
      ? { name, kind: "runtime", pid, ownerStartToken: null }
      : null;
  }
  const quarantineMatch = PRIVATE_RUNTIME_QUARANTINE_PATTERN.exec(name);
  if (quarantineMatch?.[1] !== undefined && quarantineMatch[2] !== undefined) {
    const pid = Number(quarantineMatch[1]);
    return Number.isSafeInteger(pid) && pid > 0
      ? { name, kind: "quarantine", pid, ownerStartToken: quarantineMatch[2] }
      : null;
  }
  const legacyQuarantineMatch = PRIVATE_RUNTIME_LEGACY_QUARANTINE_PATTERN.exec(name);
  if (legacyQuarantineMatch?.[1] !== undefined) {
    const pid = Number(legacyQuarantineMatch[1]);
    return Number.isSafeInteger(pid) && pid > 0
      ? { name, kind: "quarantine", pid, ownerStartToken: null }
      : null;
  }
  const ownerlessStagingMatch = PRIVATE_RUNTIME_OWNERLESS_RECLAIM_PATTERN.exec(name);
  if (ownerlessStagingMatch !== null)
    return { name, kind: "ownerless-staging", pid: null, ownerStartToken: null };
  return name.startsWith(PRIVATE_RUNTIME_REMOVE_STAGE_PREFIX)
    ? { name, kind: "removal-stage", pid: null, ownerStartToken: null }
    : null;
}

function recoverScavengeCursorRetiredStages(parent: ScavengeParent, budget: CleanupBudget): void {
  const location = parent.cursor;
  if (location === null || !matchesScavengeCursorLocation(location)) return;
  let directory: ReturnType<typeof opendirSync> | null = null;
  try {
    directory = opendirSync(location.path, { bufferSize: 8 });
    while (hasScavengeScanBudget(budget)) {
      const entry = directory.readSync();
      if (entry === null) return;
      if (!entry.isDirectory() || !PRIVATE_RUNTIME_CURSOR_RETIRED_PATTERN.test(entry.name))
        continue;
      consumeCleanupBudget(budget);
      recoverScavengeCursorRetiredStage(location, entry.name, budget);
    }
  } catch {
    // Crash residue remains until a later bounded startup recovery.
  } finally {
    if (directory !== null) {
      try {
        directory.closeSync();
      } catch {
        // The descriptor may already be closed after a read failure.
      }
    }
  }
}

function recoverScavengeCursorRetiredStage(
  location: ScavengeCursorLocation,
  name: string,
  budget: CleanupBudget,
): void {
  const stagePath = join(location.path, name);
  let stageDescriptor: number | null = null;
  try {
    const stageStats = lstatSync(stagePath);
    if (!stageStats.isDirectory()) return;
    stageDescriptor = openSync(
      stagePath,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const retained = fstatSync(stageDescriptor, { bigint: false });
    if (
      !isPrivateRuntimeDirectoryStats(retained) ||
      retained.dev !== stageStats.dev ||
      retained.ino !== stageStats.ino
    )
      return;
    const entries = readScavengeCursorRetiredEntries(stagePath, budget);
    if (entries === null || entries.some((entry) => entry !== PRIVATE_RUNTIME_CURSOR_FILE)) return;
    const stagedCursor = join(stagePath, PRIVATE_RUNTIME_CURSOR_FILE);
    if (entries.includes(PRIVATE_RUNTIME_CURSOR_FILE)) {
      const stagedStats = lstatSync(stagedCursor);
      if (!isPrivateRuntimeLockStats(stagedStats) || stagedStats.nlink !== 1) return;
      const canonical = inspectScavengeCursorPath(join(location.path, PRIVATE_RUNTIME_CURSOR_FILE));
      if (canonical === "missing") {
        const retired = retirePrivateRuntimeEntry(
          stagedCursor,
          stagedStats.dev,
          stagedStats.ino,
          join(location.path, PRIVATE_RUNTIME_CURSOR_FILE),
          location.descriptor,
          location.device,
          location.inode,
          budget,
          { path: location.path, device: location.device, inode: location.inode },
        );
        if (retired.outcome !== "retired") return;
      } else if (canonical === "valid") {
        consumeCleanupBudget(budget);
        const current = lstatSync(stagedCursor);
        if (current.dev !== stagedStats.dev || current.ino !== stagedStats.ino) return;
        unlinkSync(stagedCursor);
      } else {
        return;
      }
    }
    if (stageDescriptor !== null) closePrivateRuntimeDescriptor(stageDescriptor);
    stageDescriptor = null;
    removePrivateRuntimeDirectoryEntryAttested(
      location.descriptor,
      name,
      { directoryDevice: retained.dev, directoryInode: retained.ino },
      budget,
      stagePath,
    );
  } catch {
    // Preserve a stage whose identity or contents cannot be re-attested.
  } finally {
    if (stageDescriptor !== null) closePrivateRuntimeDescriptor(stageDescriptor);
  }
}

function readScavengeCursorRetiredEntries(
  stagePath: string,
  budget: CleanupBudget,
): readonly string[] | null {
  let directory: ReturnType<typeof opendirSync> | null = null;
  try {
    directory = opendirSync(stagePath, { bufferSize: 4 });
    const entries: string[] = [];
    while (true) {
      consumeCleanupBudget(budget);
      const entry = directory.readSync();
      if (entry === null) return entries;
      entries.push(entry.name);
    }
  } catch {
    return null;
  } finally {
    if (directory !== null) {
      try {
        directory.closeSync();
      } catch {
        // The descriptor may already be closed after a read failure.
      }
    }
  }
}

function isErrno(cause: unknown, code: string): boolean {
  return cause instanceof Error && "code" in cause && cause.code === code;
}
