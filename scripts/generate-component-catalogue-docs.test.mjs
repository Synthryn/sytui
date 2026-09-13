import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";

import { buildFiles, slugFor } from "./generate-component-catalogue-docs.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const COMPONENTS_DIR = resolve(ROOT, "docs/site/reference/components");
const manifest = JSON.parse(
  readFileSync(resolve(ROOT, "spec/sytui/component-catalogue.json"), "utf8"),
);

void test("generates exactly one page for every canonical component", () => {
  const files = buildFiles(manifest);
  const expected = new Set([
    "index.md",
    ...manifest.components.map((entry) => `${slugFor(entry.name)}.md`),
  ]);
  assert.deepEqual(new Set(files.keys()), expected);
  assert.deepEqual(
    new Set(readdirSync(COMPONENTS_DIR).filter((entry) => entry.endsWith(".md"))),
    expected,
  );
});

void test("links every component and publishes its metadata and examples", () => {
  const files = buildFiles(manifest);
  const indexPage = files.get("index.md");
  assert.ok(indexPage !== undefined);
  for (const component of manifest.components) {
    const page = files.get(`${slugFor(component.name)}.md`);
    assert.ok(page !== undefined, component.name);
    const tick = "`";
    const link = "[" + tick + component.name + tick + "](" + slugFor(component.name) + ".md)";
    assert.equal(indexPage.includes(link), true, component.name);
    assert.equal(page.includes("# " + tick + component.name + tick), true, component.name);
    for (const field of ["aliases", "props", "states", "parts", "examples"]) {
      assert.match(page, new RegExp(`^## ${field[0].toUpperCase()}${field.slice(1)}$`, "mu"));
    }
    const propBlocks = [...page.matchAll(/```json\n([\s\S]*?)\n```/gu)];
    assert.equal(propBlocks.length, component.examples.length, component.name);
    component.examples.forEach((example, exampleIndex) => {
      assert.match(page, new RegExp(escapeRegExp(example.source), "u"));
      assert.deepEqual(JSON.parse(propBlocks[exampleIndex]?.[1] ?? "null"), example.props);
    });
  }
});

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

void test("checked-in component pages are the deterministic projection", () => {
  const files = buildFiles(manifest);
  for (const [name, expected] of files) {
    assert.equal(readFileSync(join(COMPONENTS_DIR, name), "utf8"), expected, name);
  }
});
