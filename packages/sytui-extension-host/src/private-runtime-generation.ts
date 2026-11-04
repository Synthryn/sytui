import { randomBytes } from "node:crypto";
import {
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  rmdirSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import {
  PRIVATE_RUNTIME_NOFOLLOW,
  PRIVATE_RUNTIME_ROOT,
  closePrivateRuntimeDescriptor,
  currentUserId,
  isErrno,
  writePrivateRuntimeBytes,
} from "./private-runtime-shared.ts";
import { decodeUtf8, encodeUtf8 } from "./trusted-bytes.ts";

/**
 * A generation token is an immutable, random, owner-only sibling record
 * `.sytui-generation-<candidate>` that is created before its candidate directory is
 * published. Cursors persist name+token, never inode numbers, so inode reuse or directory
 * reordering can never make a different directory resolve as an earlier cursor entry.
 */
export const PRIVATE_RUNTIME_GENERATION_PREFIX = ".sytui-generation-" as const;
export const PRIVATE_RUNTIME_GENERATION_HEADER = "sytui-generation-v1\n" as const;
export const PRIVATE_RUNTIME_GENERATION_BYTES = 64;
export const PRIVATE_RUNTIME_GENERATION_MODE = 0o600;
const TOKEN_HEX = 32;
const NAME_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const CREATE_ATTEMPTS = 16;
const RECORD_PATTERN = /^sytui-generation-v1\n([0-9a-f]{32})\n(\d{10})\n$/u;

export interface GenerationRecord {
  readonly token: string;
  readonly creatorPid: number;
}

export function generationTokenName(candidate: string): string {
  return `${PRIVATE_RUNTIME_GENERATION_PREFIX}${candidate}`;
}

export function candidateOfGenerationTokenName(entry: string): string | null {
  return entry.startsWith(PRIVATE_RUNTIME_GENERATION_PREFIX) &&
    entry.length > PRIVATE_RUNTIME_GENERATION_PREFIX.length
    ? entry.slice(PRIVATE_RUNTIME_GENERATION_PREFIX.length)
    : null;
}

function encodeRecord(token: string, creatorPid: number): Uint8Array {
  const bytes = encodeUtf8(
    `${PRIVATE_RUNTIME_GENERATION_HEADER}${token}\n${String(creatorPid).padStart(10, "0")}\n`,
  );
  if (bytes.byteLength !== PRIVATE_RUNTIME_GENERATION_BYTES)
    throw new Error("private runtime generation record has an invalid size");
  return bytes;
}

function randomSuffix(): string {
  const bytes = randomBytes(6);
  let suffix = "";
  for (const byte of bytes) suffix += NAME_ALPHABET.charAt(byte % NAME_ALPHABET.length);
  return suffix;
}

/** Create the token record exclusively. Returns the record, or null when one already exists. */
function createGenerationRecord(parentPath: string, candidate: string): GenerationRecord | null {
  const record: GenerationRecord = {
    token: randomBytes(TOKEN_HEX / 2).toString("hex"),
    creatorPid: process.pid,
  };
  const path = join(parentPath, generationTokenName(candidate));
  let descriptor: number | null = null;
  try {
    descriptor = openSync(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | PRIVATE_RUNTIME_NOFOLLOW,
      PRIVATE_RUNTIME_GENERATION_MODE,
    );
    writePrivateRuntimeBytes(descriptor, encodeRecord(record.token, record.creatorPid));
    return record;
  } catch (cause: unknown) {
    if (descriptor === null && isErrno(cause, "EEXIST")) return null;
    if (descriptor !== null) {
      closePrivateRuntimeDescriptor(descriptor);
      descriptor = null;
      unlinkQuietly(path);
    }
    throw cause;
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
  }
}

function unlinkQuietly(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // The scavenger reclaims an orphan token whose creator is gone.
  }
}

/**
 * Read a token record with no-follow descriptor attestation. Returns null for missing,
 * foreign, wrong-mode, linked, resized or malformed records.
 */
