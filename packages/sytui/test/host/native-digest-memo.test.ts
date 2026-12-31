import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Worker } from "node:worker_threads";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  digestIdentity,
  digestRemembered,
  rememberDigestsIn,
  verifiedDigest,
  withDigestMemo,
} from "../../src/host/native-digest-memo.js";
import { loadNativeBinding } from "../../src/host/native-loader.js";
import { sha256Hex } from "../../src/host/native-hash.js";
import {
  claimPrefetchedDigest,
  prefetchArtifactDigest,
} from "../../src/host/native-digest-prefetch.js";

const STAMP = new Date(1_000_000_000_000);

/** Same length and mtime as before: only the ctime can tell, so rewrite until its clock moved. */
function swapKeepingStat(path: string): void {
  const { ctimeNs } = statSync(path, { bigint: true });
  do {
    writeFileSync(path, "swapped"); // same length as "genuine"
    utimesSync(path, STAMP, STAMP);
  } while (statSync(path, { bigint: true }).ctimeNs === ctimeNs);
}

describe("verified digest memo", () => {
  let root = "";
  let artifact = "";
  let memoFile = "";

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sytui-digest-memo-"));
    mkdirSync(join(root, "cache"), { mode: 0o700 });
    artifact = join(root, "artifact.node");
    memoFile = join(root, "cache", "digests.json");
    writeFileSync(artifact, "genuine");
    utimesSync(artifact, STAMP, STAMP);
  });

  afterEach(() => {
    rememberDigestsIn(undefined);
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  /** What the loader does for one file: identity, read, digest. `read` is the bytes it reads. */
  function verify(read: string): string {
    const identity = digestIdentity(artifact);
    return verifiedDigest(artifact, identity, Buffer.from(read), sha256Hex(Buffer.from("genuine")));
  }

  it("hashes without a memo and remembers a verified file between runs", () => {
    expect(verify("tampered")).toBe(sha256Hex(Buffer.from("tampered")));
    withDigestMemo(memoFile, () => verify("genuine"));
    expect(statSync(memoFile).mode & 0o777).toBe(0o600);
    // Unchanged file: the remembered digest stands in for hashing (the bytes handed in are not read).
    expect(withDigestMemo(memoFile, () => verify("not even hashed"))).toBe(
      sha256Hex(Buffer.from("genuine")),
    );
  });

  it("lets the loader skip reading a file the memo vouches for, until it changes", () => {
    const genuine = sha256Hex(Buffer.from("genuine"));
    const remembered = (): boolean => digestRemembered(artifact, digestIdentity(artifact), genuine);
    expect(withDigestMemo(memoFile, remembered)).toBe(false);
    withDigestMemo(memoFile, () => verify("genuine"));
    expect(remembered()).toBe(false); // no memo is active outside a load
    expect(withDigestMemo(memoFile, remembered)).toBe(true);
    swapKeepingStat(artifact);
    expect(withDigestMemo(memoFile, remembered)).toBe(false);
  });

  it("hashes a file that changed in place even when size and mtime are restored", () => {
    withDigestMemo(memoFile, () => verify("genuine"));
    swapKeepingStat(artifact);
    expect(withDigestMemo(memoFile, () => verify("swapped"))).toBe(
      sha256Hex(Buffer.from("swapped")),
    );
  });

  it("never remembers bytes that fail their attested digest", () => {
    withDigestMemo(memoFile, () => verify("tampered"));
    expect(withDigestMemo(memoFile, () => verify("tampered"))).toBe(
      sha256Hex(Buffer.from("tampered")),
    );
  });

  it("ignores a memo file other users could have written", () => {
    withDigestMemo(memoFile, () => verify("genuine"));
    chmodSync(memoFile, 0o666);
    expect(withDigestMemo(memoFile, () => verify("tampered"))).toBe(
      sha256Hex(Buffer.from("tampered")),
    );
  });

  it("logs why a memo file is ignored, and nothing while there is none", () => {
    const log = join(root, "events.jsonl");
    vi.stubEnv("SYTUI_LOG", `warn,file=${log}`);
    withDigestMemo(memoFile, () => verify("genuine"));
    chmodSync(memoFile, 0o666);
    withDigestMemo(memoFile, () => verify("genuine"));
    const records = readFileSync(log, "utf8").trim().split("\n");
    expect(records.map((line): unknown => JSON.parse(line))).toEqual([
      expect.objectContaining({
        level: "warn",
        event: "sytui.native.digest-memo-refused",
        message: expect.stringContaining(
          "is ignored: only this user may own and write it",
        ) as unknown,
      }),
    ]);
  });

  it("is filled by the real loader and holds the native binary", () => {
    loadNativeBinding({ trustCache: memoFile });
    expect(readFileSync(memoFile, "utf8")).toMatch(/sytui-napi[a-z0-9-]*\.node/u);
  });

  it("serves a load that names no memo file once the process remembers one", () => {
    rememberDigestsIn(memoFile);
    withDigestMemo(undefined, () => verify("genuine"));
    expect(readFileSync(memoFile, "utf8")).toContain("artifact.node");
    rememberDigestsIn(undefined);
    expect(withDigestMemo(undefined, () => verify("tampered"))).toBe(
      sha256Hex(Buffer.from("tampered")),
    );
  });

  it("stops the background hash of a file the memo vouches for, and keeps it for others", async () => {
    rememberDigestsIn(memoFile);
    withDigestMemo(undefined, () => verify("genuine"));
    prefetchArtifactDigest(artifact);
    rememberDigestsIn(memoFile);
    expect(claimPrefetchedDigest(artifact)).toBeUndefined();
    const other = join(root, "other.node");
    writeFileSync(other, "other");
    const spawned = new Promise<Worker>((resolve) => process.once("worker", resolve));
    prefetchArtifactDigest(other);
    const worker = await spawned;
    worker.ref();
    await once(worker, "exit");
    rememberDigestsIn(memoFile);
    expect(claimPrefetchedDigest(other)).toBe(sha256Hex(Buffer.from("other")));
  });
});
