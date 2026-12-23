import { once } from "node:events";
import {
  appendFileSync,
  chmodSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Worker } from "node:worker_threads";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyArtifactIntegrity } from "../../src/host/native-artifact.ts";
import {
  claimPrefetchedDigest,
  prefetchArtifactDigest,
} from "../../src/host/native-digest-prefetch.ts";
import { sha256Hex } from "../../src/host/native-hash.ts";
import { createNativeManifestFixture, testArtifactFailure } from "./native-support.ts";
import type * as NativeLoader from "../../src/host/native-loader.ts";

const GENUINE = "genuine native bytes";
// Another size: on Linux two writes within one clock tick carry the same timestamps.
const CHANGED = `${GENUINE}, changed`;
const STAMP = new Date(1_000_000_000_000);

/** Resolves once the worker has exited, so claiming never depends on the production wait limit. */
async function prefetchFinished(path: string): Promise<void> {
  const spawned = new Promise<Worker>((resolve) => process.once("worker", resolve));
  prefetchArtifactDigest(path);
  const worker = await spawned;
  worker.ref();
  await once(worker, "exit");
}

describe("native digest prefetch", () => {
  let root = "";
  let artifact = "";

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sytui-digest-prefetch-"));
    artifact = join(root, "native.node");
    writeFileSync(artifact, GENUINE);
  });

  afterEach(() => {
    claimPrefetchedDigest(artifact);
    rmSync(root, { recursive: true, force: true });
  });

  const verify = (sha256: string) =>
    verifyArtifactIntegrity(
      artifact,
      { path: "dist/native/native.node", napiVersion: 4, sha256 },
      testArtifactFailure,
    );

  it("hands the loader the digest of an unchanged file, once", async () => {
    await prefetchFinished(artifact);
    expect(claimPrefetchedDigest(artifact)).toBe(sha256Hex(Buffer.from(GENUINE)));
    expect(claimPrefetchedDigest(artifact)).toBeUndefined();
  });

  it("still compares the prefetched digest with the attested one", async () => {
    await prefetchFinished(artifact);
    expect(verify(sha256Hex(Buffer.from(GENUINE)))).toBeNull();
    await prefetchFinished(artifact);
    expect(() => verify("0".repeat(64))).toThrowError(/INTEGRITY_FAILED.*does not match/u);
  });

  it("refuses a binary that was already tampered with when the prefetch started", () => {
    const attested = sha256Hex(Buffer.from(GENUINE));
    writeFileSync(artifact, "tampered native bytes");
    prefetchArtifactDigest(artifact);
    expect(() => verify(attested)).toThrowError(/INTEGRITY_FAILED/u);
  });

  it("refuses a binary rewritten after the prefetch started, even with the size and mtime restored", () => {
    const attested = sha256Hex(Buffer.from(GENUINE));
    utimesSync(artifact, STAMP, STAMP);
    const { ctimeNs } = statSync(artifact, { bigint: true });
    prefetchArtifactDigest(artifact);
    // Same size and mtime: only the ctime can tell, so rewrite until the filesystem clock moved.
    do {
      writeFileSync(artifact, "X".repeat(GENUINE.length));
      utimesSync(artifact, STAMP, STAMP);
    } while (statSync(artifact, { bigint: true }).ctimeNs === ctimeNs);
    expect(() => verify(attested)).toThrowError(/INTEGRITY_FAILED/u);
  });

  it("does not vouch for a file that changed after the prefetch started", () => {
    prefetchArtifactDigest(artifact);
    writeFileSync(artifact, CHANGED);
    expect(claimPrefetchedDigest(artifact)).toBeUndefined();
  });

  it("does not vouch for a file changed after the worker finished hashing it", async () => {
    await prefetchFinished(artifact);
    writeFileSync(artifact, CHANGED);
    expect(claimPrefetchedDigest(artifact)).toBeUndefined();
  });

  it("refuses a binary whose mode changed after the prefetch started", () => {
    prefetchArtifactDigest(artifact);
    chmodSync(artifact, 0o755);
    expect(claimPrefetchedDigest(artifact)).toBeUndefined();
  });

  it("answers only for the path it hashed", async () => {
    await prefetchFinished(artifact);
    expect(claimPrefetchedDigest(join(root, "other.node"))).toBeUndefined();
    expect(claimPrefetchedDigest(artifact)).toBe(sha256Hex(Buffer.from(GENUINE)));
  });

  it("has nothing to hand over for a missing file", () => {
    const missing = join(root, "missing.node");
    prefetchArtifactDigest(missing);
    expect(claimPrefetchedDigest(missing)).toBeUndefined();
  });

  it("loads an untouched package and refuses a tampered binary at the first load", async () => {
    const fixture = createNativeManifestFixture();
    try {
      const genuine = await vi.importActual<typeof NativeLoader>(fixture.loaderUrl);
      expect(() => genuine.loadNativeBinding()).not.toThrow();

      const tampered = await vi.importActual<typeof NativeLoader>(`${fixture.loaderUrl}?tampered`);
      const native = join(fixture.root, "dist/native");
      for (const name of readdirSync(native).filter((file) => file.endsWith(".node")))
        appendFileSync(join(native, name), "x");
      expect(() => tampered.loadNativeBinding()).toThrowError(
        expect.objectContaining({ code: "SYTUI_NATIVE_ARTIFACT_INTEGRITY_FAILED" }),
      );
    } finally {
      fixture.dispose();
    }
  });
});
