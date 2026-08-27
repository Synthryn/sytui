import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const PACKAGE_ROOT = join(import.meta.dirname, "..");
const REPOSITORY_ROOT = join(PACKAGE_ROOT, "../..");
const TYPESCRIPT_CLI = join(REPOSITORY_ROOT, "node_modules/typescript/bin/tsc");
const PRODUCT_GUIDE_FIXTURE = join(import.meta.dirname, "fixtures/product-guide.ts");
const readDoc = (path) => readFileSync(join(PACKAGE_ROOT, path), "utf8");
const specManifest = JSON.parse(
  readFileSync(join(PACKAGE_ROOT, "../../spec/sytui/manifest.json"), "utf8"),
);

test("keeps public documentation aligned with the facade contracts", () => {
  const readme = readDoc("README.md");
  const api = readDoc("docs/api.md");
  const productGuide = readDoc("docs/product-guide.md");
  const quickstart = readDoc("docs/quickstart.md");
  const stability = readDoc("STABILITY.md");
  const repositoryReadme = readFileSync(join(PACKAGE_ROOT, "../../README.md"), "utf8");
  const contributing = readFileSync(join(PACKAGE_ROOT, "../../CONTRIBUTING.md"), "utf8");

  assert.match(readme, /source\.setState\(next\).*source\.updateState\(updater\)/su);
  assert.doesNotMatch(readme, /setState\(next\).*updater function/su);
  assert.match(api, /`setState` accepts a replacement state value/u);
  assert.match(api, /`updateState` accepts an updater\s+function/u);
  assert.match(api, /keymapOptions\.timeoutMs/u);
  assert.match(api, /transportTimeoutMs/u);
  assert.match(api, /interaction\.snapshot\.keySequence/u);
  assert.match(api, /dispatch Escape to cancel safely/u);
  assert.match(api, /\[product guide\]\(\.\/product-guide\.md\)/u);
  assert.match(productGuide, /\[API guide\]\(\.\/api\.md\)/u);
  assert.match(productGuide, /\[stability matrix\]\(\.\.\/STABILITY\.md\)/u);
  assert.equal(productGuide.length > 0, true);
  for (const heading of [
    "## Catalogue",
    "## A responsive recipe",
    "## DataGrid and large data",
    "## Editor and document editing",
    "## Markdown and rich content",
    "## Media and capability fallback",
    "## Diagnostics and visual inspection",
    "## Accessibility",
    "## Extensions",
    "## Recipes and test expectations",
  ]) {
    assert.match(productGuide, new RegExp(heading.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"));
  }

  for (const document of [repositoryReadme, contributing, quickstart]) {
    assert.match(document, /npm run check:rust/u);
    assert.doesNotMatch(document, /cargo[^\n]*(?:--offline|vendored|vendor\/)/iu);
  }
  assert.match(repositoryReadme, /Cargo\.lock.*--locked/su);
  assert.match(quickstart, /downloads missing crates from its configured\s+registry/su);

  assert.match(readme, /@jsxImportSource sytui/u);
  assert.match(api, /@jsxImportSource sytui/u);
  assert.match(stability, /jsxImportSource: "sytui"/u);
  assert.doesNotMatch(stability, /jsxImportSource: "@sytui\/jsx"/u);
  assert.match(stability, /`@sytui\/primitives`\s+\| Deferred\s+\|/u);
  assert.equal(
    stability.includes(`current core contract is \`sytui.core:${specManifest.revision}\``),
    true,
  );

  const documentedSurfaces = [
    "AppShell",
    "Stack",
    "Sidebar",
    "Navbar",
    "Panel",
    "Focusable",
    "Box",
    "Column",
    "Row",
    "Overlay",
    "ScrollArea",
    "ResponsiveShell",
    "SplitPane",
    "Text",
    "RichText",
    "Markdown",
    "CodeBlock",
    "Diff",
    "Transcript",
    "LogViewer",
    "Input",
    "Editor",
    "Composer",
    "Button",
    "Checkbox",
    "Radio",
    "Switch",
    "Select",
    "Combobox",
    "SegmentedControl",
    "List",
    "Table",
    "Tabs",
    "Tree",
    "Menu",
    "ContextMenu",
    "CommandPalette",
    "Dialog",
    "Drawer",
    "Popover",
    "ConfirmDialog",
    "Toast",
    "ToastStack",
    "Alert",
    "Progress",
    "StatusBar",
    "StatusState",
    "EmptyState",
    "LoadingState",
    "FailureState",
    "Badge",
    "Divider",
    "Spinner",
    "Meter",
    "Pagination",
    "Accordion",
    "Tooltip",
    "AgentStream",
    "StructuredToolParts",
    "ApprovalQueue",
    "QuestionQueue",
    "PromptCompletion",
    "PromptHistory",
    "PromptTools",
    "WhichKey",
    "DocumentEditor",
    "ThemePicker",
    "ThemePreview",
    "Media",
    "Image",
    "DataGrid",
    "VirtualizedList",
  ];
  for (const name of documentedSurfaces) {
    assert.equal(productGuide.includes(`\x60${name}\x60`), true, `missing UI surface: ${name}`);
  }
  assert.match(api, /className=\{cx\("card"\)\}/u);
  for (const name of ["defineTheme", "createThemeProvider", "token", "glyph"]) {
    assert.equal(readme.includes(`\x60${name}\x60`), true, `missing theme helper: ${name}`);
  }
});

test("compiles the public product guide recipes with strict TypeScript", () => {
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
      "--skipLibCheck",
      "--allowImportingTsExtensions",
      "--exactOptionalPropertyTypes",
      "--noUncheckedIndexedAccess",
      "--verbatimModuleSyntax",
      "--isolatedModules",
      PRODUCT_GUIDE_FIXTURE,
    ],
    { cwd: PACKAGE_ROOT, encoding: "utf8" },
  );
  assert.equal(
    result.status,
    0,
    [result.stdout, result.stderr].filter((output) => output.length > 0).join("\n"),
  );
});
