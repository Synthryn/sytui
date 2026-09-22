import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import test from "node:test";
import { parseSync } from "oxc-parser";

import {
  buildFiles,
  codeSpan,
  formatExampleSource,
  slugFor,
} from "./generate-component-catalogue-docs.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const COMPONENTS_DIR = resolve(ROOT, "docs/site/reference/components");
const TYPESCRIPT_CLI = resolve(
  createRequire(import.meta.url).resolve("typescript"),
  "..",
  "..",
  "bin",
  "tsc",
);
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
      assert.match(page, new RegExp(escapeRegExp(formatExampleSource(example.source)), "u"));
      assert.deepEqual(JSON.parse(propBlocks[exampleIndex]?.[1] ?? "null"), example.props);
    });
  }
});

void test("references complete public props and every prop used by examples", () => {
  const files = buildFiles(manifest);
  for (const component of manifest.components) {
    const page = files.get(`${slugFor(component.name)}.md`);
    assert.ok(page, component.name);
    const propsSection = page.split("## Props\n")[1]?.split("\n## States")[0];
    assert.ok(propsSection, component.name);
    const references = new Set(
      [...propsSection.matchAll(/^\| `([^`]+)` \|/gmu)].map((match) => match[1]),
    );
    for (const row of propsSection.split("\n").filter((line) => line.startsWith("| `"))) {
      const cells = row.slice(1, -1).split(" | ");
      assert.equal(cells.length, 4, `${component.name} prop row`);
      assert.notEqual(cells[1]?.trim(), "", `${component.name} prop type`);
      assert.match(cells[2] ?? "", /^(Yes|No)$/u, `${component.name} prop requiredness`);
      assert.notEqual(cells[3]?.trim(), "", `${component.name} prop default`);
    }

    for (const prop of component.props)
      assert.ok(references.has(prop), `${component.name}.${prop}`);
    for (const example of component.examples) {
      for (const prop of Object.keys(example.props)) {
        assert.ok(references.has(prop), `${component.name}.${example.id}.${prop}`);
      }
      for (const prop of exampleSourceProps(component.name, example.source)) {
        assert.ok(references.has(prop), `${component.name}.${example.id}.${prop} source`);
      }
    }
  }

  const accordionPage = files.get("accordion.md");
  assert.ok(accordionPage);
  assert.match(
    accordionPage,
    /^\| `items` \| `readonly AccordionItem\[\]` \| Yes \| `Not documented` \|$/mu,
  );
  assert.match(accordionPage, /^\| `label` \| `string` \| No \| `"accordion"` \|$/mu);
  assert.match(accordionPage, /^\| `multiple` \| `boolean` \| No \| `true` \|$/mu);
});

void test("wraps long JSX examples at Oxfmt component-attribute boundaries", () => {
  const component = manifest.components.find((entry) => entry.name === "DataGridColumnHeader");
  const source = component?.examples[0]?.source;
  assert.ok(source);
  assert.equal(
    formatExampleSource(source),
    `<DataGridColumnHeader\n  column={{ id: "name", label: "Name", width: "content", resizable: true }}\n  viewportColumns={80}\n/>`,
  );
  assert.equal(formatExampleSource('<Spacer className="grow" />'), '<Spacer className="grow" />');
});

void test("publishes focused public examples with styling and cookbook recipes", () => {
  const files = buildFiles(manifest);
  const expectations = {
    AppShell: { cookbook: "responsive-layout.md" },
    Button: { command: "commandId", cookbook: "keyboard-pointer-responsive.md", part: "content" },
    Composer: {
      command: "submitCommandId",
      controller: true,
      cookbook: "website-chat.md",
      part: "editor",
    },
    Dialog: { command: "closeCommandId", cookbook: "navigation-overlays.md", part: "content" },
    Input: { controller: true, cookbook: "forms-editor.md", part: "input" },
    Panel: { cookbook: "keyboard-pointer-responsive.md" },
  };

  for (const [name, expectation] of Object.entries(expectations)) {
    const component = manifest.components.find((entry) => entry.name === name);
    assert.ok(component, name);
    const example = component.examples[0];
    assert.ok(example, name);
    assert.notEqual(example.source, `<${name} />`, name);
    assert.match(example.source, /\bclassName=/u, name);
    assert.match(example.source, /\blabel=/u, name);
    if (expectation.command !== undefined)
      assert.match(example.source, new RegExp(`\\b${expectation.command}=`), name);
    if (expectation.controller === true) assert.match(example.source, /\bcontroller=/u, name);
    if (expectation.part !== undefined) {
      assert.ok(component.parts.includes(expectation.part), `${name} part is not in its contract`);
      assert.ok(example.props.partStyles, `${name} is missing partStyles`);
      assert.deepEqual(Object.keys(example.props.partStyles), [expectation.part], name);
    }
    const page = files.get(`${slugFor(name)}.md`);
    assert.ok(page, name);
    assert.match(
      page,
      new RegExp(`\\]\\(\\.\\.\\/\\.\\.\\/guides\\/${expectation.cookbook}\\)`),
      name,
    );
  }
});

