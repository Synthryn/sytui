import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  BASELINE_PATH,
  CATEGORIES,
  countSuppressions,
  risenCategories,
} from "./check-suppressions.mjs";

function fixtureRoot(files) {
  const root = mkdtempSync(join(tmpdir(), "sytui-suppressions-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

void test("counts every suppression kind and ignores skipped directories", () => {
  const root = fixtureRoot({
    "a.ts":
      "// @ts-ignore\n/* @ts-expect-error */\n// @ts-nocheck\n// oxlint-disable-next-line x\n",
    "node_modules/b.ts": "// @ts-ignore\n",
    "c.rs":
      '#[allow(dead_code)]\n#[expect(\n  unused,\n  reason = "kept (for now)"\n)]\n#[expect(unused)]\n#![expect(a, b)]\n',
  });
  try {
    assert.deepEqual(countSuppressions(root), {
      tsIgnore: 1,
      tsExpectError: 1,
      tsNocheck: 1,
      lintDisable: 1,
      rustAllow: 1,
      rustExpectWithoutReason: 2,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("clean source counts zero and plain mentions are not suppressions", () => {
  const root = fixtureRoot({
    "a.ts": 'const note = "ts-ignore"; // explains why\n',
    "b.rs": '#[expect(unused, reason = "x")]\nfn f() {}\n',
  });
  try {
    assert.deepEqual(
      Object.values(countSuppressions(root)),
      CATEGORIES.map(() => 0),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("only a count above the baseline is a rise", () => {
  const baseline = { tsIgnore: 1, lintDisable: 3 };
  assert.deepEqual(risenCategories({ ...countsOf(0), tsIgnore: 1, lintDisable: 2 }, baseline), []);
  assert.deepEqual(risenCategories({ ...countsOf(0), lintDisable: 4, rustAllow: 1 }, baseline), [
    "lintDisable",
    "rustAllow",
  ]);
});

void test("the repository does not exceed its committed baseline", () => {
  const root = join(import.meta.dirname, "../..");
  const baseline = JSON.parse(readFileSync(join(root, BASELINE_PATH), "utf8"));
  assert.deepEqual(risenCategories(countSuppressions(root), baseline), []);
});

function countsOf(value) {
  return Object.fromEntries(CATEGORIES.map((name) => [name, value]));
}
