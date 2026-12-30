import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { nextVersion, setVersion, versionMismatches } from "./version.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const INVENTORY = "packages/sytui/native-dependency-inventory.json";

const date = new Date("2026-12-21T23:59:00Z");

void test("the nightly version sorts between the last release and the next one", () => {
  assert.equal(nextVersion(["backup-x"], date), "0.1.0-alpha.0.next.20261221");
  assert.equal(
    nextVersion(["v0.1.0-alpha.2", "v0.1.0-alpha.10"], date),
    "0.1.0-alpha.10.next.20261221",
  );
  assert.equal(nextVersion(["v0.1.0-alpha.10", "v0.1.0"], date), "0.1.1-next.20261221");
});

void test("setting a version reaches the fuzz lockfile and keeps the inventory's layout", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-version-test-"));
  try {
    const files = execFileSync(
      "git",
      [
        "ls-files",
        "-z",
        "--",
        "package.json",
        "*/package.json",
        "Cargo.toml",
        "*/Cargo.toml",
        "Cargo.lock",
        "fuzz/Cargo.lock",
        INVENTORY,
      ],
      { cwd: ROOT, encoding: "utf8" },
    );
    for (const file of files.split("\0").filter(Boolean)) {
      cpSync(join(ROOT, file), join(root, file));
    }
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["add", "-A"], { cwd: root });
    const read = (path) => readFileSync(join(root, path), "utf8").split("\n");
    const before = read(INVENTORY);

    setVersion("9.9.9", root);

    assert.deepEqual(versionMismatches(root, "9.9.9"), []);
    const fuzz = read("fuzz/Cargo.lock").join("\n");
    assert.match(fuzz, /name = "sytui-engine"\nversion = "9\.9\.9"/u);
    assert.match(fuzz, /name = "sytui-fuzz"\nversion = "0\.0\.0"/u);
    const after = read(INVENTORY);
    assert.equal(after.length, before.length);
    assert.equal(after.filter((line, index) => line !== before[index]).length, 2);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
