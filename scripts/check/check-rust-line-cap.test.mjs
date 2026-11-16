import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { oversizedRustFiles } from "./check-rust-line-cap.mjs";

function lines(count) {
  return "// x\n".repeat(count);
}

void test("files over the cap are reported, files at the cap, exempt files and target dirs are not", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-line-cap-"));
  try {
    mkdirSync(join(root, "crates/a/src"), { recursive: true });
    mkdirSync(join(root, "crates/a/target"), { recursive: true });
    writeFileSync(join(root, "crates/a/src/ok.rs"), lines(800));
    writeFileSync(join(root, "crates/a/src/long.rs"), lines(801));
    writeFileSync(join(root, "crates/a/src/gen.rs"), lines(900));
    writeFileSync(join(root, "crates/a/target/built.rs"), lines(900));
    const found = oversizedRustFiles(
      root,
      800,
      new Map([["crates/a/src/gen.rs", "scripts/gen.mjs"]]),
    );
    assert.deepEqual(found, [{ path: "crates/a/src/long.rs", lines: 801 }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("the repository has no oversized Rust file", () => {
  assert.deepEqual(oversizedRustFiles(join(import.meta.dirname, "../..")), []);
});
