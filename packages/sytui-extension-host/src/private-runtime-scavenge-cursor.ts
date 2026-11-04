import {
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdtempSync,
  openSync,
  opendirSync,
  readSync,
  rmdirSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import {
  PRIVATE_RUNTIME_LOCK_MODE,
  PRIVATE_RUNTIME_NOFOLLOW,
  closePrivateRuntimeDescriptor,
  isPrivateRuntimeLockStats,
  isPrivateRuntimeDirectoryStats,
  writePrivateRuntimeBytes,
  type CleanupBudget,
} from "./private-runtime-cleanup.ts";
import {
  consumeCleanupBudget,
  currentUserId,
  isPrivateRuntimeRootStats,
} from "./private-runtime-shared.ts";
import {
  retirePrivateRuntimeEntry,
  type PrivateRuntimeRetirementAuthority,
} from "./private-runtime-retirement.ts";
import { decodeUtf8, encodeUtf8 } from "./trusted-bytes.ts";
import { removePrivateRuntimeDirectoryEntryAttested } from "./private-runtime-staging.ts";
import { relocateScavengeCursorRetiredStage } from "./private-runtime-removal-staging.ts";
import { reconcileScavengeCursorCleanupJournal } from "./private-runtime-cleanup-journal.ts";
import {
  hasScavengeScanBudget,
  processScavengeCandidate,
  type ScavengeAction,
  type ScavengeCandidate,
  type ScavengeScanState,
  type ScavengeCursor,
  type ScavengeCursorEntry,
  type ScavengeCursorLocation,
  type ScavengeGeneration,
  type ScavengeParent,
} from "./private-runtime-scavenge.ts";

export function processActiveScavengeCandidate(
  state: ScavengeScanState,
  parent: ScavengeParent,
  cursor: ScavengeCursor,
  candidate: ScavengeCandidate | null,
  scavengeRuntimeDirectory: ScavengeAction,
  scavengeRuntimeQuarantine: ScavengeAction,
  budget: CleanupBudget,
): void {
  if (candidate === null || !state.anchorFound) return;
  const survived = processScavengeCandidate(
    parent,
    candidate,
    scavengeRuntimeDirectory,
    scavengeRuntimeQuarantine,
    budget,
  );
  if (survived !== null) {
    const nextCursor: ScavengeCursorEntry = {
      ...survived,
      partition: cursor.partition,
      restarts:
        cursor.kind === "entry" && survived.name === cursor.name
          ? Math.min(PRIVATE_RUNTIME_CURSOR_MAX_RESTARTS, cursor.restarts + 1)
          : cursor.kind === "entry"
            ? cursor.restarts
            : 0,
    };
    state.resumeCursor = nextCursor;
    state.activeSurvivor = nextCursor;
  } else if (cursor.kind === "entry" && candidate.name === cursor.name) {
    state.activeSurvivor = null;
    state.resumeCursor = { kind: "start", partition: cursor.partition };
  }
}

export const PRIVATE_RUNTIME_CURSOR_FILE = ".sytui-scavenge-cursor" as const;
export const PRIVATE_RUNTIME_CURSOR_BYTES = 512;
export const PRIVATE_RUNTIME_CURSOR_TEMP_PREFIX = ".sytui-scavenge-cursor-" as const;
export const PRIVATE_RUNTIME_CURSOR_HEADER = "sytui-scavenge-cursor-v3" as const;
export const PRIVATE_RUNTIME_CURSOR_LEGACY_HEADER = "sytui-scavenge-cursor-v2" as const;
export const PRIVATE_RUNTIME_CURSOR_PARTITIONS = 64;
export const PRIVATE_RUNTIME_CURSOR_MAX_RESTARTS = 2;
export const PRIVATE_RUNTIME_CURSOR_RETIRED_PATTERN =
  /^\.sytui-scavenge-cursor-retired-[0-9]+-[A-Za-z0-9]+$/u;

export function partitionForName(name: string): number {
  let hash = 2_166_136_261;
  for (const byte of Buffer.from(name, "utf8")) hash = Math.imul(hash ^ byte, 16_777_619);
  return (hash >>> 0) % PRIVATE_RUNTIME_CURSOR_PARTITIONS;
}

export interface ScavengeCursorRead {
  readonly cursor: ScavengeCursor | null;
  readonly priorityRetryCursor: ScavengeCursorEntry | null;
  readonly needsMigration: boolean;
}

export function readScavengeCursor(parent: ScavengeParent): ScavengeCursorRead {
  const missing = { cursor: null, priorityRetryCursor: null, needsMigration: false } as const;
  const location = parent.cursor;
  if (location === null || !matchesScavengeCursorLocation(location)) return missing;
  const path = join(location.path, PRIVATE_RUNTIME_CURSOR_FILE);
  let descriptor: number | null = null;
  try {
    if (!matchesScavengeParent(parent)) return missing;
    descriptor = openSync(path, constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW);
    const stats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(stats) || stats.nlink !== 1) return missing;
    const bytes = new Uint8Array(PRIVATE_RUNTIME_CURSOR_BYTES);
    const length = readSync(descriptor, bytes, 0, bytes.byteLength, 0);
    if (length <= 0 || length >= bytes.byteLength) return missing;
    return parseScavengeCursor(decodeUtf8(bytes.subarray(0, length))) ?? missing;
  } catch {
    return missing;
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
  }
}

