import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import type { FrameSource } from "../src/frame-source.ts";

const PACKAGE_ROOT = join(import.meta.dirname, "..");
const REPOSITORY_ROOT = join(PACKAGE_ROOT, "../..");
const TYPESCRIPT_CLI = join(REPOSITORY_ROOT, "node_modules/typescript/bin/tsc");
const PRODUCT_GUIDE_FIXTURE = join(import.meta.dirname, "fixtures/product-guide.ts");
const MIGRATION_GUIDE_FIXTURE = join(import.meta.dirname, "fixtures/migration-guide.tsx");
const GETTING_STARTED_FIXTURE = join(import.meta.dirname, "fixtures/getting-started.tsx");
const OPACITY_BOUNDARY_FIXTURE = join(import.meta.dirname, "fixtures/opacity-boundary.tsx");
const FACADE_MANIFEST = join(REPOSITORY_ROOT, "packages/sytui/package.json");
const HOST_MANIFEST = join(REPOSITORY_ROOT, "packages/sytui-host-node/package.json");
const NATIVE_ARTIFACT_MANIFEST = join(
  REPOSITORY_ROOT,
  "packages/sytui-host-node/native-artifacts.json",
);
const ARCHITECTURE_DOCUMENT = join(REPOSITORY_ROOT, "docs/architecture.md");
const NATIVE_SESSION_MANIFEST = join(REPOSITORY_ROOT, "crates/sytui-native-session/Cargo.toml");
const NAPI_MANIFEST = join(REPOSITORY_ROOT, "crates/sytui-napi/Cargo.toml");
const PROCESS_BOUNDARY_PHRASE = /fail-closed\s+OS\/process\s+boundary/u;
const readDoc = (path) => readFileSync(join(PACKAGE_ROOT, path), "utf8");
const specManifest = JSON.parse(
  readFileSync(join(PACKAGE_ROOT, "../../spec/sytui/manifest.json"), "utf8"),
);
const facadeManifest = JSON.parse(readFileSync(FACADE_MANIFEST, "utf8"));
const hostManifest = JSON.parse(readFileSync(HOST_MANIFEST, "utf8"));
const nativeArtifactManifest = JSON.parse(readFileSync(NATIVE_ARTIFACT_MANIFEST, "utf8"));
const resolvesGettingStartedTarget = (siteRoot, target, crossTicketTargets) =>
  [
    /^https?:\/\//u.test(target),
    existsSync(join(siteRoot, target)),
    existsSync(join(REPOSITORY_ROOT, "docs/site", target)),
    crossTicketTargets.has(target),
  ].some(Boolean);

function assertProjectJsxConfiguration(document, label, jsxImportSource = "sytui") {
  const snippet = document.match(/```json\r?\n([\s\S]*?)\r?\n```/u);
  assert.ok(snippet?.[1], `${label} omits its tsconfig example`);
  assert.match(document, /`tsconfig\.json`/u, `${label} does not identify the config file`);
  const configuration = JSON.parse(snippet[1]);
  assert.equal(configuration.compilerOptions?.jsx, "react-jsx", `${label} JSX mode`);
  assert.equal(
    configuration.compilerOptions?.jsxImportSource,
    jsxImportSource,
    `${label} JSX runtime`,
  );
}

test("requires the process-boundary phrase across Markdown whitespace", () => {
  assert.match(
    "Production admission requires fail-closed OS/process\nboundary.",
    PROCESS_BOUNDARY_PHRASE,
  );
  assert.doesNotMatch(
    "Production admission requires OS/process boundary.",
    PROCESS_BOUNDARY_PHRASE,
  );
});

