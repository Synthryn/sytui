import {
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdtempSync,
  openSync,
  opendirSync,
  readSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  type Stats,
} from "node:fs";
import { join } from "node:path";
import {
  PRIVATE_RUNTIME_LOCK_MODE,
  PRIVATE_RUNTIME_NOFOLLOW,
  PRIVATE_RUNTIME_QUARANTINE_PATTERN,
  PRIVATE_RUNTIME_ROOT,
  PRIVATE_RUNTIME_SCAVENGE_MAX_ENTRIES,
  PRIVATE_RUNTIME_SCAVENGE_MAX_MS,
  PRIVATE_RUNTIME_SCAVENGE_MAX_WORK,
  closePrivateRuntimeDescriptor,
  createCleanupBudget,
  hasCleanupBudget,
  isPrivateRuntimeLockStats,
  type CleanupBudget,
} from "./private-runtime-cleanup.ts";
import {
  consumeCleanupBudget,
  currentUserId,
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

export type ScavengeAction = (
  directory: string,
  directoryPid: number,
  budget: CleanupBudget,
) => void;

interface ScavengeParent {
  readonly path: string;
  readonly descriptor: number;
  readonly device: number;
  readonly inode: number;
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
  readonly kind: "runtime" | "quarantine";
  readonly pid: number;
}

interface ScavengeScan {
  readonly anchorFound: boolean;
  readonly reachedEnd: boolean;
  readonly lastEntryName: string | null;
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
    const scan = scanScavengeRoot(
      parent,
      cursor,
      scavengeRuntimeDirectory,
      scavengeRuntimeQuarantine,
      budget,
    );
    let lastEntry: ScavengeCursorEntry | null = null;
    if (!scan.cursorWritten && scan.lastEntryName !== null) {
      const identity = readScavengeEntryIdentity(parent.path, scan.lastEntryName, budget);
      if (identity !== null) lastEntry = { kind: "entry", name: scan.lastEntryName, ...identity };
    }
    if (!scan.anchorFound && scan.reachedEnd) {
      writeScavengeCursor(parent, { kind: "start" }, budget);
      return;
    }
    if (!scan.reachedEnd) {
      if (!scan.cursorWritten && lastEntry !== null) writeScavengeCursor(parent, lastEntry, budget);
      return;
    }
    if (cursor !== null && cursor.kind === "entry" && scan.anchorFound) {
      if (!scan.cursorWritten) writeScavengeCursor(parent, { kind: "start" }, budget);
      return;
    }
    if (!scan.candidateSeen) {
      removeScavengeCursor(parent, budget);
      return;
    }
    if (!scan.cursorWritten && lastEntry !== null) writeScavengeCursor(parent, lastEntry, budget);
  } finally {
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
  let candidateSeen = false;
  let cursorWritten = false;
  try {
    root = opendirSync(parent.path, { bufferSize: 16 });
    let entries = 0;
    while (entries < PRIVATE_RUNTIME_SCAVENGE_MAX_ENTRIES && hasCleanupBudget(budget)) {
      consumeCleanupBudget(budget);
      const entry = root.readSync();
      if (entry === null) {
        reachedEnd = true;
        break;
      }
      entries += 1;
      lastEntryName = entry.name;
      if (!anchorFound) {
        if (cursor?.kind !== "entry" || entry.name !== cursor.name) continue;
        const identity = readScavengeEntryIdentity(parent.path, entry.name, budget);
        if (
          identity === null ||
          identity.device !== cursor.device ||
          identity.inode !== cursor.inode
        )
          continue;
        anchorFound = true;
        continue;
      }
      const candidate = entry.isDirectory() ? scavengeCandidate(entry.name) : null;
      if (candidate === null) continue;
      candidateSeen = true;
      cursorWritten ||= scavengeCandidateEntry(
        parent,
        candidate,
        scavengeRuntimeDirectory,
        scavengeRuntimeQuarantine,
        budget,
      );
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
  return { anchorFound, reachedEnd, lastEntryName, candidateSeen, cursorWritten };
}

function scavengeCandidateEntry(
  parent: ScavengeParent,
  candidate: ScavengeCandidate,
  scavengeRuntimeDirectory: ScavengeAction,
  scavengeRuntimeQuarantine: ScavengeAction,
  budget: CleanupBudget,
): boolean {
  const identity = readScavengeEntryIdentity(parent.path, candidate.name, budget);
  if (identity === null) return false;
  const cursorWritten = writeScavengeCursor(
    parent,
    { kind: "entry", name: candidate.name, ...identity },
    budget,
  );
  try {
    runScavengeDirectory(budget, (directoryBudget) => {
      if (candidate.kind === "runtime")
        scavengeRuntimeDirectory(join(parent.path, candidate.name), candidate.pid, directoryBudget);
      else
        scavengeRuntimeQuarantine(
          join(parent.path, candidate.name),
          candidate.pid,
          directoryBudget,
        );
    });
  } catch {
    // A malformed candidate must not prevent later quarantines from running.
  }
  return cursorWritten;
}

function runScavengeDirectory(
  parent: CleanupBudget,
  action: (budget: CleanupBudget) => void,
): void {
  const remainingWork = Math.max(0, parent.maxWork - parent.work);
  const directoryDeadline =
    process.hrtime.bigint() + BigInt(PRIVATE_RUNTIME_DIRECTORY_MAX_MS) * 1_000_000n;
  const budget: CleanupBudget = {
    deadline: directoryDeadline < parent.deadline ? directoryDeadline : parent.deadline,
    maxWork: Math.min(PRIVATE_RUNTIME_DIRECTORY_MAX_WORK, remainingWork),
    work: 0,
  };
  try {
    action(budget);
  } finally {
    parent.work += budget.work;
  }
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
    return { path, descriptor, device: stats.dev, inode: stats.ino };
  } catch {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
    return null;
  }
}

function isPrivateRuntimeScavengeParent(stats: Stats): boolean {
  const uid = currentUserId();
  if (!stats.isDirectory() || !Number.isSafeInteger(stats.dev) || !Number.isSafeInteger(stats.ino))
    return false;
  const mode = stats.mode & 0o7777;
  return (
    (uid !== null && stats.uid === uid && (mode & 0o077) === 0) ||
    ((mode & 0o1000) !== 0 && (mode & 0o777) === 0o777)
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
    return Number.isSafeInteger(pid) && pid > 0 ? { name, kind: "runtime", pid } : null;
  }
  const quarantineMatch = PRIVATE_RUNTIME_QUARANTINE_PATTERN.exec(name);
  if (quarantineMatch?.[1] === undefined) return null;
  const pid = Number(quarantineMatch[1]);
  return Number.isSafeInteger(pid) && pid > 0 ? { name, kind: "quarantine", pid } : null;
}

function readScavengeCursor(parent: ScavengeParent): ScavengeCursor | null {
  const path = join(parent.path, PRIVATE_RUNTIME_CURSOR_FILE);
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
  const path = join(parent.path, PRIVATE_RUNTIME_CURSOR_FILE);
  let temporaryDirectory: string | null = null;
  let temporaryPath: string | null = null;
  let temporaryDevice: number | null = null;
  let temporaryInode: number | null = null;
  let descriptor: number | null = null;
  let published = false;
  try {
    consumeCleanupBudget(budget);
    if (!matchesScavengeParent(parent)) return false;
    const parentPath = privateRuntimeDescriptorPath(PRIVATE_RUNTIME_ROOT, parent.descriptor);
    temporaryDirectory = mkdtempSync(
      join(parentPath, `${PRIVATE_RUNTIME_CURSOR_TEMP_PREFIX}${String(process.pid)}-`),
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
    if (!matchesScavengeParent(parent)) return false;
    const existing = inspectScavengeCursorPath(path);
    if (existing === "foreign" || existing === "hardlinked") return false;
    renameSync(temporaryPath, path);
    published = true;
    fsyncSync(parent.descriptor);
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
  const path = join(parent.path, PRIVATE_RUNTIME_CURSOR_FILE);
  let descriptor: number | null = null;
  try {
    consumeCleanupBudget(budget);
    if (!matchesScavengeParent(parent)) return;
    descriptor = openSync(path, constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW);
    const stats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(stats) || stats.nlink !== 1) return;
    const pathStats = lstatSync(path);
    if (pathStats.dev !== stats.dev || pathStats.ino !== stats.ino) return;
    unlinkSync(path);
    fsyncSync(parent.descriptor);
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

function isErrno(cause: unknown, code: string): boolean {
  return cause instanceof Error && "code" in cause && cause.code === code;
}