const GENERATION_FIELDS = "(?:token=([0-9a-f]{32})|dev=(\\d+)\\nino=(\\d+))";
const RETRY_GENERATION_FIELDS =
  "(?:retry-token=([0-9a-f]{32})|retry-dev=(\\d+)\\nretry-ino=(\\d+))";
const RETRY_BLOCK = `retry-partition=\\d+\\nretry-name=[A-Za-z0-9._-]+\\n${RETRY_GENERATION_FIELDS}\\nretry-restarts=\\d+\\n`;
const START_CURSOR = new RegExp(
  `^${PRIVATE_RUNTIME_CURSOR_HEADER}\\npartition=(\\d+)\\nstart\\n((?:${RETRY_BLOCK})?)$`,
  "u",
);
const ENTRY_CURSOR = new RegExp(
  `^${PRIVATE_RUNTIME_CURSOR_HEADER}\\npartition=(\\d+)\\nname=([A-Za-z0-9._-]+)\\n${GENERATION_FIELDS}\\nrestarts=(\\d+)\\n((?:${RETRY_BLOCK})?)$`,
  "u",
);
const RETRY_CURSOR = new RegExp(
  `^retry-partition=(\\d+)\\nretry-name=([A-Za-z0-9._-]+)\\n${RETRY_GENERATION_FIELDS}\\nretry-restarts=(\\d+)\\n$`,
  "u",
);

function parseGeneration(
  token: string | undefined,
  device: string | undefined,
  inode: string | undefined,
): ScavengeGeneration | null {
  if (token !== undefined) return { kind: "token", token };
  return device !== undefined && inode !== undefined ? { kind: "legacy", device, inode } : null;
}

