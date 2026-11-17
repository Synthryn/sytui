import assert from "node:assert/strict";
import test from "node:test";
import { findBareMarkers } from "./check-todo-markers.mjs";

void test("rejects bare markers in line, block and doc comments", () => {
  const text = "// TODO fix\n/* FIXME */\n/**\n * HACK: later\n */\nconst x = 1; // XXX\n";
  assert.deepEqual(
    findBareMarkers("a.ts", text).map(({ line, marker }) => [line, marker]),
    [
      [1, "TODO"],
      [2, "FIXME"],
      [4, "HACK"],
      [6, "XXX"],
    ],
  );
});

void test("rejects a marker with an owner but no date", () => {
  assert.equal(findBareMarkers("a.ts", "// TODO(jarod): later\n").length, 1);
});

void test("accepts owner and date, strings and identifiers", () => {
  const text = [
    "// TODO(jarod, 2026-12-01): later",
    'const a = "TODO";',
    "const TODOS = 1; // TODOS",
    '"XXO  XXX",',
  ].join("\n");
  assert.deepEqual(findBareMarkers("a.rs", text), []);
});
