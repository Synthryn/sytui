import {
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  opendirSync,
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
  reclaimPrivateRuntimeRemovalStage,
  reclaimPrivateRuntimeOwnerlessStaging,
  type CleanupBudget,
} from "./private-runtime-cleanup.ts";
import {
  candidateOfGenerationTokenName,
  generationEntryMissing,
  readGenerationRecord,
  reclaimOrphanGenerationToken,
  removeGenerationToken,
  tokenizeLegacyGeneration,
} from "./private-runtime-generation.ts";
import {
  canonicalPrivateRuntimePath,
  consumeCleanupBudget,
  currentUserId,
  isPrivateRuntimeRootStats,
  privateRuntimeCursorDirectory,
} from "./private-runtime-shared.ts";
import {
  defaultScavengeRuntimeRoot,
  ensureScavengeRootMarker,
  PRIVATE_RUNTIME_SCAVENGE_ROOT_MARKER,
  removeScavengeRootMarker,
} from "./private-runtime-scavenge-root.ts";
import {
  PRIVATE_RUNTIME_CURSOR_FILE,
  PRIVATE_RUNTIME_CURSOR_MAX_RESTARTS,
  PRIVATE_RUNTIME_CURSOR_PARTITIONS,
  PRIVATE_RUNTIME_CURSOR_TEMP_PREFIX,
  partitionForName,
  readScavengeCursor,
  writeScavengeCursor,
  removeScavengeCursor,
  inspectScavengeCursorPath,
  recoverScavengeCursorRetiredStages,
  processActiveScavengeCandidate,
} from "./private-runtime-scavenge-cursor.ts";

const PRIVATE_RUNTIME_DIRECTORY_MAX_WORK = PRIVATE_RUNTIME_SCAVENGE_MAX_WORK;
const PRIVATE_RUNTIME_DIRECTORY_MAX_MS = PRIVATE_RUNTIME_SCAVENGE_MAX_MS;
const PRIVATE_RUNTIME_DIRECTORY_PATTERN = /^sytui-node-worker-(\d+)-[A-Za-z0-9]+$/u;
const PRIVATE_RUNTIME_CURSOR_RESERVE_WORK = 8;
const PRIVATE_RUNTIME_CURSOR_RESERVE_NS = 25_000_000n;
const PRIVATE_RUNTIME_SCAVENGE_MAX_PRIORITY_ENTRIES = 64;
const PRIVATE_RUNTIME_SCAVENGE_MAX_ORPHAN_TOKENS = 16;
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

/** `token` is the immutable generation record; `legacy` is an unmigrated dev/inode cursor. */
export type ScavengeGeneration =
  | { readonly kind: "token"; readonly token: string }
  | { readonly kind: "legacy"; readonly device: string; readonly inode: string };

export interface ScavengeCursorEntry {
  readonly kind: "entry";
  readonly partition: number;
  readonly name: string;
  readonly generation: ScavengeGeneration;
  readonly restarts: number;
}

interface ScavengeEntryIdentity {
  readonly device: number;
  readonly inode: number;
  readonly device64: string;
  readonly inode64: string;
  readonly token: string | null;
}

export interface ScavengeCursorStart {
  readonly kind: "start";
  readonly partition: number;
}

export type ScavengeCursor = ScavengeCursorEntry | ScavengeCursorStart;

export interface ScavengeCandidate {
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
  readonly restartFromStart: boolean;
}

export interface ScavengeScanState {
  anchorFound: boolean;
  resumeCursor: ScavengeCursor;
  activeSurvivor: ScavengeCursorEntry | null;
  priorityEntries: number;
  priorityRetryCursor: ScavengeCursorEntry | null;
  restartFromStart: boolean;
}