function parseScavengeCursor(value: string): ScavengeCursorRead | null {
  const start = START_CURSOR.exec(value);
  if (start?.[1] !== undefined) {
    const partition = Number(start[1]);
    return Number.isSafeInteger(partition) && partition < PRIVATE_RUNTIME_CURSOR_PARTITIONS
      ? {
          cursor: { kind: "start", partition },
          priorityRetryCursor: parseRetryCursor(start[2] ?? ""),
          needsMigration: false,
        }
      : null;
  }
  const match = ENTRY_CURSOR.exec(value);
  if (match?.[1] !== undefined && match[2] !== undefined && match[6] !== undefined) {
    const partition = Number(match[1]);
    const restarts = Number(match[6]);
    const generation = parseGeneration(match[3], match[4], match[5]);
    if (
      generation !== null &&
      Number.isSafeInteger(partition) &&
      partition < PRIVATE_RUNTIME_CURSOR_PARTITIONS &&
      Number.isSafeInteger(restarts) &&
      restarts >= 0 &&
      restarts <= PRIVATE_RUNTIME_CURSOR_MAX_RESTARTS
    )
      return {
        cursor: { kind: "entry", partition, name: match[2], generation, restarts },
        priorityRetryCursor: parseRetryCursor(match[7] ?? ""),
        needsMigration: generation.kind === "legacy",
      };
  }
  const legacy = new RegExp(
    `^${PRIVATE_RUNTIME_CURSOR_LEGACY_HEADER}\\nname=([A-Za-z0-9._-]+)\\ndev=(\\d+)\\nino=(\\d+)\\n$`,
    "u",
  ).exec(value);
  if (legacy?.[1] !== undefined && legacy[2] !== undefined && legacy[3] !== undefined)
    return {
      cursor: {
        kind: "entry",
        partition: partitionForName(legacy[1]),
        name: legacy[1],
        generation: { kind: "legacy", device: legacy[2], inode: legacy[3] },
        restarts: 0,
      },
      priorityRetryCursor: null,
      needsMigration: true,
    };
  return null;
}

function parseRetryCursor(value: string): ScavengeCursorEntry | null {
  if (value === "") return null;
  const match = RETRY_CURSOR.exec(value);
  if (match?.[2] === undefined) return null;
  const partition = Number(match[1]);
  const restarts = Number(match[6]);
  const generation = parseGeneration(match[3], match[4], match[5]);
  return generation !== null &&
    Number.isSafeInteger(partition) &&
    partition < PRIVATE_RUNTIME_CURSOR_PARTITIONS &&
    Number.isSafeInteger(restarts) &&
    restarts >= 0 &&
    restarts <= PRIVATE_RUNTIME_CURSOR_MAX_RESTARTS
    ? { kind: "entry", partition, name: match[2], generation, restarts }
    : null;
}

function encodeGeneration(generation: ScavengeGeneration, prefix: string): string {
  return generation.kind === "token"
    ? `${prefix}token=${generation.token}\n`
    : `${prefix}dev=${generation.device}\n${prefix}ino=${generation.inode}\n`;
}

function encodeScavengeCursor(
  cursor: ScavengeCursor | null,
  priorityRetryCursor: ScavengeCursorEntry | null,
): Uint8Array {
  const effectiveCursor =
    cursor ??
    (priorityRetryCursor === null
      ? null
      : { ...priorityRetryCursor, restarts: Math.max(1, priorityRetryCursor.restarts) });
  if (effectiveCursor === null) throw new Error("cursor missing");
  const value =
    effectiveCursor.kind === "start"
      ? `${PRIVATE_RUNTIME_CURSOR_HEADER}\npartition=${String(effectiveCursor.partition)}\nstart\n${encodeRetryCursor(priorityRetryCursor)}`
      : `${PRIVATE_RUNTIME_CURSOR_HEADER}\npartition=${String(effectiveCursor.partition)}\nname=${effectiveCursor.name}\n${encodeGeneration(effectiveCursor.generation, "")}restarts=${String(effectiveCursor.restarts)}\n${encodeRetryCursor(priorityRetryCursor)}`;
  return encodeUtf8(value);
}

function encodeRetryCursor(cursor: ScavengeCursorEntry | null): string {
  return cursor === null
    ? ""
    : `retry-partition=${String(cursor.partition)}\nretry-name=${cursor.name}\n${encodeGeneration(cursor.generation, "retry-")}retry-restarts=${String(cursor.restarts)}\n`;
}

