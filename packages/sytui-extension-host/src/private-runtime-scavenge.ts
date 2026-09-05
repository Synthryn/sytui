import {
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  opendirSync,
  readSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  type Stats,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  PRIVATE_RUNTIME_LOCK_MODE,
  PRIVATE_RUNTIME_LEGACY_QUARANTINE_PATTERN,
  PRIVATE_RUNTIME_NOFOLLOW,
  PRIVATE_RUNTIME_OWNERLESS_RECLAIM_PATTERN,
  PRIVATE_RUNTIME_QUARANTINE_PATTERN,
  PRIVATE_RUNTIME_REMOVE_STAGE_PREFIX,
  PRIVATE_RUNTIME_ROOT,
  PRIVATE_RUNTIME_SCAVENGE_MAX_ENTRIES,
  PRIVATE_RUNTIME_SCAVENGE_MAX_MS,
  PRIVATE_RUNTIME_SCAVENGE_MAX_WORK,
  closePrivateRuntimeDescriptor,
  createCleanupBudget,
  isPrivateRuntimeLockStats,
  reclaimPrivateRuntimeRemovalStage,
  reclaimPrivateRuntimeOwnerlessStaging,
  type CleanupBudget,
} from "./private-runtime-cleanup.ts";
import {
  consumeCleanupBudget,
  currentUserId,
  isPrivateRuntimeRootStats,
  privateRuntimeCursorDirectory,
  writePrivateRuntimeBytes,
} from "./private-runtime-shared.ts";
import { decodeUtf8, encodeUtf8 } from "./trusted-bytes.ts";

const PRIVATE_RUNTIME_DIRECTORY_MAX_WORK = PRIVATE_RUNTIME_SCAVENGE_MAX_WORK;
const PRIVATE_RUNTIME_DIRECTORY_MAX_MS = PRIVATE_RUNTIME_SCAVENGE_MAX_MS;
const PRIVATE_RUNTIME_DIRECTORY_PATTERN = /^sytui-node-worker-(\d+)-[A-Za-z0-9]+$/u;
const PRIVATE_RUNTIME_CURSOR_FILE = ".sytui-scavenge-cursor";
const PRIVATE_RUNTIME_CURSOR_BYTES = 512;
const PRIVATE_RUNTIME_CURSOR_TEMP_PREFIX = ".sytui-scavenge-cursor-";
const PRIVATE_RUNTIME_CURSOR_HEADER = "sytui-scavenge-cursor-v2";
const PRIVATE_RUNTIME_CURSOR_RESERVE_WORK = 8;
const PRIVATE_RUNTIME_CURSOR_RESERVE_NS = 25_000_000n;

export type ScavengeAction = (
  directory: string,
  directoryPid: number,
  budget: CleanupBudget,
  ownerStartToken: string | null,
) => void;

interface ScavengeParent {
  readonly path: string;
  readonly descriptor: number;
  readonly device: number;
  readonly inode: number;
  readonly cursor: ScavengeCursorLocation | null;
}

interface ScavengeCursorLocation {
  readonly path: string;
  readonly descriptor: number;
  readonly device: number;
  readonly inode: number;
  readonly ownsDescriptor: boolean;
}

interface ScavengeCursorEntry {
  readonly kind: "entry";
  readonly name: string;
  readonly device: number;
  readonly inode: number;
}

interface ScavengeCursorStart {
  readonly kind: "start";
}

type ScavengeCursor = ScavengeCursorEntry | ScavengeCursorStart;

interface ScavengeCandidate {
  readonly name: string;
  readonly kind: "runtime" | "quarantine" | "ownerless-staging" | "removal-stage";
  readonly pid: number | null;
  readonly ownerStartToken: string | null;
}

interface ScavengeScan {
  readonly anchorFound: boolean;
  readonly reachedEnd: boolean;
  readonly lastEntryName: string | null;
  readonly resumeCursor: ScavengeCursor;
  readonly candidateSeen: boolean;
  readonly cursorWritten: boolean;
}