type ScavengeAnchorDecision = "skip" | "process" | "stop";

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
  const state: ScavengeScanState = {
    anchorFound: cursor.kind === "start",
    resumeCursor: cursor,
    activeSurvivor: cursor.kind === "entry" ? cursor : null,
    priorityEntries: 0,
    priorityRetryCursor: null,
    restartFromStart: false,
  };
  const priorityBudget = createPriorityBudget(budget);
  const priorityProcessed = new Set<string>();
  consumePersistedPriorityRetry(
    state,
    parent,
    persistedPriorityRetryCursor,
    scavengeRuntimeDirectory,
    scavengeRuntimeQuarantine,
    budget,
    priorityBudget,
    priorityProcessed,
  );
  let reachedEnd = false;
  let root: ReturnType<typeof opendirSync> | null = null;
  try {
    root = opendirSync(parent.path, { bufferSize: 16 });
    let partitionEntries = 0;
    let orphanTokens = 0;
    while (
      partitionEntries < PRIVATE_RUNTIME_SCAVENGE_MAX_ENTRIES &&
      hasScavengeScanBudget(budget)
    ) {
      const entry = root.readSync();
      if (entry === null) {
        reachedEnd = true;
        break;
      }
      if (candidateOfGenerationTokenName(entry.name) !== null) {
        if (orphanTokens < PRIVATE_RUNTIME_SCAVENGE_MAX_ORPHAN_TOKENS) {
          orphanTokens += 1;
          consumeCleanupBudget(budget);
          reclaimOrphanGenerationToken(parent.path, entry.name);
        }
        continue;
      }
      if (isScavengeStateEntry(entry.name)) continue;
      const candidate = entry.isDirectory() ? scavengeCandidate(entry.name) : null;
      if (partitionForName(entry.name) !== cursor.partition) {
        const priority = processPriorityScanEntry(
          parent,
          entry.name,
          candidate,
          scavengeRuntimeDirectory,
          scavengeRuntimeQuarantine,
          budget,
          priorityBudget,
          priorityProcessed,
          state.priorityEntries,
        );
        state.priorityEntries = priority.nextEntries;
        if (priority.survived !== null) state.priorityRetryCursor = priority.survived;
        continue;
      }
      partitionEntries += 1;
      consumeCleanupBudget(budget);
      const decision = processScavengeAnchor(state, parent, cursor, entry.name, candidate, budget);
      if (decision === "stop") break;
      if (decision === "skip") continue;
      processActiveScavengeCandidate(
        state,
        parent,
        cursor,
        candidate,
        scavengeRuntimeDirectory,
        scavengeRuntimeQuarantine,
        budget,
      );
    }
  } catch {
    // A bounded scavenger leaves unresolved entries for the next process.
  } finally {
    try {
      root?.closeSync();
    } catch {
      // The root descriptor may already have been closed after a read error.
    }
  }
  if (!state.anchorFound && cursor.kind === "entry") state.activeSurvivor = null;
  return {
    anchorFound: state.anchorFound,
    reachedEnd,
    resumeCursor: state.resumeCursor,
    priorityRetryCursor: state.priorityRetryCursor,
    activeSurvivor: state.activeSurvivor,
    restartFromStart: state.restartFromStart,
  };
}

function isScavengeStateEntry(name: string): boolean {
  return (
    name === PRIVATE_RUNTIME_CURSOR_FILE ||
    name.startsWith(PRIVATE_RUNTIME_CURSOR_TEMP_PREFIX) ||
    name === PRIVATE_RUNTIME_SCAVENGE_ROOT_MARKER
  );
}

function consumePersistedPriorityRetry(
  state: ScavengeScanState,
  parent: ScavengeParent,
  retry: ScavengeCursorEntry | null,
  scavengeRuntimeDirectory: ScavengeAction,
  scavengeRuntimeQuarantine: ScavengeAction,
  budget: CleanupBudget,
  priorityBudget: CleanupBudget,
  priorityProcessed: Set<string>,
): void {
  if (retry === null) return;
  const candidate = scavengeCandidate(retry.name);
  const identity =
    candidate === null
      ? null
      : readScavengeEntryIdentity(parent.path, candidate.name, priorityBudget);
  if (
    candidate === null ||
    identity === null ||
    !matchesScavengeGeneration(identity, retry.generation)
  )
    return;
  priorityProcessed.add(candidate.name);
  state.priorityEntries = 1;
  state.priorityRetryCursor = scavengeCandidateEntry(
    parent,
    candidate,
    identity,
    scavengeRuntimeDirectory,
    scavengeRuntimeQuarantine,
    priorityBudget,
  );
  budget.work += priorityBudget.work;
}