export function writeScavengeCursor(
  parent: ScavengeParent,
  cursor: ScavengeCursor | null,
  budget: CleanupBudget,
  priorityRetryCursor: ScavengeCursorEntry | null = null,
): boolean {
  const location = parent.cursor;
  if (location === null || !matchesScavengeCursorLocation(location)) return false;
  let temporary: CursorTemporary | null = null;
  let retired: CursorRetiredStage | null = null;
  let published = false;
  try {
    temporary = createCursorTemporary(location, cursor, priorityRetryCursor, budget);
    if (temporary === null) return false;
    const path = join(location.path, PRIVATE_RUNTIME_CURSOR_FILE);
    const existing = inspectScavengeCursorPath(path);
    if (existing === "foreign" || existing === "hardlinked") return false;
    if (existing === "valid") {
      retired = retireExistingCursor(parent, location, path, budget);
      if (retired === null) return false;
    }
    published = publishCursorTemporary(parent, location, path, temporary, budget);
    return published;
  } catch {
    return false;
  } finally {
    cleanupCursorPublication(temporary, retired, published);
  }
}

interface CursorTemporary {
  readonly directory: string;
  readonly path: string;
  readonly device: number;
  readonly inode: number;
}

interface CursorRetiredStage {
  readonly directory: string;
  readonly descriptor: number;
}

function createCursorTemporary(
  location: ScavengeCursorLocation,
  cursor: ScavengeCursor | null,
  priorityRetryCursor: ScavengeCursorEntry | null,
  budget: CleanupBudget,
): CursorTemporary | null {
  consumeCleanupBudget(budget);
  const directory = mkdtempSync(
    join(location.path, `${PRIVATE_RUNTIME_CURSOR_TEMP_PREFIX}${String(process.pid)}-`),
  );
  const path = join(directory, PRIVATE_RUNTIME_CURSOR_FILE);
  let descriptor: number | null = null;
  let completed = false;
  try {
    descriptor = openSync(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | PRIVATE_RUNTIME_NOFOLLOW,
      PRIVATE_RUNTIME_LOCK_MODE,
    );
    const stats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(stats) || stats.nlink !== 1) return null;
    const bytes = encodeScavengeCursor(cursor, priorityRetryCursor);
    writePrivateRuntimeBytes(descriptor, bytes);
    closePrivateRuntimeDescriptor(descriptor);
    descriptor = null;
    const temporaryStats = lstatSync(path);
    const result =
      isPrivateRuntimeLockStats(temporaryStats) &&
      temporaryStats.dev === stats.dev &&
      temporaryStats.ino === stats.ino
        ? { directory, path, device: stats.dev, inode: stats.ino }
        : null;
    completed = result !== null;
    return result;
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
    if (!completed) {
      try {
        unlinkSync(path);
        rmdirSync(directory);
      } catch {
        // Preserve an uncertain temporary for the bounded recovery pass.
      }
    }
  }
}

function retireExistingCursor(
  parent: ScavengeParent,
  location: ScavengeCursorLocation,
  path: string,
  budget: CleanupBudget,
): CursorRetiredStage | null {
  const existingStats = lstatSync(path);
  const directory = mkdtempSync(
    join(location.path, `${PRIVATE_RUNTIME_CURSOR_TEMP_PREFIX}retired-${String(process.pid)}-`),
  );
  const descriptor = openSync(
    directory,
    constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
  );
  let retained = false;
  try {
    const stats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeDirectoryStats(stats)) return null;
    const retired = retirePrivateRuntimeEntry(
      path,
      existingStats.dev,
      existingStats.ino,
      join(directory, PRIVATE_RUNTIME_CURSOR_FILE),
      descriptor,
      stats.dev,
      stats.ino,
      budget,
      cursorRetirementAuthority(location),
      {
        path: location.path,
        descriptor: location.descriptor,
        device: location.device,
        inode: location.inode,
      },
    );
    const result = retired.outcome === "retired" ? { directory, descriptor } : null;
    retained = result !== null;
    return result;
  } finally {
    if (!retained) {
      closePrivateRuntimeDescriptor(descriptor);
      try {
        rmdirSync(directory);
      } catch {
        // Preserve an uncertain temporary for the bounded recovery pass.
      }
    }
  }
}