void test("compiles focused examples against public component roots", () => {
  const scratchRoot = resolve(ROOT, ".cache");
  mkdirSync(scratchRoot, { recursive: true });
  const scratch = mkdtempSync(join(scratchRoot, "catalogue-examples-"));
  try {
    const focused = manifest.components.filter((entry) =>
      [
        "AppShell",
        "Panel",
        "Button",
        "Composer",
        "Dialog",
        "Input",
        "DataGridColumnHeader",
        "ScrollBarCorner",
        "Spacer",
      ].includes(entry.name),
    );
    for (const component of focused) {
      const source = component.examples[0]?.source;
      assert.ok(source, component.name);
      const fixture = join(scratch, `${component.name}.tsx`);
      writeFileSync(
        fixture,
        `/** @jsxImportSource sytui */\nimport { ${component.name} } from "sytui/ui";\n\n${source}\n`,
        "utf8",
      );
      const result = spawnSync(
        process.execPath,
        [
          TYPESCRIPT_CLI,
          "--ignoreConfig",
          "--noEmit",
          "--strict",
          "--target",
          "ES2022",
          "--module",
          "ESNext",
          "--moduleResolution",
          "Bundler",
          "--jsx",
          "react-jsx",
          "--jsxImportSource",
          "sytui",
          "--types",
          "node",
          "--skipLibCheck",
          "--allowImportingTsExtensions",
          "--exactOptionalPropertyTypes",
          "--noUncheckedIndexedAccess",
          "--verbatimModuleSyntax",
          "--isolatedModules",
          fixture,
        ],
        { cwd: ROOT, encoding: "utf8" },
      );
      assert.equal(
        result.status,
        0,
        `${component.name} example failed:\n${result.stdout}${result.stderr}`,
      );
    }
  } finally {
    if (existsSync(scratch)) rmSync(scratch, { recursive: true, force: true });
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
  const artifact = rehash({ states: spans });
  const page = buildFiles(artifact).get("accordion.md");
  assert.ok(page !== undefined);
  for (const value of spans) assert.equal(page.includes(`- ${codeSpan(value)}`), true, value);
  const whitespace = [" ", "  ", "   "];
  const whitespacePage = buildFiles(rehash({ states: whitespace })).get("accordion.md");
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

function exampleSourceProps(componentName, source) {
  const parsed = parseSync(`${componentName}.tsx`, source, { sourceType: "module", lang: "tsx" });
  assert.equal(parsed.errors.length, 0, `${componentName} example must parse`);
  const props = new Set();
  const visit = (node) => {
    if (node === null || typeof node !== "object") return;
    if (node.type === "JSXElement" && node.openingElement.name.name === componentName) {
      for (const attribute of node.openingElement.attributes) {
        if (attribute.type === "JSXAttribute") props.add(attribute.name.name);
      }
      if (
        node.children.some((child) => child.type !== "JSXText" || child.value.trim().length > 0)
      ) {
        props.add("children");
      }
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else visit(value);
    }
  };
  visit(parsed.program);
  return props;
}

function rehash({ description, example, name, names, states } = {}) {
  const artifact = JSON.parse(JSON.stringify(manifest));
  if (name !== undefined) artifact.components[0].name = name;
  if (description !== undefined) artifact.components[0].description = description;
  if (states !== undefined) artifact.components[0].states = states;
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