test("keeps JSX project options and removes per-file pragmas", () => {
  const repositoryReadme = readFileSync(join(PACKAGE_ROOT, "../../README.md"), "utf8");
  const readme = readDoc("README.md");
  const api = readDoc("docs/api.md");
  const migration = readDoc("docs/migration-guide.md");
  const productGuide = readDoc("docs/product-guide.md");
  const quickstart = readDoc("docs/quickstart.md");

  for (const [label, document, runtime] of [
    ["root README", repositoryReadme, "sytui"],
    ["facade README", readme, "@sytui/react"],
    ["migration guide", migration, "sytui"],
  ]) {
    assertProjectJsxConfiguration(document, label, runtime);
  }
  assert.match(
    readme,
    /native-tree snippets below use `jsxImportSource: "sytui"`/u,
    "facade README names the native JSX path next to its React snippet",
  );
  for (const [label, document] of [
    ["root README", repositoryReadme],
    ["facade README", readme],
    ["API guide", api],
    ["migration guide", migration],
    ["product guide", productGuide],
    ["quickstart", quickstart],
  ]) {
    assert.doesNotMatch(document, /\/\*\*\s*@jsxImportSource\b/u, `${label} uses a file pragma`);
  }
});

test("keeps public documentation aligned with the facade contracts", () => {
  const readme = readDoc("README.md");
  const api = readDoc("docs/api.md");
  const productGuide = readDoc("docs/product-guide.md");
  const quickstart = readDoc("docs/quickstart.md");
  const migration = readDoc("docs/migration-guide.md");
  const stability = readDoc("STABILITY.md");
  const repositoryReadme = readFileSync(join(PACKAGE_ROOT, "../../README.md"), "utf8");
  const contributing = readFileSync(join(PACKAGE_ROOT, "../../CONTRIBUTING.md"), "utf8");

  for (const [label, document] of [
    ["facade README", readme],
    ["API guide", api],
    ["product guide", productGuide],
    ["quickstart", quickstart],
    ["migration guide", migration],
    ["stability matrix", stability],
    ["root README", repositoryReadme],
  ]) {
    assert.doesNotMatch(
      document,
      /\b(?:createApp|createSytuiApp|runApp|runSytuiApp|createAppSource|staticSource|SytuiAppSource)\b/u,
      `${label} documents a removed application entry point`,
    );
  }
  assert.match(readme, /docs\/migration-guide\.md/u);
  assert.doesNotMatch(
    repositoryReadme,
    /optional for\s+TypeScript-only/iu,
    "the root README must not call the native runtime optional for TypeScript applications",
  );
  assert.match(repositoryReadme, /native artifact is always required/iu);
  assert.match(api, /keymapOptions\.timeoutMs/u);
  assert.match(api, /transportTimeoutMs/u);
  assert.match(api, /interaction\.snapshot\.keySequence/u);
  assert.match(api, /dispatch Escape to cancel safely/u);
  assert.match(api, /\[product guide\]\(\.\/product-guide\.md\)/u);
  assert.match(productGuide, /\[API guide\]\(\.\/api\.md\)/u);
  assert.match(productGuide, /\[stability matrix\]\(\.\.\/STABILITY\.md\)/u);
  assert.match(productGuide, /new TextInputController\(\{ maxLength: 80 \}\)/u);
  assert.match(productGuide, /import \{ TextInputController \} from "sytui\/ui"/u);
  assert.equal(productGuide.length > 0, true);
  for (const heading of [
    "## Catalogue",
    "## A responsive recipe",
    "## DataGrid and large data",
    "## Editor and document editing",
    "## Markdown and rich content",
    "## Image and cell fallback",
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

  for (const heading of [
    "## The target boundary",
    "## Runtime and package support",
    "## Unsupported runtime and artifact cells",
    "## React SDK and removed framework adapters",
    "## Before and after: application state and actions",
    "## Before and after: commands and focus",
    "## Before and after: bounded content and data",
    "## Styling and terminal capabilities",
    "## Deterministic tests before PTY tests",
    "## Migration checklist",
  ]) {
    assert.equal(migration.includes(heading), true, `missing migration heading: ${heading}`);
  }
  assert.match(migration, /`@sytui\/react` is the supported React 19 SDK/u);
  assert.doesNotMatch(migration, /only\s+supported\s+authoring\s+model/iu);
  assert.match(migration, /\| Native sytui JSX[^\n]*\|\s+`"react-jsx"`\s+\|\s+`"sytui"`\s+\|/u);
  assert.match(
    migration,
    /\| React via `@sytui\/react`[^\n]*\|\s+`"react-jsx"`\s+\|\s+`"@sytui\/react"`\s+\|/u,
  );
  assert.match(
    migration,
    /Choose native JSX \(`jsxImportSource: "sytui"`\) or React \(`jsxImportSource: "@sytui\/react"`\)/u,
  );
  assert.match(migration, /`jsx` to `"react-jsx"` and `jsxImportSource` to `"@sytui\/react"`/u);
  assert.match(migration, /`react@19\.3\.0`/u);
  assert.match(migration, /`react-reconciler@0\.34\.0`/u);
  assert.match(migration, /`FrameSource` bridge is\s+compatibility-only/u);
  assert.match(migration, /Vue and Solid packages have been removed/u);
  assert.doesNotMatch(migration, /internal staging only|not public or\s+supported/u);
  assert.match(migration, /\| `sytui`\s+\|/u);
  assert.match(migration, /\| `sytui\/ui`\s+\|/u);
  assert.match(migration, /dispatchControllerAction\(controller, context\)/u);
  assert.match(migration, /const sessionSource: FrameSource<null>/u);
  assert.match(migration, /const sessionActions = \{/u);
  assert.match(migration, /export \{ openedSessionId, sessionActions, sessionSource \}/u);
  assert.match(migration, /openedSessionId = session\.id/u);
  assert.match(migration, /renderer\.user\.clickTarget\(selectedSession\)/u);
  assert.match(migration, /openedRoutes\.includes\("keyboard"\)/u);
  assert.match(migration, /openedRoutes\.includes\("pointer"\)/u);
  assert.match(migration, /session \$\{disabledSession\.id\} is disabled/u);
  assert.match(migration, /disabledView\.node\?\.state\.disabled/u);
  assert.doesNotMatch(migration, /openedNode\s*=\s*context\.nodeId/u);
  assert.match(migration, /\| `@sytui\/controllers`\s+\|/u);
  assert.match(migration, /Node\.js.*`>=22.22.1 <23`/su);
  assert.match(migration, /Bun.*`>=1\.3 <2`/su);
  assert.match(migration, /missing or corrupted artifact.*incompatible cell/su);
  assert.match(migration, new RegExp(`Node\\.js.*${facadeManifest.engines.node}`, "su"));
  assert.match(migration, new RegExp(`Bun.*${hostManifest.engines.bun}`, "su"));
  assert.deepEqual(
    [...migration.matchAll(/`((?:darwin|linux|win32)-[^`]+)`/gu)]
      .map((match) => match[1])
      .toSorted((left, right) => left.localeCompare(right)),
    nativeArtifactManifest.cells
      .map((cell) => cell.id)
      .toSorted((left, right) => left.localeCompare(right)),
  );
  for (const errorCode of [
    "SYTUI_NATIVE_ARTIFACT_INVALID",
    "SYTUI_NATIVE_API_UNSUPPORTED",
    "SYTUI_NATIVE_PLATFORM_UNSUPPORTED",
    "SYTUI_NATIVE_ARTIFACT_MISSING",
    "SYTUI_NATIVE_LOAD_FAILED",
    "SYTUI_NATIVE_ARTIFACT_INTEGRITY_FAILED",
  ]) {
    assert.match(migration, new RegExp(errorCode, "u"));
  }
  const remedyByErrorCode = {
    SYTUI_NATIVE_ARTIFACT_INVALID: "Rebuild or install the complete native package",
    SYTUI_NATIVE_API_UNSUPPORTED: "Install a supported Node or Bun version",
    SYTUI_NATIVE_PLATFORM_UNSUPPORTED: "Use a declared artifact cell",
    SYTUI_NATIVE_ARTIFACT_MISSING: "Build/pack the complete host closure",
    SYTUI_NATIVE_LOAD_FAILED: "Verify the runtime, platform cell, checksum, and provenance",
    SYTUI_NATIVE_ARTIFACT_INTEGRITY_FAILED: "Discard the incomplete archive",
  };
  for (const [errorCode, remedy] of Object.entries(remedyByErrorCode)) {
    const row = migration.split("\n").find((line) => line.includes("`" + errorCode + "`"));
    assert.ok(row, `missing migration remedy row: ${errorCode}`);
    assert.match(row, new RegExp(remedy, "u"));
  }
  assert.match(migration, /Node `22\.23\.2`/u);
  assert.match(migration, /Bun `1\.3\.14`/u);
  for (const link of [
    "[quickstart](./quickstart.md)",
    "[API guide](./api.md)",
    "[support matrix](../STABILITY.md)",
    "[route matrix](../STABILITY.md#terminal-route-matrix)",
  ]) {
    assert.equal(migration.includes(link), true, `missing migration link: ${link}`);
  }
  for (const target of ["./quickstart.md", "./api.md", "../STABILITY.md"]) {
    assert.equal(
      existsSync(join(PACKAGE_ROOT, "docs", target)),
      true,
      `missing link target: ${target}`,
    );
  }
  const migrationFixture = readFileSync(MIGRATION_GUIDE_FIXTURE, "utf8");
  for (const [label, source] of [
    ["guide", migration],
    ["strict fixture", migrationFixture],
  ]) {
    const imports = new Set(
      [...source.matchAll(/\bfrom\s+["']([^"']+)["']/gu)].map((match) => match[1]),
    );
    assert.deepEqual(
      [...imports].toSorted((left, right) => left.localeCompare(right)),
      ["@sytui/testing", "sytui", "sytui/ui"].toSorted((left, right) => left.localeCompare(right)),
      `${label} must use only public runtime and test roots`,
    );
  }

  assert.match(stability, /jsxImportSource: "sytui"/u);
  assert.doesNotMatch(stability, /jsxImportSource: "@sytui\/jsx"/u);
  assert.match(stability, /packed Node and Bun consumers only on Windows build\s+`10\.0\.26200`/u);
  assert.match(
    stability,
    /route admission policy accepts declared Windows ConPTY builds at or above/u,
  );
  assert.match(stability, /`10\.0\.17763`/u);
  assert.match(stability, /ConPTY alone\s+does not enable Kitty graphics/u);
  assert.equal(
    stability.includes(`current core contract is \`sytui.core:${specManifest.revision}\``),
    true,
  );
  for (const [label, document] of [
    ["facade README", readme],
    ["facade API guide", api],
    ["product guide", productGuide],
    ["stability matrix", stability],
  ]) {
    assert.match(document, PROCESS_BOUNDARY_PHRASE, `${label} omits the process boundary`);
    assert.match(document, /Node built-in\s+imports/u, `${label} omits Node import denial`);
    assert.match(
      document,
      /filesystem,\s+network,\s+child-process,\s+process,\s+or environment/u,
      `${label} omits authority denial`,
    );
    assert.match(
      document,
      /unsupported platforms and runtimes are refused/iu,
      `${label} omits unsupported refusal`,
    );
    assert.match(document, /not a formally verified sandbox/u, `${label} omits verification scope`);
  }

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
    "Image",
    "DataGrid",
    "VirtualizedList",
  ];
  for (const name of documentedSurfaces) {
    assert.equal(productGuide.includes(`\x60${name}\x60`), true, `missing UI surface: ${name}`);
  }
  assert.match(api, /className=\{cx\("card"\)\}/u);
  assert.match(api, /`N` is a non-negative terminal-cell count for layout and radius utilities\./u);
  assert.match(api, /`opacity-N` uses an integer percentage from 0 through 100\./u);
  assert.ok(api.includes("ANSI cell output fails closed before publication with"));
  assert.ok(api.includes("SYTUI_STYLE_UNSUPPORTED_PROPERTY"));
  assert.ok(api.includes("terminal owns its default background"));
  assert.ok(api.includes('className="opacity-50"'));
  assert.ok(api.includes("style={{ paint: { opacity: 1 } }}"));
  for (const name of ["defineTheme", "createThemeProvider", "token", "glyph"]) {
    assert.equal(readme.includes(`\x60${name}\x60`), true, `missing theme helper: ${name}`);
  }
});

test("keeps architecture ownership links and validation commands executable", () => {
  const architecture = readFileSync(ARCHITECTURE_DOCUMENT, "utf8");
  const nativeSessionManifest = readFileSync(NATIVE_SESSION_MANIFEST, "utf8");
  const napiManifest = readFileSync(NAPI_MANIFEST, "utf8");
  const repositoryReadme = readFileSync(join(REPOSITORY_ROOT, "README.md"), "utf8");
  const contributing = readFileSync(join(REPOSITORY_ROOT, "CONTRIBUTING.md"), "utf8");

  assert.equal(repositoryReadme.includes("[architecture guide](docs/architecture.md)"), true);
  assert.equal(contributing.includes("[architecture guide](docs/architecture.md)"), true);
  assert.equal(contributing.includes("npm --workspace=@sytui/ui run typecheck"), false);
  assert.match(
    contributing,
    /`sytui-protocol` owns encoded mutation and event values and spec revisions\./u,
  );
  assert.match(
    contributing,
    /private Node-API\/session ABI and its TypeScript adaptation,[\s\S]*are jointly owned by `sytui-napi` and `@sytui\/host-node`/u,
  );
  assert.doesNotMatch(contributing, /protocol crate is the only wire-value contract/u);
  assert.match(architecture, /Physical terminal output \(single writer in @sytui\/host-node\)/u);
  assert.match(
    architecture,
    /`sytui-protocol` owns encoded mutation and event\s+values and spec revisions\./u,
  );
  assert.match(
    architecture,
    /`sytui-native-session` is the Rust implementation\s+core:[\s\S]*depends on `sytui-engine`,\s+`sytui-frontend`,\s+`sytui-protocol`,\s+and `sytui-terminal`/u,
  );
  assert.match(
    architecture,
    /`sytui-napi` is a thin Node-API binding[\s\S]*delegates\s+to `sytui-native-session`/u,
  );
  assert.match(
    architecture,
    /`@sytui\/host-node` supplies the TypeScript adaptation,[\s\S]*loads the packaged `sytui-napi` addon/u,
  );
  assert.match(
    architecture,
    /private Node-API\/session ABI is the\s+shared contract between those adapters/u,
  );
  assert.match(
    architecture,
    /^\| Rust native session implementation core \([^\n]+\)\s+\|\s+`sytui-native-session`\s+\|/mu,
  );
  assert.match(architecture, /^\| Thin Node-API binding \([^\n]+\)\s+\|\s+`sytui-napi`\s+\|/mu);
  assert.match(
    architecture,
    /^\| TypeScript host adaptation, Node loader, process-stream adapter, and physical output boundary\s+\|\s+`@sytui\/host-node`\s+\|/mu,
  );
  for (const dependency of ["sytui-engine", "sytui-frontend", "sytui-protocol", "sytui-terminal"]) {
    assert.match(
      nativeSessionManifest,
      new RegExp(`^${dependency} = \\{ workspace = true \\}$`, "mu"),
      `missing native-session dependency: ${dependency}`,
    );
    assert.equal(
      architecture.includes(`\`${dependency}\``),
      true,
      `missing native-session dependency in architecture map: ${dependency}`,
    );
  }
  assert.match(
    napiManifest,
    /^sytui-native-session = \{ path = "\.\.\/sytui-native-session", version = "0\.0\.0", features = \["napi"\] \}$/mu,
  );
  assert.doesNotMatch(nativeSessionManifest, /^sytui-napi\s*=/mu);
  assert.equal(hostManifest.native?.crate, "sytui-napi");
  assert.match(
    architecture,
    /^\| Encoded mutation and event values, plus spec revisions\s+\|\s+`sytui-protocol`\s+\|/mu,
  );
  for (const boundaryTerm of [
    "commit witnesses",
    "input provenance",
    "framed output",
    "queue counts",
    "wake/drain coordination",
  ]) {
    assert.match(
      architecture,
      new RegExp(boundaryTerm.split(" ").join("\\s+"), "u"),
      `missing native boundary term: ${boundaryTerm}`,
    );
  }
  assert.match(architecture, /preserves a recovery barrier/u);
  assert.match(architecture, /linked full-frame recovery commit/u);
  assert.match(architecture, /Incremental commits remain fenced/u);
  assert.doesNotMatch(architecture, /only wire-value contract/u);
  assert.match(
    architecture,
    /```text[\s\S]*TypeScript authoring and control plane[\s\S]*sytui-engine[\s\S]*Physical terminal output[\s\S]*```/u,
  );

  for (const responsibility of [
    "components",
    "reconciliation",
    "source state",
    "actions",
    "retained tree",
    "layout",
    "text/cells",
    "frame rendering",
    "terminal lifecycle",
    "wake handler",
    "bounded drain",
  ]) {
    assert.equal(
      architecture.includes(responsibility),
      true,
      `missing ownership term: ${responsibility}`,
    );
  }

  const links = architecture
    .split("](")
    .slice(1)
    .map((suffix) => suffix.split(")", 1)[0].split("#", 1)[0]);
  assert.ok(links.includes("../README.md"), "architecture package-map link is missing");
  for (const target of links) {
    assert.equal(
      existsSync(join(dirname(ARCHITECTURE_DOCUMENT), target)),
      true,
      `architecture link target is missing: ${target}`,
    );
  }

  const rootManifest = JSON.parse(readFileSync(join(REPOSITORY_ROOT, "package.json"), "utf8"));
  for (const script of ["check", "check:rust", "pack"]) {
    assert.equal(typeof rootManifest.scripts?.[script], "string", `missing root script: ${script}`);
    assert.equal(
      architecture.includes(`npm run ${script}`),
      true,
      `command not documented: npm run ${script}`,
    );
  }

  const workspaceCommands = [
    ["npm --workspace=sytui run test", "packages/sytui/package.json", "test"],
    [
      "npm --workspace=@sytui/controllers run test",
      "packages/sytui-controllers/package.json",
      "test",
    ],
    ["npm --workspace=@sytui/core run test", "packages/sytui-core/package.json", "test"],
    ["npm --workspace=@sytui/spec run test", "packages/sytui-spec/package.json", "test"],
    ["npm --workspace=@sytui/testing run test", "packages/sytui-testing/package.json", "test"],
    ["npm --workspace=@sytui/ui run test", "packages/sytui-ui/package.json", "test"],
    [
      "npm --workspace=@sytui/extension-sdk run test",
      "packages/sytui-extension-sdk/package.json",
      "test",
    ],
    [
      "npm --workspace=@sytui/extension-host run test",
      "packages/sytui-extension-host/package.json",
      "test",
    ],
    [
      "npm --workspace=@sytui/host-node run runtime:smoke:node",
      "packages/sytui-host-node/package.json",
      "runtime:smoke:node",
    ],
    [
      "npm --workspace=@example/sytui-showcase run check",
      "examples/sytui-showcase/package.json",
      "check",
    ],
    [
      "npm --workspace=@example/sytui-agent-console run check",
      "examples/sytui-agent-console/package.json",
      "check",
    ],
    [
      "npm --workspace=@example/sytui-pty-smoke run check",
      "examples/sytui-pty-smoke/package.json",
      "check",
    ],
  ];
  for (const [command, manifestPath, script] of workspaceCommands) {
    assert.equal(architecture.includes(command), true, `command not documented: ${command}`);
    const manifest = JSON.parse(readFileSync(join(REPOSITORY_ROOT, manifestPath), "utf8"));
    assert.equal(
      typeof manifest.scripts?.[script],
      "string",
      `missing workspace script: ${manifest.name} ${script}`,
    );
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

test("compiles the public migration guide before and after recipes", () => {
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
      "--skipLibCheck",
      "--allowImportingTsExtensions",
      "--exactOptionalPropertyTypes",
      "--noUncheckedIndexedAccess",
      "--verbatimModuleSyntax",
      "--isolatedModules",
      MIGRATION_GUIDE_FIXTURE,
    ],
    { cwd: PACKAGE_ROOT, encoding: "utf8" },
  );
  assert.equal(
    result.status,
    0,
    [result.stdout, result.stderr].filter((output) => output.length > 0).join("\n"),
  );
});

test("compiles the public opacity routes and typed override", () => {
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
      "--skipLibCheck",
      "--allowImportingTsExtensions",
      "--exactOptionalPropertyTypes",
      "--noUncheckedIndexedAccess",
      "--verbatimModuleSyntax",
      "--isolatedModules",
      OPACITY_BOUNDARY_FIXTURE,
    ],
    { cwd: PACKAGE_ROOT, encoding: "utf8" },
  );
  assert.equal(
    result.status,
    0,
    [result.stdout, result.stderr].filter((output) => output.length > 0).join("\n"),
  );
});
test("distinguishes external tutorial links from missing local targets", () => {
  const siteRoot = join(REPOSITORY_ROOT, "docs/site/getting-started");
  const crossTicketTargets = new Set();
  assert.equal(
    resolvesGettingStartedTarget(siteRoot, "https://example.com/guide.md", crossTicketTargets),
    true,
  );
  assert.equal(resolvesGettingStartedTarget(siteRoot, "first-app.md", crossTicketTargets), true);
  assert.equal(resolvesGettingStartedTarget(siteRoot, "missing.md", crossTicketTargets), false);
});

