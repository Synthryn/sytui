import { SHARE_ENV, Worker } from "node:worker_threads";

import { logSuppressedFailure } from "../core/logging.ts";
import { nativeFileFingerprint } from "./native-artifact-load-manifest.ts";
import { mapDelete, mapGet, mapKeys, mapSet, nativeMap, stringKeys } from "./native-map.ts";

// Hashes the binary off the main thread before first paint. The loader still compares the digest
// with the attested one before any native code runs. The worker vouches only for a file whose
// identity (including ctime, which unprivileged processes cannot set) matched throughout.
const SOURCE = `
const { workerData } = require("node:worker_threads");
const { path, identity, shared } = workerData;
const state = new Int32Array(shared, 0, 1);
let result = 2;
try {
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const fingerprint = (fd) => {
  const s = fs.fstatSync(fd, { bigint: true });
  return [s.dev, s.ino, s.mode, s.size, s.mtimeNs, s.ctimeNs].map(String).join(":");
};
  const fd = fs.openSync(path, fs.constants.O_RDONLY | (process.platform === "win32" ? 0 : fs.constants.O_NOFOLLOW));
  try {
    if (fingerprint(fd) === identity) {
      const hash = createHash("sha256");
      const chunk = Buffer.allocUnsafe(1 << 20);
      for (let n = fs.readSync(fd, chunk, 0, chunk.length, null); n > 0; n = fs.readSync(fd, chunk, 0, chunk.length, null))
        hash.update(chunk.subarray(0, n));
      if (fingerprint(fd) === identity) {
        new Uint8Array(shared, 4, 64).set(Buffer.from(hash.digest("hex"), "ascii"));
        result = 1;
      }
    }
  } finally {
    fs.closeSync(fd);
  }
} catch {} finally {
// Always answer, so a failed start costs one ordinary hash, not the full wait.
Atomics.store(state, 0, result);
Atomics.notify(state, 0);
}
`;

/** Longer than any healthy read of the binary; a stalled worker costs one ordinary hash instead. */
const WAIT_MS = 5000;

class Prefetch {
  readonly identity: string;
  readonly state: Int32Array;
  readonly digest: Uint8Array;
  readonly worker: Worker;

  constructor(identity: string, shared: SharedArrayBuffer, worker: Worker) {
    this.identity = identity;
    this.worker = worker;
    this.state = new Int32Array(shared, 0, 1);
    this.digest = new Uint8Array(shared, 4, 64);
  }
}

const prefetches = nativeMap<string, Prefetch>();

export function prefetchArtifactDigest(path: string): void {
  if (mapGet(prefetches, path) instanceof Prefetch) return;
  const identity = nativeFileFingerprint(path);
  if (identity === null) return;
  try {
    const shared = new SharedArrayBuffer(68);
    const worker = new Worker(SOURCE, {
      eval: true,
      env: SHARE_ENV,
      execArgv: [],
      workerData: { path, identity, shared },
    });
    worker.on("error", () => undefined);
    worker.unref();
    mapSet(prefetches, path, new Prefetch(identity, shared, worker));
  } catch (error: unknown) {
    logSuppressedFailure("sytui.native.digest-prefetch-unstarted", error);
  }
}

/** Single use. Undefined when unfinished or the file changed; the caller hashes then. */
export function claimPrefetchedDigest(path: string): string | undefined {
  const claimed = mapGet(prefetches, path);
  if (!(claimed instanceof Prefetch)) return undefined;
  mapDelete(prefetches, path);
  Atomics.wait(claimed.state, 0, 0, WAIT_MS);
  if (Atomics.load(claimed.state, 0) !== 1) return undefined;
  if (nativeFileFingerprint(path) !== claimed.identity) return undefined;
  return String.fromCharCode(...claimed.digest);
}

// For files the memo already vouches for, so a cached start does not read the binary.
export function cancelPrefetchedDigest(path: string): void {
  const claimed = mapGet(prefetches, path);
  if (!(claimed instanceof Prefetch)) return;
  mapDelete(prefetches, path);
  void claimed.worker.terminate();
}

export function prefetchedIdentities(): [string, string][] {
  const out: [string, string][] = [];
  for (const path of stringKeys(mapKeys(prefetches))) {
    const claimed = mapGet(prefetches, path);
    if (claimed instanceof Prefetch) out.push([path, claimed.identity]);
  }
  return out;
}
