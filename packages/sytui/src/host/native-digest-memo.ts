import { logSuppressedFailure } from "../core/logging.ts";
import { isRecord } from "../runtime/guards.ts";
import {
  identityProvesContent,
  readPrivateFile,
  writePrivateFile,
} from "../runtime/private-file.ts";
import { nativeFileFingerprint } from "./native-artifact-load-manifest.ts";
import { mapGet, mapKeys, mapSet, nativeMap, stringKeys } from "./native-map.ts";
import { cancelPrefetchedDigest, prefetchedIdentities } from "./native-digest-prefetch.ts";
import { sha256Hex } from "./native-hash.ts";

// `path -> "<identity> <sha256>"`. A matching identity (checked around the read too) means the same
// bytes, but only for files where `identityProvesContent` holds; the others are always hashed.
interface Memo {
  readonly file: string;
  readonly entries: Map<string, string>;
  dirty: boolean;
}

const MEMO_VERSION = 1;
let active: Memo | undefined;
let processMemoFile: string | undefined;

/**
 * Sets the memo file for loads that name none. Parts of the host load the binding on their own,
 * often before the app's settings arrive, so the file has to be process-wide.
 */
export function rememberDigestsIn(file: string | undefined): void {
  processMemoFile = file;
  if (file === undefined) return;
  // The prefetch starts at import, before the memo is known; stop it for files the memo vouches for.
  const pending = prefetchedIdentities();
  if (pending.length === 0) return;
  const entries = loadEntries(file);
  for (const [path, identity] of pending) {
    if (String(mapGet(entries, path)).startsWith(`${identity} `)) cancelPrefetchedDigest(path);
  }
}

function loadEntries(file: string): Map<string, string> {
  const entries = nativeMap<string, string>();
  try {
    const text = readPrivateFile(file, (reason) =>
      logSuppressedFailure("sytui.native.digest-memo-refused", reason),
    );
    if (text === undefined) return entries;
    const value: unknown = JSON.parse(text);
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
    const files: Record<string, string> = {};
    for (const path of stringKeys(mapKeys(memo.entries))) {
      const pair = mapGet(memo.entries, path);
      if (typeof pair === "string") files[path] = pair;
    }
    writePrivateFile(memo.file, JSON.stringify({ version: MEMO_VERSION, files }));
  } catch (error: unknown) {
    // Without a saved memo the next start hashes again; nothing else depends on it.
    logSuppressedFailure("sytui.native.digest-memo-unsaved", error);
  }
}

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

/** The identity to pass to `verifiedDigest`, null when it proves nothing; take it before reading. */
export function digestIdentity(path: string): string | null {
  return active === undefined || !identityProvesContent(path) ? null : nativeFileFingerprint(path);
}

/**
 * Whether the memo already vouches for `path` under `expected`: the file is exactly what was
 * verified (same identity before and after this check), so reading it to hash it is not needed.
 */
export function digestRemembered(path: string, identity: string | null, expected: string): boolean {
  const memo = active;
  return (
    memo !== undefined &&
    identity !== null &&
    mapGet(memo.entries, path) === `${identity} ${expected}` &&
    identity === nativeFileFingerprint(path)
  );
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
