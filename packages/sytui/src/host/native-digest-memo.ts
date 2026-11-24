import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { logSuppressedFailure } from "../core/logging.ts";
import { isRecord } from "../runtime/guards.ts";
import { nativeFileFingerprint } from "./native-artifact-load-manifest.ts";
import { mapGet, mapKeys, mapSet, nativeMap, stringKeys } from "./native-map.ts";
import { sha256Hex } from "./native-hash.ts";

/**
 * A persistent memo of verified file digests: `path -> "<identity> <sha256>"`. The loader may skip
 * hashing a file whose identity (device, inode, mode, size, mtime, ctime) is exactly the one it
 * was verified under and whose attested digest equals the remembered one. A file that changes in
 * any way changes its ctime, which no unprivileged process can set, so the memo never vouches for
 * different bytes; the identity is also taken before and after the read, so a file that changes
 * while it is read is hashed.
 */
interface Memo {
  readonly file: string;
  readonly entries: Map<string, string>;
  dirty: boolean;
}

const MEMO_VERSION = 1;
let active: Memo | undefined;
let processMemoFile: string | undefined;

/**
 * Names the memo file for every native load of this process that does not name its own (none
 * when undefined). Several parts of the host load the binding on their own, and the first load of
 * a start is not the one that carries the app's settings, so the file has to be known process-wide.
 */
export function rememberDigestsIn(file: string | undefined): void {
  processMemoFile = file;
}

/** The memo file is trusted only when this user alone can write it and the directory holding it. */
function trustedOwner(file: string): boolean {
  const uid = process.getuid?.();
  if (uid === undefined) return false;
  const stats = lstatSync(file, { throwIfNoEntry: false });
  const directory = lstatSync(dirname(file), { throwIfNoEntry: false });
  return (
    stats !== undefined &&
    directory !== undefined &&
    stats.isFile() &&
    stats.uid === uid &&
    (stats.mode & 0o077) === 0 &&
    directory.isDirectory() &&
    directory.uid === uid &&
    (directory.mode & 0o022) === 0
  );
}

function loadEntries(file: string): Map<string, string> {
  const entries = nativeMap<string, string>();
  try {
    if (!trustedOwner(file)) return entries;
    const value: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!isRecord(value) || value.version !== MEMO_VERSION || !isRecord(value.files))
      return entries;
    for (const [path, pair] of Object.entries(value.files)) {
      if (typeof pair === "string") mapSet(entries, path, pair);
    }
  } catch (error: unknown) {
    logSuppressedFailure("sytui.native.digest-memo-unreadable", error);
    return nativeMap<string, string>();
  }
  return entries;
}

function saveEntries(memo: Memo): void {
  try {
    mkdirSync(dirname(memo.file), { recursive: true, mode: 0o700 });
    const files: Record<string, string> = {};
    for (const path of stringKeys(mapKeys(memo.entries))) {
      const pair = mapGet(memo.entries, path);
      if (typeof pair === "string") files[path] = pair;
    }
    const body = JSON.stringify({ version: MEMO_VERSION, files });
    const temporary = `${memo.file}.${process.pid}.tmp`;
    writeFileSync(temporary, body, { mode: 0o600 });
    renameSync(temporary, memo.file);
  } catch (error: unknown) {
    // Without a saved memo the next start hashes again; nothing else depends on it.
    logSuppressedFailure("sytui.native.digest-memo-unsaved", error);
  }
}

/** Runs `run` with the memo at `file` (else the process memo, else none) consulted by `verifiedDigest`. */
export function withDigestMemo<T>(file: string | undefined, run: () => T): T {
  const target = file ?? processMemoFile;
  if (target === undefined || active !== undefined) return run();
  const memo: Memo = { file: target, entries: loadEntries(target), dirty: false };
  active = memo;
  try {
    return run();
  } finally {
    active = undefined;
    if (memo.dirty) saveEntries(memo);
  }
}

/** The identity to pass to `verifiedDigest`; take it before reading the file. */
export function digestIdentity(path: string): string | null {
  return active === undefined ? null : nativeFileFingerprint(path);
}

/**
 * The sha256 of `bytes`, read from `path` after `identity` was taken. When the memo holds this
 * identity verified against `expected`, the hash is skipped and `expected` is returned; otherwise
 * the bytes are hashed and, when they match `expected` on an unchanged file, remembered.
 */
export function verifiedDigest(
  path: string,
  identity: string | null,
  bytes: Uint8Array,
  expected: string,
): string {
  const memo = active;
  if (memo === undefined) return sha256Hex(bytes);
  const stable = identity !== null && identity === nativeFileFingerprint(path);
  if (stable && mapGet(memo.entries, path) === `${identity} ${expected}`) return expected;
  const actual = sha256Hex(bytes);
  if (stable && actual === expected) {
    mapSet(memo.entries, path, `${identity} ${actual}`);
    memo.dirty = true;
  }
  return actual;
}
