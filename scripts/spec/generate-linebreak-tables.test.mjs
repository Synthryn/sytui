import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { test } from "node:test";
import { generateLineBreakTables, outputPaths, sourcePath } from "./generate-linebreak-tables.mjs";

void test("reproduces the checked-in Unicode 17.0.0 line-break tables", () => {
  const generated = generateLineBreakTables(readFileSync(sourcePath));
  assert.deepEqual(
    outputPaths.map((path) => relative(resolve(import.meta.dirname, "../.."), path)),
    [
      "crates/sytui-engine-text/src/line_layout/break_data_ranges_0.rs",
      "crates/sytui-engine-text/src/line_layout/break_data_ranges_1.rs",
      "crates/sytui-engine-text/src/line_layout/break_data_ranges_2.rs",
    ],
  );
  for (const path of outputPaths) {
    assert.equal(generated.get(path), readFileSync(path, "utf8"));
  }
});

void test("rejects changed canonical line-break input", () => {
  const changedSource = Buffer.from(readFileSync(sourcePath));
  changedSource[0] ^= 1;
  assert.throws(() => generateLineBreakTables(changedSource), /SHA-256 mismatch/);
});
