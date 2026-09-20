import {
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdtempSync,
  openSync,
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
import type {
  ScavengeCursor,
  ScavengeCursorEntry,
  ScavengeCursorLocation,
  ScavengeParent,
} from "./private-runtime-scavenge.ts";

export const PRIVATE_RUNTIME_CURSOR_FILE = ".sytui-scavenge-cursor" as const;
export const PRIVATE_RUNTIME_CURSOR_BYTES = 512;
export const PRIVATE_RUNTIME_CURSOR_TEMP_PREFIX = ".sytui-scavenge-cursor-" as const;
export const PRIVATE_RUNTIME_CURSOR_HEADER = "sytui-scavenge-cursor-v3" as const;
const PRIVATE_RUNTIME_CURSOR_STATE_HEADER = "sytui-scavenge-cursor-v4" as const;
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

function parseScavengeCursor(value: string): ScavengeCursorRead | null {
  const state = parseScavengeCursorState(value);
  if (state !== null) return state;
  const start = new RegExp(
    `^${PRIVATE_RUNTIME_CURSOR_HEADER}\\npartition=(\\d+)\\nstart\\n$`,
    "u",
  ).exec(value);
  if (start?.[1] !== undefined) {
    const partition = Number(start[1]);
    return Number.isSafeInteger(partition) && partition < PRIVATE_RUNTIME_CURSOR_PARTITIONS
      ? { cursor: { kind: "start", partition }, priorityRetryCursor: null, needsMigration: false }
      : null;
  }
  const match = new RegExp(
    `^${PRIVATE_RUNTIME_CURSOR_HEADER}\\npartition=(\\d+)\\nname=([A-Za-z0-9._-]+)\\ndev=(\\d+)\\nino=(\\d+)\\nrestarts=(\\d+)\\n$`,
    "u",
  ).exec(value);
  if (
    match?.[1] !== undefined &&
    match[2] !== undefined &&
    match[3] !== undefined &&
    match[4] !== undefined &&
    match[5] !== undefined
  ) {
    const partition = Number(match[1]);
    const restarts = Number(match[5]);
    if (
      Number.isSafeInteger(partition) &&
      partition < PRIVATE_RUNTIME_CURSOR_PARTITIONS &&
      Number.isSafeInteger(restarts) &&
      restarts >= 0 &&
      restarts <= PRIVATE_RUNTIME_CURSOR_MAX_RESTARTS
    )
      return {
        cursor: {
          kind: "entry",
          partition,
          name: match[2],
          device: match[3],
          inode: match[4],
          restarts,
        },
        priorityRetryCursor: null,
        needsMigration: false,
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
        device: legacy[2],
        inode: legacy[3],
        restarts: 0,
      },
      priorityRetryCursor: null,
      needsMigration: true,
    };
  return null;
}

function parseScavengeCursorState(value: string): ScavengeCursorRead | null {
  const lines = value.split("\n");
  if (lines.pop() !== "" || lines.shift() !== PRIVATE_RUNTIME_CURSOR_STATE_HEADER) return null;
  const fields = new Map<string, string>();
  for (const line of lines) {
    const separator = line.indexOf("=");
    if (separator <= 0 || fields.has(line.slice(0, separator))) return null;
    fields.set(line.slice(0, separator), line.slice(separator + 1));
  }
  const activeKind = fields.get("active-kind");
  const activePartition = parsePartition(fields.get("active-partition"));
  let cursor: ScavengeCursor | null;
  if (activeKind === "none") {
    if (activePartition !== null) return null;
    cursor = null;
  } else if (activeKind === "start") {
    if (activePartition === null) return null;
    cursor = { kind: "start", partition: activePartition };
  } else if (activeKind === "entry") {
    const entry = parseCursorEntry(fields, "active");
    if (entry === null || activePartition === null || entry.partition !== activePartition)
      return null;
    cursor = entry;
  } else return null;
  const retry = parseCursorEntry(fields, "retry");
  const retryFields = ["retry-partition", "retry-name", "retry-dev", "retry-ino", "retry-restarts"];
  const hasRetry = retryFields.some((field) => fields.has(field));
  if ((hasRetry && retry === null) || (!hasRetry && retry !== null)) return null;
  return { cursor, priorityRetryCursor: retry, needsMigration: false };
}

function parseCursorEntry(fields: Map<string, string>, prefix: string): ScavengeCursorEntry | null {
  const partition = parsePartition(fields.get(`${prefix}-partition`));
  const name = fields.get(`${prefix}-name`);
  const device = fields.get(`${prefix}-dev`);
  const inode = fields.get(`${prefix}-ino`);
  const restartsValue = fields.get(`${prefix}-restarts`);
  if (partition === null || name === undefined || device === undefined || inode === undefined)
    return null;
  const restarts = restartsValue === undefined ? 0 : Number(restartsValue);
  return /^[A-Za-z0-9._-]+$/u.test(name) &&
    /^\d+$/u.test(device) &&
    /^\d+$/u.test(inode) &&
    Number.isSafeInteger(restarts) &&
    restarts >= 0 &&
    restarts <= PRIVATE_RUNTIME_CURSOR_MAX_RESTARTS
    ? { kind: "entry", partition, name, device, inode, restarts }
    : null;
}

function parsePartition(value: string | undefined): number | null {
  if (value === undefined || !/^\d+$/u.test(value)) return null;
  const partition = Number(value);
  return Number.isSafeInteger(partition) && partition < PRIVATE_RUNTIME_CURSOR_PARTITIONS
    ? partition
    : null;
}

function encodeScavengeCursor(
  cursor: ScavengeCursor | null,
  priorityRetryCursor: ScavengeCursorEntry | null,
): Uint8Array {
  if (priorityRetryCursor === null && cursor !== null) {
    const value =
      cursor.kind === "start"
        ? `${PRIVATE_RUNTIME_CURSOR_HEADER}\npartition=${String(cursor.partition)}\nstart\n`
        : `${PRIVATE_RUNTIME_CURSOR_HEADER}\npartition=${String(cursor.partition)}\nname=${cursor.name}\ndev=${cursor.device}\nino=${cursor.inode}\nrestarts=${String(cursor.restarts)}\n`;
    return encodeUtf8(value);
  }
  const active =
    cursor === null
      ? "active-kind=none\n"
      : cursor.kind === "start"
        ? `active-kind=start\nactive-partition=${String(cursor.partition)}\n`
        : `active-kind=entry\nactive-partition=${String(cursor.partition)}\nactive-name=${cursor.name}\nactive-dev=${cursor.device}\nactive-ino=${cursor.inode}\nactive-restarts=${String(cursor.restarts)}\n`;
  const retry =
    priorityRetryCursor === null
      ? ""
      : `retry-partition=${String(priorityRetryCursor.partition)}\nretry-name=${priorityRetryCursor.name}\nretry-dev=${priorityRetryCursor.device}\nretry-ino=${priorityRetryCursor.inode}\nretry-restarts=${String(priorityRetryCursor.restarts)}\n`;
  return encodeUtf8(`${PRIVATE_RUNTIME_CURSOR_STATE_HEADER}\n${active}${retry}`);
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