export function readGenerationRecord(
  parentPath: string,
  candidate: string,
): GenerationRecord | null {
  let descriptor: number | null = null;
  try {
    descriptor = openSync(
      join(parentPath, generationTokenName(candidate)),
      constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const stats = fstatSync(descriptor, { bigint: false });
    const uid = currentUserId();
    if (
      !stats.isFile() ||
      uid === null ||
      stats.uid !== uid ||
      (stats.mode & 0o777) !== PRIVATE_RUNTIME_GENERATION_MODE ||
      stats.nlink !== 1 ||
      stats.size !== PRIVATE_RUNTIME_GENERATION_BYTES
    )
      return null;
    const bytes = new Uint8Array(PRIVATE_RUNTIME_GENERATION_BYTES + 1);
    const length = readSync(descriptor, bytes, 0, bytes.byteLength, 0);
    if (length !== PRIVATE_RUNTIME_GENERATION_BYTES) return null;
    const match = RECORD_PATTERN.exec(decodeUtf8(bytes.subarray(0, length)));
    if (match?.[1] === undefined || match[2] === undefined) return null;
    return { token: match[1], creatorPid: Number(match[2]) };
  } catch {
    return null;
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
  }
}

export function removeGenerationToken(parentPath: string, candidate: string): void {
  unlinkQuietly(join(parentPath, generationTokenName(candidate)));
}

/**
 * Create `<prefix><random>` as an owner-only directory whose token record already exists.
 * The token is created first, the directory is published second, and the pair is
 * re-attested afterwards; a failed attestation unpublishes the directory.
 */
export function createGenerationDirectory(parentPath: string, prefix: string): string {
  for (let attempt = 0; attempt < CREATE_ATTEMPTS; attempt += 1) {
    const candidate = `${prefix}${randomSuffix()}`;
    const record = createGenerationRecord(parentPath, candidate);
    if (record === null) continue;
    const path = join(parentPath, candidate);
    try {
      mkdirSync(path, { mode: 0o700 });
    } catch (cause: unknown) {
      removeGenerationToken(parentPath, candidate);
      if (isErrno(cause, "EEXIST")) continue;
      throw cause;
    }
    try {
      const before = lstatSync(path);
      const attested = readGenerationRecord(parentPath, candidate);
      const after = lstatSync(path);
      if (
        !before.isDirectory() ||
        attested?.token !== record.token ||
        before.dev !== after.dev ||
        before.ino !== after.ino
      )
        throw new Error("private runtime generation changed while it was published");
    } catch (cause: unknown) {
      try {
        rmdirSync(path);
      } catch {
        // A replaced entry is not ours to remove.
      }
      removeGenerationToken(parentPath, candidate);
      throw cause;
    }
    return path;
  }
  throw new Error("private runtime generation name space is exhausted");
}

/**
 * Create a removal stage. Stages directly under the scavenged runtime root are scavenger
 * candidates and receive a token; stages under any other parent are invisible to the
 * scavenger, and a sibling record there would violate that parent's content invariants.
 */
export function createRemovalStageDirectory(
  parentPath: string,
  parent: { readonly dev: number; readonly ino: number },
  prefix: string,
): string {
  let root: { readonly dev: number; readonly ino: number };
  try {
    root = lstatSync(PRIVATE_RUNTIME_ROOT);
  } catch {
    return mkdtempSync(join(parentPath, prefix));
  }
  return root.dev === parent.dev && root.ino === parent.ino
    ? createGenerationDirectory(parentPath, prefix)
    : mkdtempSync(join(parentPath, prefix));
}

/**
 * Tokenize a legacy markerless directory whose identity is attested before and after the
 * token is created. Returns the token record, or null when the entry changed or the record
 * could not be created.
 */
export function tokenizeLegacyGeneration(
  parentPath: string,
  candidate: string,
): GenerationRecord | null {
  try {
    const before = lstatSync(join(parentPath, candidate));
    if (!before.isDirectory()) return null;
    const created = createGenerationRecord(parentPath, candidate);
    const record = created ?? readGenerationRecord(parentPath, candidate);
    const after = lstatSync(join(parentPath, candidate));
    if (record !== null && after.dev === before.dev && after.ino === before.ino) return record;
    if (created !== null) removeGenerationToken(parentPath, candidate);
    return null;
  } catch {
    return null;
  }
}

/** True when the creator process is this process or certainly gone. */
export function isGenerationCreatorGone(creatorPid: number): boolean {
  if (creatorPid === process.pid) return true;
  if (!Number.isSafeInteger(creatorPid) || creatorPid <= 0) return true;
  try {
    process.kill(creatorPid, 0);
    return false;
  } catch (cause: unknown) {
    return isErrno(cause, "ESRCH");
  }
}

export function generationEntryMissing(parentPath: string, candidate: string): boolean {
  try {
    lstatSync(join(parentPath, candidate));
    return false;
  } catch (cause: unknown) {
    return isErrno(cause, "ENOENT");
  }
}

/** Remove a token whose candidate was never published or is gone, once its creator is gone. */
export function reclaimOrphanGenerationToken(parentPath: string, tokenName: string): void {
  const candidate = candidateOfGenerationTokenName(tokenName);
  if (candidate === null || !generationEntryMissing(parentPath, candidate)) return;
  const record = readGenerationRecord(parentPath, candidate);
  if (record === null || isGenerationCreatorGone(record.creatorPid))
    removeGenerationToken(parentPath, candidate);
}