export function scavengePrivateRuntimeDirectories(
  scavengeRuntimeDirectory: ScavengeAction,
  scavengeRuntimeQuarantine: ScavengeAction,
): void {
  const budget = createCleanupBudget(
    PRIVATE_RUNTIME_SCAVENGE_MAX_WORK,
    PRIVATE_RUNTIME_SCAVENGE_MAX_MS,
  );
  const parent = openScavengeParent();
  if (parent === null) return;
  try {
    const cursor = readScavengeCursor(parent);
    let scan = scanScavengeRoot(
      parent,
      cursor,
      scavengeRuntimeDirectory,
      scavengeRuntimeQuarantine,
      budget,
    );
    if (
      cursor?.kind === "entry" &&
      scan.anchorFound &&
      scan.reachedEnd &&
      hasScavengeScanBudget(budget)
    ) {
      scan = scanScavengeRoot(
        parent,
        { kind: "start" },
        scavengeRuntimeDirectory,
        scavengeRuntimeQuarantine,
        budget,
      );
    }
    if (cursor?.kind === "entry" && !scan.anchorFound) {
      if (scan.reachedEnd && !scan.candidateSeen) {
        removeScavengeCursor(parent, budget);
        return;
      }
      writeScavengeCursor(parent, { kind: "start" }, budget);
      return;
    }
    let resumeCursor = scan.resumeCursor;
    if (!scan.cursorWritten && scan.lastEntryName !== null) {
      const identity = readScavengeEntryIdentity(parent.path, scan.lastEntryName, budget);
      if (identity !== null)
        resumeCursor = { kind: "entry", name: scan.lastEntryName, ...identity };
    }
    if (scan.reachedEnd && cursor !== null && cursor.kind === "entry" && scan.anchorFound) {
      resumeCursor = { kind: "start" };
    }
    if (scan.reachedEnd && !scan.candidateSeen) {
      removeScavengeCursor(parent, budget);
      return;
    }
    if (!scan.cursorWritten || !sameScavengeCursor(scan.resumeCursor, resumeCursor))
      writeScavengeCursor(parent, resumeCursor, budget);
  } finally {
    if (parent.cursor?.ownsDescriptor === true)
      closePrivateRuntimeDescriptor(parent.cursor.descriptor);
    closePrivateRuntimeDescriptor(parent.descriptor);
  }
}

