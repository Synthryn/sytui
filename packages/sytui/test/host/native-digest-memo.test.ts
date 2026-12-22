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
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
  });

  afterEach(() => {
    rememberDigestsIn(undefined);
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
    const before = statSync(artifact);
    writeFileSync(artifact, "swapped"); // same length as "genuine"
    utimesSync(artifact, before.atime, before.mtime);
    expect(withDigestMemo(memoFile, remembered)).toBe(false);
  });

  it("hashes a file that changed in place even when size and mtime are restored", () => {
    withDigestMemo(memoFile, () => verify("genuine"));
    const before = statSync(artifact);
    writeFileSync(artifact, "swapped"); // same length as "genuine"
    utimesSync(artifact, before.atime, before.mtime);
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

  it("stops the background hash of a file the memo vouches for, and keeps it for others", () => {
    rememberDigestsIn(memoFile);
    withDigestMemo(undefined, () => verify("genuine"));
    prefetchArtifactDigest(artifact);
    rememberDigestsIn(memoFile);
    expect(claimPrefetchedDigest(artifact)).toBeUndefined();
    const other = join(root, "other.node");
    writeFileSync(other, "other");
    prefetchArtifactDigest(other);
    rememberDigestsIn(memoFile);
    expect(claimPrefetchedDigest(other)).toBe(sha256Hex(Buffer.from("other")));
  });
});
