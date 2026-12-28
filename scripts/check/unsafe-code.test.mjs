import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { describe, test } from "node:test";

const ROOT = resolve(import.meta.dirname, "../..");
const USE = /\bunsafe\s*(?:\{|fn\b|impl\b|extern\b)|#\[unsafe\b/gu;

function counted() {
  const counts = {};
  const crates = join(ROOT, "crates");
  for (const entry of readdirSync(crates, { recursive: true })) {
    if (!entry.endsWith(".rs")) continue;
    const path = join(crates, entry);
    const uses = readFileSync(path, "utf8").match(USE);
    if (uses) counts[relative(ROOT, path).split(sep).join("/")] = uses.length;
  }
  return counts;
}

function documented() {
  const page = readFileSync(join(ROOT, "docs/development.md"), "utf8");
  const rows = page.matchAll(/^\| `(crates\/[^`]+\.rs)` +\| +(\d+) +\|/gmu);
  return Object.fromEntries(Array.from(rows, ([, file, uses]) => [file, Number(uses)]));
}

void describe("unsafe code", () => {
  void test("matches the table in docs/development.md", () => {
    assert.deepEqual(counted(), documented());
  });
});
