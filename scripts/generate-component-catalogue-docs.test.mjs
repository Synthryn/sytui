import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";

import { buildFiles, codeSpan, slugFor } from "./generate-component-catalogue-docs.mjs";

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

void test("escapes Markdown text and sizes delimiters around backticks", () => {
  const artifact = rehash({
    description: "A *description* with [links](javascript:bad), <b>HTML</b>, and `ticks`.",
    example: {
      title: "A *title* with [links], <b>HTML</b>, and `ticks`",
      source: "const value = `tick`;\n````\nembedded\n````",
      props: { label: "<b>HTML</b> `ticks`" },
    },
  });
  const page = buildFiles(artifact).get("accordion.md");
  assert.ok(page !== undefined);
  assert.equal(page.includes(String.raw`\*description\*`), true);
  assert.equal(page.includes(String.raw`\[links\]\(javascript:bad\)`), true);
  assert.equal(page.includes(String.raw`\<b\>HTML\</b\>`), true);
  assert.equal(page.includes(String.raw`### A \*title\*`), true);
  assert.equal(page.includes("`````tsx"), true);
  assert.equal(page.includes("```javascript:bad"), false);
  const fence = "`".repeat(3);
  assert.equal(codeSpan("contains ` and ``"), fence + " contains ` and `` " + fence);
});

void test("renders padded code spans and escapes line-leading prose markers", () => {
  const spans = ["`leading", "trailing`", "```", " leading "];
  const artifact = rehash({ props: spans });
  const page = buildFiles(artifact).get("accordion.md");
  assert.ok(page !== undefined);
  for (const value of spans) assert.equal(page.includes(`- ${codeSpan(value)}`), true, value);
  const whitespace = [" ", "  ", "   "];
  const whitespacePage = buildFiles(rehash({ props: whitespace })).get("accordion.md");
  assert.ok(whitespacePage !== undefined);
  for (const value of whitespace) {
    assert.equal(whitespacePage.includes(`- ${codeSpan(value)}`), true, `spaces:${value.length}`);
  }

  const listPage = buildFiles(rehash({ description: "- list item" })).get("accordion.md");
  assert.ok(listPage !== undefined);
  assert.equal(listPage.includes(String.raw`\- list item`), true);
  const thematicPage = buildFiles(rehash({ description: "---" })).get("accordion.md");
  assert.ok(thematicPage !== undefined);
  assert.equal(thematicPage.includes(String.raw`\---`), true);
  const orderedPage = buildFiles(rehash({ description: "   1. ordered item" })).get("accordion.md");
  assert.ok(orderedPage !== undefined);
  assert.equal(orderedPage.includes(String.raw`   1\. ordered item`), true);
});

void test("rejects unsafe names and output-path collisions", () => {
  assert.throws(
    () => buildFiles(rehash({ name: "Not A Name" })),
    /component name is not a safe identifier/u,
  );
  assert.throws(() => buildFiles(rehash({ name: "Index" })), /reserved output slug: index/u);
  assert.throws(() => buildFiles(rehash({ names: ["AB", "Ab"] })), /output slug collides: ab/u);
});

function rehash({ description, example, name, names, props } = {}) {
  const artifact = JSON.parse(JSON.stringify(manifest));
  if (name !== undefined) artifact.components[0].name = name;
  if (description !== undefined) artifact.components[0].description = description;
  if (props !== undefined) artifact.components[0].props = props;
  if (example !== undefined)
    artifact.components[0].examples[0] = {
      id: "default",
      props: example.props,
      source: example.source,
      title: example.title,
    };
  if (names !== undefined) {
    artifact.components[0].name = names[0];
    artifact.components[1].name = names[1];
  }
  const payload = {
    contractId: artifact.contractId,
    revision: artifact.revision,
    hashAlgorithm: artifact.hashAlgorithm,
    digestScope: artifact.digestScope,
    components: artifact.components,
  };
  artifact.hash = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  return artifact;
}
