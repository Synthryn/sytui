import assert from "node:assert/strict";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { writeTrustedRustupFixture } from "./release-check-fixture.mjs";
import {
  resolvePinnedReleaseToolchain,
  snapshotPinnedReleaseToolchain,
} from "./release-toolchain.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const skip = process.platform === "win32";

function withInstalledToolchain(body) {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-retained-toolchain-"));
  const retainedRoot = join(fixture, "retained");
  mkdirSync(retainedRoot, { mode: 0o700 });
  try {
    cpSync(join(ROOT, "rust-toolchain.toml"), join(fixture, "rust-toolchain.toml"));
    cpSync(join(ROOT, "release-toolchain.json"), join(fixture, "release-toolchain.json"));
    const installed = writeTrustedRustupFixture(fixture);
    const toolchain = resolvePinnedReleaseToolchain(fixture, installed.target);
    return body({ fixture, retainedRoot, toolchain });
  } finally {
    chmodTreeWritable(fixture);
    rmSync(fixture, { force: true, recursive: true });
  }
}

function chmodTreeWritable(path) {
  const metadata = lstatSync(path, { throwIfNoEntry: false });
  if (metadata === undefined || metadata.isSymbolicLink()) return;
  chmodSync(path, metadata.isDirectory() ? 0o700 : 0o600);
  if (!metadata.isDirectory()) return;
  for (const entry of readdirSync(path)) chmodTreeWritable(join(path, entry));
}

const retain = (toolchain, retainedRoot) =>
  snapshotPinnedReleaseToolchain(toolchain, { retained: true, temporaryRoot: retainedRoot });

void test("retained snapshots reuse one authenticated path and survive cleanup", { skip }, () => {
  withInstalledToolchain(({ retainedRoot, toolchain }) => {
    const first = retain(toolchain, retainedRoot);
    const inode = lstatSync(first.toolchainDirectory).ino;
    first.cleanup();
    const second = retain(toolchain, retainedRoot);
    assert.equal(second.toolchainDirectory, first.toolchainDirectory);
    assert.equal(second.cargo, first.cargo);
    assert.equal(
      lstatSync(second.toolchainDirectory).ino,
      inode,
      "the entry is reused, not copied",
    );
    assert.deepEqual(second.identity, toolchain.identity);
    assert.equal(lstatSync(second.cargo).mode & 0o222, 0, "the retained entry stays read-only");
    const ephemeral = snapshotPinnedReleaseToolchain(toolchain, { temporaryRoot: retainedRoot });
    try {
      assert.notEqual(ephemeral.toolchainDirectory, first.toolchainDirectory);
    } finally {
      ephemeral.cleanup();
    }
  });
});

void test("a different authenticated identity never reuses a retained path", { skip }, () => {
  withInstalledToolchain(({ retainedRoot, toolchain }) => {
    const first = retain(toolchain, retainedRoot);
    const changed = {
      ...toolchain,
      identity: { ...toolchain.identity, toolchainTreeSha256: "0".repeat(64) },
    };
    const other = retain(changed, retainedRoot);
    assert.notEqual(other.toolchainDirectory, first.toolchainDirectory);
  });
});

void test("a modified retained entry fails closed and is left in place", { skip }, () => {
  withInstalledToolchain(({ retainedRoot, toolchain }) => {
    const first = retain(toolchain, retainedRoot);
    chmodSync(first.rustc, 0o755);
    appendFileSync(first.rustc, "tampered\n");
    assert.throws(() => retain(toolchain, retainedRoot), /not trusted/u);
    assert.equal(existsSync(first.rustc), true, "a tampered entry is not deleted or repaired");
  });
});

void test("a symlinked or foreign retained entry fails closed", { skip }, () => {
  withInstalledToolchain(({ fixture, retainedRoot, toolchain }) => {
    const first = retain(toolchain, retainedRoot);
    const entry = resolve(first.toolchainDirectory, "..");
    const decoy = join(fixture, "decoy");
    mkdirSync(decoy, { mode: 0o700 });
    chmodTreeWritable(entry);
    rmSync(entry, { force: true, recursive: true });
    symlinkSync(decoy, entry);
    assert.throws(() => retain(toolchain, retainedRoot), /not a private directory/u);
    assert.deepEqual(readdirSync(decoy), [], "nothing is written through the symlink");

    rmSync(entry);
    mkdirSync(entry, { mode: 0o777 });
    chmodSync(entry, 0o777);
    assert.throws(() => retain(toolchain, retainedRoot), /not a private directory/u);
  });
});

void test("a group-writable retained cache root is refused", { skip }, () => {
  withInstalledToolchain(({ retainedRoot, toolchain }) => {
    const first = retain(toolchain, retainedRoot);
    chmodSync(resolve(first.toolchainDirectory, "..", ".."), 0o777);
    assert.throws(() => retain(toolchain, retainedRoot), /not a private directory/u);
  });
});