function scanScavengeRoot(
  parent: ScavengeParent,
  cursor: ScavengeCursor | null,
  scavengeRuntimeDirectory: ScavengeAction,
  scavengeRuntimeQuarantine: ScavengeAction,
  budget: CleanupBudget,
): ScavengeScan {
  let root: ReturnType<typeof opendirSync> | null = null;
  let anchorFound = cursor === null || cursor.kind === "start";
  let reachedEnd = false;
  let lastEntryName: string | null = null;
  let resumeCursor: ScavengeCursor = { kind: "start" };
  let candidateSeen = false;
  let cursorWritten = false;
  try {
    root = opendirSync(parent.path, { bufferSize: 16 });
    let entries = 0;
    while (entries < PRIVATE_RUNTIME_SCAVENGE_MAX_ENTRIES && hasScavengeScanBudget(budget)) {
      consumeCleanupBudget(budget);
      const entry = root.readSync();
      if (entry === null) {
        reachedEnd = true;
        break;
      }
      entries += 1;
      if (
        entry.name !== PRIVATE_RUNTIME_CURSOR_FILE &&
        !entry.name.startsWith(PRIVATE_RUNTIME_CURSOR_TEMP_PREFIX)
      )
        lastEntryName = entry.name;
      if (!anchorFound && cursor?.kind === "entry" && entry.name === cursor.name) {
        const identity = readScavengeEntryIdentity(parent.path, entry.name, budget);
        if (
          identity !== null &&
          identity.device === cursor.device &&
          identity.inode === cursor.inode
        ) {
          anchorFound = true;
          resumeCursor = { kind: "entry", name: entry.name, ...identity };
          cursorWritten ||= writeScavengeCursor(parent, resumeCursor, budget);
          continue;
        }
      }
      const candidate = entry.isDirectory() ? scavengeCandidate(entry.name) : null;
      if (!anchorFound) {
        if (candidate !== null) candidateSeen = true;
        continue;
      }
      if (candidate === null) continue;
      candidateSeen = true;
      const identity = readScavengeEntryIdentity(parent.path, candidate.name, budget);
      if (identity === null) continue;
      const survived = scavengeCandidateEntry(
        parent,
        candidate,
        identity,
        scavengeRuntimeDirectory,
        scavengeRuntimeQuarantine,
        budget,
      );
      if (survived !== null) {
        resumeCursor = survived;
        if (writeScavengeCursor(parent, resumeCursor, budget)) cursorWritten = true;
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
  return { anchorFound, reachedEnd, lastEntryName, resumeCursor, candidateSeen, cursorWritten };
}

function scavengeCandidateEntry(
  parent: ScavengeParent,
  candidate: ScavengeCandidate,
  identity: { readonly device: number; readonly inode: number },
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
    ? { kind: "entry", name: candidate.name, ...survivingIdentity }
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

function openScavengeParent(): ScavengeParent | null {
  let descriptor: number | null = null;
  try {
    descriptor = openSync(
      PRIVATE_RUNTIME_ROOT,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const stats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeScavengeParent(stats)) throw new Error("private runtime parent invalid");
    const path = privateRuntimeDescriptorPath(PRIVATE_RUNTIME_ROOT, descriptor);
    const finalStats =
      path === PRIVATE_RUNTIME_ROOT ? lstatSync(path) : fstatSync(descriptor, { bigint: false });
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
): { readonly device: number; readonly inode: number } | null {
  try {
    consumeCleanupBudget(budget);
    const stats = lstatSync(join(parent, name));
    return Number.isSafeInteger(stats.dev) && Number.isSafeInteger(stats.ino)
      ? { device: stats.dev, inode: stats.ino }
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

function readScavengeCursor(parent: ScavengeParent): ScavengeCursor | null {
  const location = parent.cursor;
  if (location === null || !matchesScavengeCursorLocation(location)) return null;
  const path = join(location.path, PRIVATE_RUNTIME_CURSOR_FILE);
  let descriptor: number | null = null;
  try {
    if (!matchesScavengeParent(parent)) return null;
    descriptor = openSync(path, constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW);
    const stats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(stats) || stats.nlink !== 1) return null;
    const bytes = new Uint8Array(PRIVATE_RUNTIME_CURSOR_BYTES);
    const length = readSync(descriptor, bytes, 0, bytes.byteLength, 0);
    if (length <= 0 || length >= bytes.byteLength) return null;
    return parseScavengeCursor(decodeUtf8(bytes.subarray(0, length)));
  } catch {
    return null;
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
  }
}

function parseScavengeCursor(value: string): ScavengeCursor | null {
  if (value === `${PRIVATE_RUNTIME_CURSOR_HEADER}\nstart\n`) return { kind: "start" };
  const match = new RegExp(
    `^${PRIVATE_RUNTIME_CURSOR_HEADER}\\nname=([A-Za-z0-9._-]+)\\ndev=(\\d+)\\nino=(\\d+)\\n$`,
    "u",
  ).exec(value);
  if (match?.[1] === undefined || match[2] === undefined || match[3] === undefined) return null;
  const device = Number(match[2]);
  const inode = Number(match[3]);
  return Number.isSafeInteger(device) && Number.isSafeInteger(inode)
    ? { kind: "entry", name: match[1], device, inode }
    : null;
}

function writeScavengeCursor(
  parent: ScavengeParent,
  cursor: ScavengeCursor,
  budget: CleanupBudget,
): boolean {
  const location = parent.cursor;
  if (location === null || !matchesScavengeCursorLocation(location)) return false;
  const path = join(location.path, PRIVATE_RUNTIME_CURSOR_FILE);
  let temporaryDirectory: string | null = null;
  let temporaryPath: string | null = null;
  let temporaryDevice: number | null = null;
  let temporaryInode: number | null = null;
  let descriptor: number | null = null;
  let published = false;
  try {
    consumeCleanupBudget(budget);
    if (!matchesScavengeParent(parent)) return false;
    temporaryDirectory = mkdtempSync(
      join(location.path, `${PRIVATE_RUNTIME_CURSOR_TEMP_PREFIX}${String(process.pid)}-`),
    );
    temporaryPath = join(temporaryDirectory, PRIVATE_RUNTIME_CURSOR_FILE);
    descriptor = openSync(
      temporaryPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | PRIVATE_RUNTIME_NOFOLLOW,
      PRIVATE_RUNTIME_LOCK_MODE,
    );
    const stats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(stats) || stats.nlink !== 1) return false;
    temporaryDevice = stats.dev;
    temporaryInode = stats.ino;
    const bytes =
      cursor.kind === "start"
        ? `${PRIVATE_RUNTIME_CURSOR_HEADER}\nstart\n`
        : `${PRIVATE_RUNTIME_CURSOR_HEADER}\nname=${cursor.name}\ndev=${String(cursor.device)}\nino=${String(cursor.inode)}\n`;
    writePrivateRuntimeBytes(descriptor, encodeUtf8(bytes));
    closePrivateRuntimeDescriptor(descriptor);
    descriptor = null;
    const temporaryStats = lstatSync(temporaryPath);
    if (
      !isPrivateRuntimeLockStats(temporaryStats) ||
      temporaryStats.dev !== temporaryDevice ||
      temporaryStats.ino !== temporaryInode
    )
      return false;
    if (!matchesScavengeParent(parent) || !matchesScavengeCursorLocation(location)) return false;
    const existing = inspectScavengeCursorPath(path);
    if (existing === "foreign" || existing === "hardlinked") return false;
    renameSync(temporaryPath, path);
    published = true;
    fsyncSync(location.descriptor);
    return true;
  } catch {
    // Cursor state is an optimization; cleanup remains safe without it.
    return false;
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
    if (!published && temporaryPath !== null) {
      try {
        const stats = lstatSync(temporaryPath);
        if (stats.dev === temporaryDevice && stats.ino === temporaryInode)
          unlinkSync(temporaryPath);
      } catch {
        // A replaced or missing temporary cursor is never followed or removed.
      }
    }
    if (temporaryDirectory !== null) {
      try {
        rmdirSync(temporaryDirectory);
      } catch {
        // A failed publish leaves only a private, uniquely-created temp path.
      }
    }
  }
}

type ScavengeCursorPathState = "missing" | "valid" | "foreign" | "hardlinked";

function inspectScavengeCursorPath(path: string): ScavengeCursorPathState {
  let descriptor: number | null = null;
  try {
    descriptor = openSync(path, constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW);
    const stats = fstatSync(descriptor, { bigint: false });
    if (stats.nlink !== 1) return "hardlinked";
    return isPrivateRuntimeLockStats(stats) ? "valid" : "foreign";
  } catch (cause: unknown) {
    return isErrno(cause, "ENOENT") ? "missing" : "foreign";
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
  }
}

function removeScavengeCursor(parent: ScavengeParent, budget: CleanupBudget): void {
  const location = parent.cursor;
  if (location === null) return;
  const path = join(location.path, PRIVATE_RUNTIME_CURSOR_FILE);
  let descriptor: number | null = null;
  try {
    consumeCleanupBudget(budget);
    if (!matchesScavengeParent(parent) || !matchesScavengeCursorLocation(location)) return;
    descriptor = openSync(path, constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW);
    const stats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(stats) || stats.nlink !== 1) return;
    const pathStats = lstatSync(path);
    if (pathStats.dev !== stats.dev || pathStats.ino !== stats.ino) return;
    unlinkSync(path);
    fsyncSync(location.descriptor);
  } catch {
    // A missing or replaced cursor must never affect runtime cleanup.
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
  }
}

function matchesScavengeParent(parent: ScavengeParent): boolean {
  try {
    const stats = fstatSync(parent.descriptor, { bigint: false });
    return (
      isPrivateRuntimeScavengeParent(stats) &&
      stats.dev === parent.device &&
      stats.ino === parent.inode
    );
  } catch {
    return false;
  }
}

function matchesScavengeCursorLocation(location: ScavengeCursorLocation): boolean {
  try {
    const stats = fstatSync(location.descriptor, { bigint: false });
    return (
      isPrivateRuntimeCursorDirectoryStats(stats) &&
      stats.dev === location.device &&
      stats.ino === location.inode
    );
  } catch {
    return false;
  }
}

function sameScavengeCursor(first: ScavengeCursor, second: ScavengeCursor): boolean {
  if (first.kind !== second.kind) return false;
  if (first.kind === "start" || second.kind === "start") return true;
  return (
    first.name === second.name && first.device === second.device && first.inode === second.inode
  );
}

function isErrno(cause: unknown, code: string): boolean {
  return cause instanceof Error && "code" in cause && cause.code === code;
}