test("keeps the getting-started tutorial linked and compile-checked", () => {
  const siteRoot = join(REPOSITORY_ROOT, "docs/site/getting-started");
  const pages = [
    "index.md",
    "first-app.md",
    "stateful-dashboard.md",
    "input-and-lifecycle.md",
    "styling.md",
    "testing.md",
  ].map((name) => readFileSync(join(siteRoot, name), "utf8"));
  const [landingPage, ...secondaryPages] = pages;
  assert.ok(landingPage);
  for (const heading of [
    "## Requirements",
    "## Install from this checkout",
    "../reference/stability.md",
    "first-app.md",
    "stateful-dashboard.md",
    "input-and-lifecycle.md",
    "styling.md",
    "testing.md",
  ]) {
    assert.equal(landingPage.includes(heading), true, `missing getting-started entry: ${heading}`);
  }
  const crossTicketTargets = new Set(["../reference/stability.md"]);
  for (const page of pages) {
    assert.doesNotMatch(page, /from\s+["']@sytui\/(?!(?:testing|react)["'])/u);
    for (const match of page.matchAll(/\]\(([^)#]+)(?:#[^)]+)?\)/gu)) {
      const target = match[1];
      assert.ok(target);
      assert.equal(
        resolvesGettingStartedTarget(siteRoot, target, crossTicketTargets),
        true,
        `missing getting-started link target: ${target}`,
      );
    }
  }
  assert.equal(secondaryPages.length, 5, "getting-started secondary page set changed");
  for (const page of secondaryPages) {
    assert.doesNotMatch(page, /support status|stability and release/iu);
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
      "sytui",
      "--skipLibCheck",
      "--allowImportingTsExtensions",
      "--exactOptionalPropertyTypes",
      "--noUncheckedIndexedAccess",
      "--verbatimModuleSyntax",
      "--isolatedModules",
      GETTING_STARTED_FIXTURE,
    ],
    { cwd: PACKAGE_ROOT, encoding: "utf8" },
  );
  assert.equal(
    result.status,
    0,
    [result.stdout, result.stderr].filter((output) => output.length > 0).join("\n"),
  );
});
