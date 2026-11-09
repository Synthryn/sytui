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
import { API } from "typescript/unstable/sync";

import {
  buildFiles,
  codeSpan,
  componentPropsType,
  formatExampleSource,
  slugFor,
} from "./generate-component-catalogue-docs.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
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

const EXPECTED_COMPONENT_NAMES = [
  "Accordion",
  "AgentStream",
  "Alert",
  "AppShell",
  "ApprovalQueue",
  "AsciiHeading",
  "Avatar",
  "Badge",
  "Box",
  "Breadcrumb",
  "Button",
  "Canvas",
  "Card",
  "CenteredStage",
  "Chart",
  "Checkbox",
  "CodeBlock",
  "Column",
  "Combobox",
  "CommandPalette",
  "CompactActions",
  "Composer",
  "ConfirmDialog",
  "ContextMenu",
  "DataGrid",
  "DataGridColumnHeader",
  "Dialog",
  "Diff",
  "Divider",
  "DocumentEditor",
  "Drawer",
  "Editor",
  "EmptyState",
  "FailureState",
  "Focusable",
  "Form",
  "FormField",
  "Gauge",
  "Grid",
  "Icon",
  "Image",
  "Input",
  "Inspector",
  "KeyHint",
  "KeyboardLegend",
  "Keymap",
  "List",
  "LoadingState",
  "LogViewer",
  "Markdown",
  "Menu",
  "Meter",
  "Navbar",
  "Overlay",
  "Pagination",
  "Panel",
  "Popover",
  "ProcessView",
  "Progress",
  "PromptCompletion",
  "PromptHistory",
  "PromptTools",
  "QRCode",
  "QuestionQueue",
  "Radio",
  "RadioGroup",
  "ResizableRegion",
  "ResponsiveShell",
  "RichText",
  "RichTextBlocks",
  "Row",
  "ScrollArea",
  "ScrollBar",
  "ScrollBarCorner",
  "SecretInput",
  "SegmentedControl",
  "Select",
  "Sheet",
  "Sidebar",
  "Slider",
  "Spacer",
  "Sparkline",
  "Spinner",
  "SplitPane",
  "Stack",
  "StatusBar",
  "StatusState",
  "StructuredToolParts",
  "Switch",
  "Table",
  "Tabs",
  "TerminalSurface",
  "Text",
  "ThemePicker",
  "ThemePreview",
  "Toast",
  "ToastStack",
  "Tooltip",
  "Transcript",
  "Tree",
  "VirtualizedList",
  "WhichKey",
];