function publishCursorTemporary(
  parent: ScavengeParent,
  location: ScavengeCursorLocation,
  path: string,
  temporary: CursorTemporary,
  budget: CleanupBudget,
): boolean {
  if (!matchesScavengeParent(parent) || !matchesScavengeCursorLocation(location)) return false;
  const locationStats = fstatSync(location.descriptor, { bigint: false });
  const retired = retirePrivateRuntimeEntry(
    temporary.path,
    temporary.device,
    temporary.inode,
    path,
    location.descriptor,
    locationStats.dev,
    locationStats.ino,
    budget,
    cursorRetirementAuthority(location),
  );
  if (retired.outcome !== "retired") return false;
  fsyncSync(location.descriptor);
  return true;
}

function cursorRetirementAuthority(
  location: ScavengeCursorLocation,
): PrivateRuntimeRetirementAuthority {
  return { path: location.path, device: location.device, inode: location.inode };
}

function cleanupCursorPublication(
  temporary: CursorTemporary | null,
  retired: CursorRetiredStage | null,
  published: boolean,
): void {
  if (temporary !== null && !published) {
    try {
      const stats = lstatSync(temporary.path);
      if (stats.dev === temporary.device && stats.ino === temporary.inode)
        unlinkSync(temporary.path);
    } catch {
      // A replaced or missing temporary cursor is never followed or removed.
    }
  }
  if (temporary !== null) {
    try {
      rmdirSync(temporary.directory);
    } catch {
      // A failed publish leaves only a private, uniquely-created temp path.
    }
  }
  if (retired !== null) {
    closePrivateRuntimeDescriptor(retired.descriptor);
    if (published) {
      try {
        unlinkSync(join(retired.directory, PRIVATE_RUNTIME_CURSOR_FILE));
        rmdirSync(retired.directory);
      } catch {
        // Retain the stage for the next crash-safe recovery pass.
      }
    }
  }
}

type ScavengeCursorPathState = "missing" | "valid" | "foreign" | "hardlinked";

export function inspectScavengeCursorPath(path: string): ScavengeCursorPathState {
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

export function removeScavengeCursor(parent: ScavengeParent, budget: CleanupBudget): void {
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
      isPrivateRuntimeRootStats(stats) && stats.dev === parent.device && stats.ino === parent.inode
    );
  } catch {
    return false;
  }
}

export function matchesScavengeCursorLocation(location: ScavengeCursorLocation): boolean {
  try {
    const stats = fstatSync(location.descriptor, { bigint: false });
    const uid = currentUserId();
    return (
      isPrivateRuntimeDirectoryStats(stats) &&
      uid !== null &&
      stats.uid === uid &&
      (stats.mode & 0o077) === 0 &&
      stats.dev === location.device &&
      stats.ino === location.inode
    );
  } catch {
    return false;
  }
}

function isErrno(cause: unknown, code: string): boolean {
  return cause instanceof Error && "code" in cause && cause.code === code;
}

export function recoverScavengeCursorRetiredStages(
  parent: ScavengeParent,
  budget: CleanupBudget,
): void {
  const location = parent.cursor;
  if (
    location === null ||
    !matchesScavengeCursorLocation(location) ||
    (process.platform === "linux" && !hasScavengeScanBudget(budget))
  )
    return;
  let directory: ReturnType<typeof opendirSync> | null = null;
  try {
    if (process.platform === "linux" && !reconcileScavengeCursorCleanupJournal(location)) return;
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
    try {
      directory?.closeSync();
    } catch {
      // The descriptor may already be closed after a read error.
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
    if (entries.length !== 0) {
      const stagedCursor = join(stagePath, PRIVATE_RUNTIME_CURSOR_FILE);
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
        if (process.platform !== "linux") {
          consumeCleanupBudget(budget);
          const current = lstatSync(stagedCursor);
          if (current.dev !== stagedStats.dev || current.ino !== stagedStats.ino) return;
          unlinkSync(stagedCursor);
        }
      } else return;
    }
    if (process.platform === "linux") {
      relocateScavengeCursorRetiredStage(location, name, stageDescriptor, budget);
      return;
    }
    closePrivateRuntimeDescriptor(stageDescriptor);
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
    try {
      directory?.closeSync();
    } catch {
      // The descriptor may already be closed after a read error.
    }
  }
}
