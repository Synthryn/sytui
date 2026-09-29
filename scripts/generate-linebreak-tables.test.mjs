import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { generateLineBreakTables, outputPaths, sourcePath } from "./generate-linebreak-tables.mjs";

void test("reproduces the checked-in Unicode 17.0.0 line-break tables", () => {
  const generated = generateLineBreakTables(readFileSync(sourcePath));
  for (const path of outputPaths) {
    assert.equal(generated.get(path), readFileSync(path, "utf8"));
  }
});

void test("rejects changed canonical line-break input", () => {
  const changedSource = Buffer.from(readFileSync(sourcePath));
  changedSource[0] ^= 1;
  assert.throws(() => generateLineBreakTables(changedSource), /SHA-256 mismatch/);
});