void test("generates exactly one page for every canonical component", () => {
  assert.deepEqual(
    manifest.components.map((component) => component.name),
    EXPECTED_COMPONENT_NAMES,
  );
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
  // lint-tests-allow vacuous-collection-assertion: the first test asserts the shared immutable manifest's exact canonical component identities.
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
    const sourceBlocks = [...page.matchAll(/```tsx\n([\s\S]*?)\n```/gu)];
    assert.equal(sourceBlocks.length, component.examples.length, component.name);
    component.examples.forEach((example, exampleIndex) => {
      assert.ok(sourceBlocks[exampleIndex]?.[1]?.includes(component.name), component.name);
      assert.doesNotMatch(
        example.source,
        /(?:["']kind["']|\bkind)\s*:/u,
        `${component.name}.${example.id}`,
      );
      assert.equal(
        containsSerializedUIElement(example.props),
        false,
        `${component.name}.${example.id}`,
      );
    });
    assert.doesNotMatch(page, /```json\n/u, component.name);
  }
});

void test("references complete public props and every prop used by examples", () => {
  const files = buildFiles(manifest);
  // lint-tests-allow vacuous-collection-assertion: the first test asserts the shared immutable manifest's exact canonical component identities.
  for (const component of manifest.components) {
    const page = files.get(`${slugFor(component.name)}.md`);
    assert.ok(page, component.name);
    const propsSection = page.split("## Props\n")[1]?.split("\n## States")[0];
    assert.ok(propsSection, component.name);
    const propRows = propsSection.split("\n").filter((line) => /^\| `[^`]+`\s+\|/u.test(line));
    const propNames = propRows.map((row) => row.split("|")[1]?.trim().slice(1, -1));
    const references = new Set(propNames);
    assert.equal(propNames.length, references.size, `${component.name} duplicate prop rows`);
    for (const row of propRows) {
      const cells = row
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim());
      assert.equal(cells.length, 4, `${component.name} prop row`);
      assert.notEqual(cells[1], "", `${component.name} prop type`);
      assert.match(cells[2] ?? "", /^(Yes|No)$/u, `${component.name} prop requiredness`);
      assert.notEqual(cells[3], "", `${component.name} prop default`);
    }

    assert.match(page, /\[shared UI props\]\(index\.md#shared-ui-props\)/u, component.name);

    // lint-tests-allow vacuous-collection-assertion: components without dedicated props are valid; duplicate names and every present row's shape are checked independently above.
    for (const prop of component.props)
      assert.ok(references.has(prop), `${component.name}.${prop}`);
    // lint-tests-allow vacuous-collection-assertion: components without examples are valid; source-block cardinality and identities are checked in the preceding catalogue test.
    for (const example of component.examples) {
      for (const prop of Object.keys(example.props)) {
        assert.ok(references.has(prop), `${component.name}.${example.id}.${prop}`);
      }
      const sourceProps = exampleSourceProps(component.name, example.source);
      assert.deepEqual(
        [...sourceProps].toSorted((left, right) => left.localeCompare(right)),
        Object.keys(example.props).toSorted((left, right) => left.localeCompare(right)),
        `${component.name}.${example.id} source/JSON props`,
      );
      for (const prop of sourceProps) {
        assert.ok(references.has(prop), `${component.name}.${example.id}.${prop} source`);
      }
    }
  }

  const sharedPropsSection = files
    .get("index.md")
    ?.split("## Shared UI props\n")[1]
    ?.split("\n## ")[0];
  assert.ok(sharedPropsSection);
  assert.deepEqual(
    tablePropNames(sharedPropsSection),
    interfacePropNames("packages/sytui-jsx/src/types-element.ts", "UICommonProps"),
  );

  const accordionRows = tableRows(files.get("accordion.md") ?? "");
  assert.deepEqual(accordionRows.get("items"), [
    "`readonly AccordionItem[]`",
    "Yes",
    "`Not documented`",
  ]);
  assert.deepEqual(accordionRows.get("label"), [
    "`string`",
    "No",
    codeSpan(String.raw`"accordion"`),
  ]);
  assert.deepEqual(accordionRows.get("multiple"), ["`boolean`", "No", "`true`"]);
  assert.deepEqual(tableRows(files.get("meter.md") ?? "").get("width"), ["`number`", "No", "`24`"]);
  for (const [fileName, page] of files) {
    for (const [prop, cells] of tableRows(page)) {
      const defaultValue = cells[2]?.slice(1, -1);
      if (defaultValue !== undefined) {
        assert.doesNotMatch(
          defaultValue,
          /^(?!(?:Not documented|true|false|null)$)[A-Za-z_$][\w$]*$/u,
          `${fileName}.${prop}`,
        );
      }
    }
  }
});

void test("infers function component props from the callable signature, not the return annotation", () => {
  const scratchRoot = resolve(ROOT, ".cache");
  mkdirSync(scratchRoot, { recursive: true });
  const scratch = mkdtempSync(join(scratchRoot, "catalogue-component-type-"));
  const entryPath = join(scratch, "index.ts");
  const tsconfigPath = join(scratch, "tsconfig.json");
  writeFileSync(
    entryPath,
    `type FunctionProps = { fromProps: string };
type ReturnProps = { fromReturn: string };
type Wrapper<T> = { value: T };

export function Fixture(props: FunctionProps): Wrapper<ReturnProps> {
  return { value: { fromReturn: props.fromProps } };
}
`,
    "utf8",
  );
  writeFileSync(
    tsconfigPath,
    JSON.stringify({
      compilerOptions: { strict: true, target: "ES2022", module: "ESNext" },
      files: [entryPath],
    }),
    "utf8",
  );

  const api = new API({ cwd: scratch });
  let snapshot;
  try {
    snapshot = api.updateSnapshot({ openProjects: [tsconfigPath] });
    const project = snapshot.getProject(tsconfigPath);
    assert.ok(project);
    const module = project.checker.getSymbolAtLocation(project.program.getSourceFile(entryPath));
    assert.ok(module);
    const propsType = componentPropsType(
      project.checker,
      project.checker.getExportsOfModule(module),
      "Fixture",
    );
    assert.deepEqual(
      project.checker.getPropertiesOfType(propsType).map(({ name }) => name),
      ["fromProps"],
    );
  } finally {
    snapshot?.dispose();
    api.close();
    if (existsSync(scratch)) rmSync(scratch, { recursive: true, force: true });
  }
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

  const imagePage = files.get("image.md");
  assert.ok(imagePage, "Image reference is missing");
  assert.match(
    imagePage,
    /\[Retained image routing recipe\]\(\.\.\/\.\.\/guides\/opentui-migration\.md#retained-image-routing\)/u,
  );
});

void test("compiles every manifest example against its public component", () => {
  const scratchRoot = resolve(ROOT, ".cache");
  mkdirSync(scratchRoot, { recursive: true });
  const scratch = mkdtempSync(join(scratchRoot, "catalogue-examples-"));
  try {
    const fixtures = [];
    for (const component of manifest.components) {
      for (const example of component.examples) {
        const fixture = join(scratch, `${slugFor(component.name)}-${slugFor(example.id)}.tsx`);
        writeFileSync(
          fixture,
          `import { ${[...new Set([component.name, "Text"])].join(", ")} } from "@sytui/react";\n\n${example.source}\n`,
          "utf8",
        );
        fixtures.push(fixture);
      }
    }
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
        "@sytui/react",
        "--types",
        "node",
        "--skipLibCheck",
        "--allowImportingTsExtensions",
        "--exactOptionalPropertyTypes",
        "--noUncheckedIndexedAccess",
        "--verbatimModuleSyntax",
        "--isolatedModules",
        ...fixtures,
      ],
      { cwd: ROOT, encoding: "utf8", maxBuffer: 10_000_000 },
    );
    assert.equal(result.status, 0, `manifest examples failed:\n${result.stdout}${result.stderr}`);
  } finally {
    if (existsSync(scratch)) rmSync(scratch, { recursive: true, force: true });
  }
});

function tableRows(markdown) {
  const rows = new Map();
  for (const line of markdown.split("\n")) {
    if (!/^\| `[^`]+`\s+\|/u.test(line)) continue;
    const [name, ...cells] = line
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim());
    rows.set(name.slice(1, -1), cells);
  }
  return rows;
}

function tablePropNames(markdown) {
  return [...tableRows(markdown).keys()].toSorted((left, right) => left.localeCompare(right));
}

function interfacePropNames(path, interfaceName) {
  const source = readFileSync(resolve(ROOT, path), "utf8");
  const parsed = parseSync(path, source, { sourceType: "module", lang: "ts" });
  assert.equal(parsed.errors.length, 0, `${path} must parse`);
  let propertyNames;
  const visit = (node) => {
    if (node === null || typeof node !== "object") return;
    if (node.type === "TSInterfaceDeclaration" && node.id.name === interfaceName) {
      propertyNames = node.body.body.map((member) => member.key.name);
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else visit(value);
    }
  };
  visit(parsed.program);
  assert.ok(propertyNames, `${interfaceName} must exist in ${path}`);
  return propertyNames.toSorted((left, right) => left.localeCompare(right));
}

void test("checked-in component pages are the deterministic projection", () => {
  const files = buildFiles(manifest);
  assert.deepEqual(
    [...files.keys()],
    ["index.md", ...EXPECTED_COMPONENT_NAMES.map((name) => `${slugFor(name)}.md`)],
  );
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
  const renderedStates = page.split("## States\n")[1]?.split("\n## ")[0] ?? "";
  assert.equal([...renderedStates.matchAll(/^- /gmu)].length, spans.length);
  for (const value of spans) {
    assert.equal(codeSpan(value).includes(value), true, value);
    if (value.trim().length > 0) assert.equal(renderedStates.includes(value.trim()), true, value);
  }
  const whitespace = [" ", "  ", "   "];
  const whitespacePage = buildFiles(rehash({ states: whitespace })).get("accordion.md");
  assert.ok(whitespacePage !== undefined);
  const renderedWhitespaceStates = whitespacePage.split("## States\n")[1]?.split("\n## ")[0] ?? "";
  assert.equal([...renderedWhitespaceStates.matchAll(/^- /gmu)].length, whitespace.length);
  for (const value of whitespace)
    assert.equal(codeSpan(value).includes(value), true, `spaces:${value.length}`);

  const listPage = buildFiles(rehash({ description: "- list item" })).get("accordion.md");
  assert.ok(listPage !== undefined);
  assert.equal(listPage.includes(String.raw`\- list item`), true);
  const thematicPage = buildFiles(rehash({ description: "---" })).get("accordion.md");
  assert.ok(thematicPage !== undefined);
  assert.equal(thematicPage.includes(String.raw`\---`), true);
  const orderedPage = buildFiles(rehash({ description: "   1. ordered item" })).get("accordion.md");
  assert.ok(orderedPage !== undefined);
  assert.equal(orderedPage.includes(String.raw`1\. ordered item`), true);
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

function containsSerializedUIElement(value) {
  if (Array.isArray(value)) return value.some(containsSerializedUIElement);
  if (typeof value !== "object" || value === null) return false;
  const keys = Object.keys(value);
  return (
    ["kind", "key", "props", "children"].every((key) => keys.includes(key)) ||
    Object.values(value).some(containsSerializedUIElement)
  );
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
