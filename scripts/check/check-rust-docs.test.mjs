import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findFlaggedRustDocs, rustDocFindings } from "./check-rust-docs.mjs";

const reasons = (path, text) => findFlaggedRustDocs(path, text).map(({ reason }) => reason);

void test("a file over 200 lines needs a module doc; a short file and a test module do not", () => {
  const long = "fn f() {}\n".repeat(201);
  assert.equal(reasons("crates/a/src/a.rs", long).length, 1);
  assert.deepEqual(reasons("crates/a/src/a.rs", `//! Does a thing.\n${long}`), []);
  assert.deepEqual(reasons("crates/a/src/a.rs", "fn f() {}\n"), []);
  assert.deepEqual(reasons("crates/a/src/tests/a.rs", long), []);
  assert.deepEqual(reasons("crates/a/src/viewport_tests/a.rs", long), []);
});

void test("a doc that only restates the item name is flagged, one that adds meaning is not", () => {
  assert.equal(reasons("a.rs", "/// Row\nRow,\n").length, 1);
  assert.equal(reasons("a.rs", "/// Read the snapshot.\npub fn read_snapshot() {}\n").length, 1);
  assert.equal(reasons("a.rs", "/// Whether disabled.\npub disabled: bool,\n").length, 1);
  assert.deepEqual(reasons("a.rs", "/// Place children from left to right.\nRow,\n"), []);
  assert.deepEqual(reasons("a.rs", "/// A\n/// B\nRow,\n"), []);
});

void test("history and task ids in doc comments are flagged, in plain comments they are not", () => {
  assert.equal(reasons("a.rs", "/// Legacy six-byte report.\nX10,\n").length, 1);
  assert.equal(reasons("a.rs", "/// The token is no longer live.\nStale,\n").length, 1);
  assert.equal(reasons("a.rs", "/// Applies Z-05 rounding.\nfn f() {}\n").length, 1);
  assert.deepEqual(reasons("a.rs", "// legacy path, no longer used\nfn f() {}\n"), []);
});

void test("the repository has no flagged Rust doc", () => {
  assert.deepEqual(rustDocFindings(fileURLToPath(new URL("../..", import.meta.url))), []);
});