function processScavengeAnchor(
  state: ScavengeScanState,
  parent: ScavengeParent,
  cursor: ScavengeCursor,
  name: string,
  candidate: ScavengeCandidate | null,
  budget: CleanupBudget,
): ScavengeAnchorDecision {
  if (state.anchorFound || cursor.kind !== "entry") return "process";
  if (name !== cursor.name) return "skip";
  const anchor = resolveScavengeAnchor(parent, cursor, name, budget);
  if (anchor.kind === "before") {
    state.activeSurvivor = null;
    return "skip";
  }
  if (anchor.kind === "restart" || anchor.kind === "rotate") {
    state.activeSurvivor = null;
    state.restartFromStart = anchor.kind === "restart";
    state.resumeCursor = anchor.cursor;
    return "stop";
  }
  state.anchorFound = true;
  state.resumeCursor = anchor.cursor;
  return anchor.kind === "anchor" ? "skip" : "process";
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
  if (identity !== null && matchesScavengeGeneration(identity, cursor.generation))
    return {
      kind: cursor.restarts === 0 ? "anchor" : "retry",
      cursor: {
        kind: "entry",
        partition: cursor.partition,
        name,
        generation: attestScavengeGeneration(parent.path, name, identity, budget),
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

export function processScavengeCandidate(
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
  identity: ScavengeEntryIdentity,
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
  if (survivingIdentity === null) {
    if (generationEntryMissing(parent.path, candidate.name))
      removeGenerationToken(parent.path, candidate.name);
    return null;
  }
  if (
    survivingIdentity.device !== identity.device ||
    survivingIdentity.inode !== identity.inode ||
    survivingIdentity.token !== identity.token
  )
    return null;
  return {
    kind: "entry",
    partition: partitionForName(candidate.name),
    name: candidate.name,
    generation: attestScavengeGeneration(parent.path, candidate.name, survivingIdentity, budget),
    restarts: 0,
  };
}

function matchesScavengeGeneration(
  identity: ScavengeEntryIdentity,
  generation: ScavengeGeneration,
): boolean {
  return generation.kind === "token"
    ? identity.token === generation.token
    : identity.device64 === generation.device && identity.inode64 === generation.inode;
}

/**
 * Resolve the generation a cursor should persist for an attested entry. A markerless legacy
 * entry is tokenized once, bounded to this single entry, with its dev/inode identity
 * attested before and after the token is created; otherwise it keeps a legacy cursor.
 */
function attestScavengeGeneration(
  parent: string,
  name: string,
  identity: ScavengeEntryIdentity,
  budget: CleanupBudget,
): ScavengeGeneration {
  if (identity.token !== null) return { kind: "token", token: identity.token };
  consumeCleanupBudget(budget);
  if (tokenizeLegacyGeneration(parent, name) !== null) {
    const tokenized = readScavengeEntryIdentity(parent, name, budget);
    if (
      tokenized !== null &&
      tokenized.token !== null &&
      tokenized.device64 === identity.device64 &&
      tokenized.inode64 === identity.inode64
    )
      return { kind: "token", token: tokenized.token };
  }
  return { kind: "legacy", device: identity.device64, inode: identity.inode64 };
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

export function hasScavengeScanBudget(budget: CleanupBudget): boolean {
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

function isErrno(cause: unknown, code: string): boolean {
  return cause instanceof Error && "code" in cause && cause.code === code;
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
): ScavengeEntryIdentity | null {
  try {
    consumeCleanupBudget(budget);
    const stats = lstatSync(join(parent, name), { bigint: true });
    // Token read between two lstats: the generation is attested only if the entry did not change.
    consumeCleanupBudget(budget);
    const token = readGenerationRecord(parent, name)?.token ?? null;
    const after = lstatSync(join(parent, name), { bigint: true });
    if (after.dev !== stats.dev || after.ino !== stats.ino) return null;
    const device = Number(stats.dev);
    const inode = Number(stats.ino);
    return Number.isSafeInteger(device) && Number.isSafeInteger(inode)
      ? { device, inode, device64: String(stats.dev), inode64: String(stats.ino), token }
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
