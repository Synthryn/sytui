import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const SCRIPT_ROOT = dirname(new URL(import.meta.url).pathname);
const REPOSITORY_ROOT = resolve(SCRIPT_ROOT, "..");
const SITE_ROOT = resolve(REPOSITORY_ROOT, "docs/site");
const GUIDE_ROOT = resolve(SITE_ROOT, "guides");
const require = createRequire(import.meta.url);
const TYPESCRIPT_CLI = resolve(require.resolve("typescript"), "..", "..", "bin", "tsc");
const TSX_CLI = resolve(dirname(require.resolve("tsx/package.json")), "dist/cli.mjs");
const GUIDE_FILES = [
  "animation-and-motion.md",
  "common-workflows.md",
  "opentui-migration.md",
  "keyboard-pointer-responsive.md",
  "responsive-layout.md",
  "website-chat.md",
  "agent-integration.md",
  "web-interactive-composition.md",
  "forms-editor.md",
  "navigation-overlays.md",
  "tables-virtualization.md",
  "markdown-code-transcript.md",
  "themes-utilities.md",
  "tailwind-css-migration.md",
  "tailwind-showcase.md",
  "testing.md",
];
const MARKDOWN_FILES = ["index.md", ...GUIDE_FILES];
const COMPILE_DOCUMENTS = [
  ...MARKDOWN_FILES.map((file) => ({ file: `guides/${file}`, path: resolve(GUIDE_ROOT, file) })),
  {
    file: "getting-started/styling.md",
    path: resolve(SITE_ROOT, "getting-started/styling.md"),
  },
];
const APPROVED_REPOSITORY_LINKS = new Set(["../../../packages/sytui/STABILITY.md"]);

function isExternalLink(target) {
  return /^(?:[a-z][a-z\d+.-]*:|\/\/)/iu.test(target);
}

function isWithin(root, path) {
  const pathFromRoot = relative(root, path);
  return pathFromRoot === "" || (!pathFromRoot.startsWith("..") && !pathFromRoot.startsWith(sep));
}

function snippets(document) {
  return [...document.matchAll(/```(tsx|ts)\n([\s\S]*?)\n```/gu)].map(
    ([, language, source], index) => ({ language, source, index }),
  );
}

function withScratchDirectory(prefix, callback) {
  const cacheDirectory = resolve(REPOSITORY_ROOT, ".cache");
  mkdirSync(cacheDirectory, { recursive: true });
  const scratch = mkdtempSync(resolve(cacheDirectory, `${prefix}-`));
  try {
    return callback(scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function recipeExtension(language) {
  return language === "tsx" ? "tsx" : "ts";
}

function compileCookbookRecipes(scratch) {
  for (const { file, path } of COMPILE_DOCUMENTS) {
    const document = readFileSync(path, "utf8");
    const guideSnippets = snippets(document);
    assert.ok(guideSnippets.length > 0, `${file} has no TypeScript recipe`);
    guideSnippets.forEach(({ language, source, index }) => {
      const fixture = resolve(
        scratch,
        `${file.replaceAll("/", "-")}-${index}.${recipeExtension(language)}`,
      );
      writeFileSync(fixture, source, "utf8");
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
        { cwd: REPOSITORY_ROOT, encoding: "utf8" },
      );
      assert.equal(
        result.status,
        0,
        `${file} recipe ${index + 1} failed:\n${result.stdout}${result.stderr}`,
      );
    });
  }
}

function assertCookbookLink(guideFile, target) {
  const path = (target ?? "").trim().split(/[?#]/u, 1)[0];
  if (path.length === 0 || isExternalLink(path)) return;
  const targetPath = resolve(dirname(resolve(GUIDE_ROOT, guideFile)), path);
  assert.ok(
    APPROVED_REPOSITORY_LINKS.has(path) || isWithin(SITE_ROOT, targetPath),
    `${guideFile} links outside docs/site: ${target}`,
  );
  assert.ok(
    APPROVED_REPOSITORY_LINKS.has(path) || existsSync(targetPath),
    `${guideFile} links to missing ${target}`,
  );
}

function assertCookbookLinks() {
  for (const guideFile of MARKDOWN_FILES) {
    const document = readFileSync(resolve(GUIDE_ROOT, guideFile), "utf8");
    for (const [, target] of document.matchAll(/\[[^\]]+\]\(([^)]+)\)/gu)) {
      assertCookbookLink(guideFile, target);
    }
    if (guideFile === "common-workflows.md") {
      const recipe = snippets(document).find(({ source }) => source.includes("ReviewScreen"));
      assert.match(
        recipe?.source ?? "",
        /(?=[\s\S]*"review\.file\.parser":[\s\S]*?selectedFile: "src\/parser\.ts"[\s\S]*?threadOpen: false)defaultAction="cancel"[\s\S]*"review\.post\.open"[\s\S]*confirmationOpen: true[\s\S]*"review\.post\.cancel"[\s\S]*confirmationOpen: false[\s\S]*"review\.post\.confirm"[\s\S]*draft\.snapshot\.value\.trim\(\)[\s\S]*postedComment: comment/u,
      );
    }
  }
}

function executeFeaturedTestingRecipe(scratch) {
  const document = readFileSync(resolve(GUIDE_ROOT, "testing.md"), "utf8");
  const recipe = snippets(document)[0];
  assert.ok(recipe !== undefined, "testing.md has no executable recipe");
  const fixture = resolve(scratch, "testing-recipe.tsx");
  const tsconfig = resolve(scratch, "tsconfig.json");
  writeFileSync(fixture, recipe.source, "utf8");
  writeCookbookTsconfig(tsconfig);
  const result = spawnSync(process.execPath, [TSX_CLI, "--tsconfig", tsconfig, fixture], {
    cwd: REPOSITORY_ROOT,
    encoding: "utf8",
  });
  assert.equal(
    result.status,
    0,
    `testing recipe execution failed:\n${result.stdout}${result.stderr}`,
  );
}

void test("compiles every cookbook TypeScript recipe against public packages", () =>
  withScratchDirectory("sytui-cookbook", compileCookbookRecipes));

void test("keeps the animation recipe on public application roots", () => {
  const document = readFileSync(resolve(GUIDE_ROOT, "animation-and-motion.md"), "utf8");
  assert.doesNotMatch(document, /from\s+["']@sytui\/(?:host-node|jsx|ui)["']/u);
});

void test("keeps cookbook links and review drafts safe", assertCookbookLinks);

void test("executes the featured testing recipe", () =>
  withScratchDirectory("sytui-cookbook-run", executeFeaturedTestingRecipe));

function executeMediaHandoffRecipe(scratch) {
  const document = readFileSync(resolve(GUIDE_ROOT, "opentui-migration.md"), "utf8");
  const recipe = snippets(document).find(({ source }) => source.includes("createBuildPreview"));
  assert.ok(recipe !== undefined, "opentui-migration.md has no Media handoff recipe");
  const fixture = resolve(scratch, "media-handoff-recipe.ts");
  const tsconfig = resolve(scratch, "tsconfig.json");
  writeCookbookTsconfig(tsconfig);
  const contract = String.raw`
import assert from "node:assert/strict";

const pngBase64 = "iVBORw0KGgo=";
let unsupportedAcquires = 0;
const unsupported = createBuildPreview(
  {
    generation: "7",
    capabilities: { images: false, profile: "cell" },
    acquire() {
      unsupportedAcquires += 1;
      return null;
    },
  },
  pngBase64,
);
assert.equal(JSON.stringify(unsupported.view).includes("No preview"), true);
unsupported.dispose();
assert.equal(unsupportedAcquires, 0);

const releases = [];
let requestSignal;
const supportedRoute = {
  generation: "8",
  capabilities: { images: true, profile: "media" },
  acquire(request) {
    requestSignal = request.signal;
    return {
      id: "media/cookbook",
      protocol: request.protocol,
      release() {
        releases.push("media/cookbook");
      },
    };
  },
};
const cancelled = createBuildPreview(supportedRoute, pngBase64);
cancelled.cancel();
assert.equal(requestSignal?.aborted, true);
assert.deepEqual(releases, ["media/cookbook"]);
cancelled.dispose();
assert.deepEqual(releases, ["media/cookbook"]);

const closed = createBuildPreview(supportedRoute, pngBase64);
closed.release();
closed.dispose();
assert.deepEqual(releases, ["media/cookbook", "media/cookbook"]);

const disposed = createBuildPreview(supportedRoute, pngBase64);
disposed.dispose();
assert.deepEqual(releases, ["media/cookbook", "media/cookbook", "media/cookbook"]);
`;
  writeFileSync(fixture, `${recipe.source}\n${contract}`, "utf8");
  const result = spawnSync(process.execPath, [TSX_CLI, "--tsconfig", tsconfig, fixture], {
    cwd: REPOSITORY_ROOT,
    encoding: "utf8",
  });
  assert.equal(
    result.status,
    0,
    `Media handoff consumer contract failed:\n${result.stdout}${result.stderr}`,
  );
}

void test("executes the public Media handoff with no-graphics and disposal paths", () =>
  withScratchDirectory("sytui-media-handoff-run", executeMediaHandoffRecipe));

function executeKeyboardPointerResponsiveRecipe(scratch) {
  const document = readFileSync(resolve(GUIDE_ROOT, "keyboard-pointer-responsive.md"), "utf8");
  const recipe = snippets(document)[0];
  assert.ok(recipe !== undefined, "keyboard-pointer-responsive.md has no layout recipe");
  const fixture = resolve(scratch, "keyboard-pointer-responsive-recipe.tsx");
  const tsconfig = resolve(scratch, "tsconfig.json");
  writeFileSync(
    tsconfig,
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        jsx: "react-jsx",
        jsxImportSource: "sytui",
      },
    }),
    "utf8",
  );
  const renderCheck = String.raw`
import assert from "node:assert/strict";
import { createStyleStateSnapshot } from "@sytui/core";
import { createComponentTestRenderer } from "@sytui/testing";

const routes = [];
for (const columns of [20, 40, 80]) {
  const renderer = createComponentTestRenderer(BuildScreen({ runs: 0 }, { columns, rows: 8 }), {
    actions: {
      "build.run": ({ inputRoute }) => routes.push(inputRoute),
    },
    styleEnvironment: { mouse: true, noColor: true },
    keymap: keymapResult.value,
    viewport: { columns, rows: 8 },
  });
  try {
    assert.equal(renderer.output.frame.columns, columns);
    const button = renderer.screen.getByRole("button", { name: "run build" });
    assert.equal(renderer.screen.text.includes(columns === 20 ? "Run" : "Run build"), true);
    const pointer = await renderer.user.clickTarget(button);
    assert.equal(pointer.ok, true);
    if (!pointer.ok) throw new Error("pointer route failed");
    assert.equal(pointer.value.command?.commandId, "build.run");
    assert.equal(pointer.value.command?.inputRoute, "pointer");
    const keyboard = await renderer.user.keyboard("Control+B");
    assert.equal(keyboard.ok, true);
    if (!keyboard.ok) throw new Error("keyboard route failed");
    assert.equal(keyboard.value.command?.commandId, "build.run");
    assert.equal(keyboard.value.command?.inputRoute, "keyboard");
  } finally {
    assert.equal(renderer.dispose().ok, true);
  }
}
assert.deepEqual(routes, ["pointer", "keyboard", "pointer", "keyboard", "pointer", "keyboard"]);

function buttonPaint(renderer) {
  const button = renderer.screen.getByRole("button", { name: "run build" });
  const node = renderer.output.scene.nodes.find((candidate) => candidate.id === button.nodeId);
  assert.ok(node !== undefined, "run build scene node is missing");
  return node.style.paint;
}

const baselineRenderer = createComponentTestRenderer(
  BuildScreen({ runs: 0 }, { columns: 40, rows: 8 }),
  { styleEnvironment: { mouse: true }, viewport: { columns: 40, rows: 8 } },
);
const baselineButton = baselineRenderer.screen.getByRole("button", { name: "run build" });
const hoverAndFocus = createStyleStateSnapshot({
  focusedNodeId: BigInt(baselineButton.nodeId),
  hoveredNodeId: BigInt(baselineButton.nodeId),
  interaction: baselineRenderer.output.interaction,
});
assert.equal(baselineRenderer.dispose().ok, true);

const styledRenderer = createComponentTestRenderer(
  BuildScreen({ runs: 0 }, { columns: 40, rows: 8 }),
  {
    styleEnvironment: { mouse: true },
    styleState: hoverAndFocus,
    viewport: { columns: 40, rows: 8 },
  },
);
try {
  assert.equal(buttonPaint(styledRenderer).emphasis.includes("inverse"), true);
  assert.equal(buttonPaint(styledRenderer).emphasis.includes("underline"), true);
} finally {
  assert.equal(styledRenderer.dispose().ok, true);
}

const disabledRenderer = createComponentTestRenderer(BuildScreen({ runs: 3 }, { columns: 40, rows: 8 }), {
  styleEnvironment: { mouse: true, noColor: true },
  viewport: { columns: 40, rows: 8 },
});
try {
  const disabledButton = disabledRenderer.screen.getByRole("button", { name: "run build" });
  const node = disabledRenderer.output.scene.nodes.find(
    (candidate) => candidate.id === disabledButton.nodeId,
  );
  assert.ok(node !== undefined, "disabled run build scene node is missing");
  assert.equal(node.style.paint.emphasis.includes("dim"), true);
  assert.equal(node.style.paint.foreground, "default");
} finally {
  assert.equal(disabledRenderer.dispose().ok, true);
}

source.setState({ runs: 0 });
const guardedRenderer = createComponentTestRenderer(source, {
  actions: { "build.run": () => runBuild() },
  keymap: keymapResult.value,
  styleEnvironment: { mouse: true },
  viewport: { columns: 40, rows: 8 },
});
try {
  for (let run = 0; run < 3; run += 1) {
    const button = guardedRenderer.screen.getByRole("button", { name: "run build" });
    const pointer = await guardedRenderer.user.clickTarget(button);
    assert.equal(pointer.ok, true);
    await guardedRenderer.user.idle();
  }
  assert.equal(source.getSnapshot().runs, 3);
  const disabledButton = guardedRenderer.screen.getByRole("button", { name: "run build" });
  const disabledPointer = await guardedRenderer.user.clickTarget(disabledButton);
  assert.equal(disabledPointer.ok, true);
  if (!disabledPointer.ok) throw new Error("disabled pointer route failed");
  assert.equal(disabledPointer.value.command, null);
  assert.equal(source.getSnapshot().runs, 3);
  const disabledKeyboard = await guardedRenderer.user.keyboard("Control+B");
  assert.equal(disabledKeyboard.ok, true);
  assert.equal(source.getSnapshot().runs, 3);
} finally {
  assert.equal(guardedRenderer.dispose().ok, true);
  source.dispose();
}
`;
  writeFileSync(fixture, `${recipe.source}\n${renderCheck}`, "utf8");
  const result = spawnSync(process.execPath, [TSX_CLI, "--tsconfig", tsconfig, fixture], {
    cwd: REPOSITORY_ROOT,
    encoding: "utf8",
  });
  assert.equal(
    result.status,
    0,
    `keyboard-pointer responsive recipe failed:\n${result.stdout}${result.stderr}`,
  );
}

void test("renders keyboard-pointer responsive recipe at 20 columns", () =>
  withScratchDirectory(
    "sytui-keyboard-pointer-responsive-run",
    executeKeyboardPointerResponsiveRecipe,
  ));

function executeResponsiveAppShellRecipe(scratch) {
  const document = readFileSync(resolve(GUIDE_ROOT, "responsive-layout.md"), "utf8");
  const recipe = snippets(document)[0];
  assert.ok(recipe !== undefined, "responsive-layout.md has no AppShell recipe");
  const fixture = resolve(scratch, "responsive-appshell-recipe.tsx");
  const tsconfig = resolve(scratch, "tsconfig.json");
  writeFileSync(
    tsconfig,
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        jsx: "react-jsx",
        jsxImportSource: "sytui",
      },
    }),
    "utf8",
  );
  const renderCheck = String.raw`
import assert from "node:assert/strict";
import { createComponentTestRenderer } from "@sytui/testing";

function requireCommand(result, commandId, inputRoute, commandTargets) {
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error("input route failed for " + commandId);
  const command = result.value.command;
  assert.ok(command !== null, "input route did not produce a command");
  assert.equal(command.inputRoute, inputRoute);
  const target = commandTargets.find((candidate) => candidate.commandId === command.commandId);
  assert.ok(target !== undefined, "command target was not published");
  assert.equal(target.semanticCommandId, commandId);
  assert.equal(target.actionId.toString(), command.actionId);
  assert.equal(target.nodeId.toString(), command.targetId.toString());
}

const renderer = createComponentTestRenderer(source, {
  actions,
  styleEnvironment: { mouse: true, noColor: true },
  viewport: { columns: 20, rows: 24 },
});
try {
  assert.equal(renderer.output.frame.columns, 20);
  assert.equal(source.getSnapshot().drawerOpen, false);
  assert.equal(renderer.screen.queryByRole("menu", { name: "nav" }), null);

  const toggle = renderer.screen.getByRole("button", { name: "open nav" });
  assert.equal((await renderer.user.keyboard("Tab")).ok, true);
  assert.equal(renderer.screen.queryFocused(), toggle.nodeId);
  const toggleTargets = renderer.output.interaction.commandTargets;
  assert.equal(
    toggleTargets.filter((target) => target.semanticCommandId === "navigation.drawer.toggle")
      .length,
    1,
  );
  const keyboardOpen = await renderer.user.keyboard("Enter");
  requireCommand(keyboardOpen, "navigation.drawer.toggle", "keyboard", toggleTargets);
  assert.equal(source.getSnapshot().drawerOpen, true);
  const modalScope = renderer.output.interaction.focusScopes.findLast((scope) => scope.modal);
  assert.ok(modalScope !== undefined, "drawer did not create a modal focus scope");
  const focusedNodeId = renderer.screen.queryFocused();
  assert.notEqual(focusedNodeId, null);
  assert.ok(modalScope.nodeIds.includes(BigInt(focusedNodeId)));

  const escapeTargets = renderer.output.interaction.commandTargets;
  const escapeClose = await renderer.user.keyboard("Escape");
  requireCommand(escapeClose, "navigation.drawer.close", "keyboard", escapeTargets);
  assert.equal(source.getSnapshot().drawerOpen, false);

  const pointerToggleTargets = renderer.output.interaction.commandTargets;
  const pointerOpen = await renderer.user.clickTarget(
    renderer.screen.getByRole("button", { name: "open nav" }),
  );
  requireCommand(pointerOpen, "navigation.drawer.toggle", "pointer", pointerToggleTargets);
  assert.equal(source.getSnapshot().drawerOpen, true);
  const cancelTargets = renderer.output.interaction.commandTargets;
  const pointerCancel = await renderer.user.clickTarget(
    renderer.screen.getByRole("button", { name: "close nav" }),
  );
  requireCommand(pointerCancel, "navigation.drawer.close", "pointer", cancelTargets);
  assert.equal(source.getSnapshot().drawerOpen, false);

  for (const columns of [80, 120]) {
    assert.equal((await renderer.user.resize(columns, 24)).ok, true);
    assert.equal(renderer.output.frame.columns, columns);
    assert.equal(renderer.screen.queryByRole("button", { name: "open nav" }), null);
    assert.equal(renderer.screen.queryByRole("menu", { name: "nav" }), null);
    assert.equal(renderer.screen.text.split("Projects").length - 1, 1);
    assert.equal(renderer.screen.text.includes("Workspace overview"), true);
  }
} finally {
  assert.equal(renderer.dispose().ok, true);
}
source.dispose();
`;
  writeFileSync(fixture, `${recipe.source}\n${renderCheck}`, "utf8");
  const result = spawnSync(process.execPath, [TSX_CLI, "--tsconfig", tsconfig, fixture], {
    cwd: REPOSITORY_ROOT,
    encoding: "utf8",
  });
  assert.equal(
    result.status,
    0,
    `AppShell drawer recipe failed:\n${result.stdout}${result.stderr}`,
  );
}

void test("executes the controlled AppShell drawer recipe at 20, 80, and 120 columns", () =>
  withScratchDirectory("sytui-appshell-recipe", executeResponsiveAppShellRecipe));

function executeWebsiteChatRecipe(scratch) {
  const document = readFileSync(resolve(GUIDE_ROOT, "website-chat.md"), "utf8");
  const recipe = snippets(document)[0];
  assert.ok(recipe !== undefined, "website-chat.md has no layout recipe");
  const fixture = resolve(scratch, "website-chat-recipe.tsx");
  const tsconfig = resolve(scratch, "tsconfig.json");
  writeFileSync(
    tsconfig,
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        jsx: "react-jsx",
        jsxImportSource: "sytui",
      },
    }),
    "utf8",
  );
  const renderCheck = String.raw`
import assert from "node:assert/strict";
import { createComponentTestRenderer } from "@sytui/testing";

function requireCommand(result, commandId, inputRoute) {
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error("input route failed for " + commandId);
  assert.equal(result.value.command?.commandId, commandId);
  assert.equal(result.value.command?.inputRoute, inputRoute);
}
const activate = async (renderer, name, commandId) =>
  requireCommand(
    await renderer.user.clickTarget(renderer.screen.getByRole("button", { name })),
    commandId,
    "pointer",
  );

for (const columns of [120, 80, 40, 20]) {
  history.product = makeHistory("product");
  history.support = makeHistory("support");
  CHAT_ACTIONS["chat.thread.product"]();
  const renderContext = { viewport: { columns, rows: 24 } };
  const view = () => chatSource.render(chatSource.getSnapshot(), renderContext);
  const renderer = createComponentTestRenderer(view(), {
    actions: CHAT_ACTIONS,
    viewport: renderContext.viewport,
  });
  try {
    assert.deepEqual([renderer.output.frame.columns, renderer.output.frame.rows], [columns, 24]);
    assert.ok(renderer.output.accessibility.nodes.some((node) => node.name === "messages"));
    assert.ok(renderer.output.accessibility.nodes.some((node) => node.name === "message composer"));

    await activate(renderer, "Support thread", "chat.thread.support");
    renderer.rerender(view());
    assert.match(renderer.screen.captureText(), /Support[\s\S]*guide note/u);
    const historyChildren = chatSource.getSnapshot().messages;
    const tailOffset = timeline.snapshot.offset;
    await activate(renderer, "older messages", "chat.timeline.older");
    assert.equal(timeline.snapshot.offset, tailOffset - timeline.snapshot.viewportSize);
    requireCommand(await renderer.user.keyboard("o"), "chat.timeline.older", "keyboard");
    assert.equal(timeline.snapshot.offset, tailOffset - 2 * timeline.snapshot.viewportSize);
    assert.equal(chatSource.getSnapshot().messages, historyChildren);
    assert.equal(chatSource.getSnapshot().followTail, false);
    await activate(renderer, "latest messages", "chat.timeline.latest");
    assert.equal(timeline.snapshot.offset, timeline.snapshot.maxOffset);
    assert.deepEqual(
      chatSource.getSnapshot().messages.map((message) => message.id),
      historyChildren.map((message) => message.id),
    );
    requireCommand(await renderer.user.keyboard("n"), "chat.timeline.latest", "keyboard");
    assert.equal(chatSource.getSnapshot().followTail, true);

    const timelineRegion = renderer.screen.getByRole("region", { name: "messages" });
    assert.equal((await renderer.user.clickTarget(timelineRegion)).ok, true);
    requireCommand(
      await renderer.user.keyboard("End"),
      "virtualization.scroll",
      "keyboard",
    );
    const tailId = 30_000 + columns;
    appendChatMessage("support", { id: tailId, role: "assistant", content: "new reply" });
    renderer.rerender(view());
    assert.equal(chatSource.getSnapshot().messages.at(-1)?.id, tailId);
    assert.equal(timeline.snapshot.offset, timeline.snapshot.maxOffset);
    const bounds = timelineRegion.node?.bounds;
    assert.ok(bounds !== null && bounds !== undefined, "timeline has visible cell bounds");
    const wheel = await renderer.user.pointer({
      action: "wheel",
      column: bounds.column,
      row: bounds.row,
      delta: -1,
    });
    requireCommand(wheel, "virtualization.scroll", "pointer");
    assert.equal(chatSource.getSnapshot().followTail, false);
    const parkedMessages = chatSource.getSnapshot().messages;
    const pendingId = 31_000 + columns;
    appendChatMessage("support", { id: pendingId, role: "assistant", content: "later reply" });
    assert.equal(chatSource.getSnapshot().messages, parkedMessages);
    assert.equal(chatSource.getSnapshot().pending, 1);
    renderer.rerender(view());
    await activate(renderer, "new messages 1", "chat.timeline.latest");
    assert.equal(chatSource.getSnapshot().messages.at(-1)?.id, pendingId);
    assert.equal(chatSource.getSnapshot().pending, 0);
  } finally {
    const disposed = renderer.dispose();
    assert.equal(disposed.ok, true);
  }
}
`;
  writeFileSync(fixture, `${recipe.source}\n${renderCheck}`, "utf8");
  const result = spawnSync(process.execPath, [TSX_CLI, "--tsconfig", tsconfig, fixture], {
    cwd: REPOSITORY_ROOT,
    encoding: "utf8",
  });
  assert.equal(
    result.status,
    0,
    `website chat render recipe failed:\n${result.stdout}${result.stderr}`,
  );
}

void test("renders the website chat recipe at supported terminal widths", () =>
  withScratchDirectory("sytui-website-chat-run", executeWebsiteChatRecipe));

function executeComposerLifecycleRecipe(scratch) {
  const document = readFileSync(resolve(GUIDE_ROOT, "website-chat.md"), "utf8");
  const recipe = snippets(document)[1];
  assert.ok(recipe !== undefined, "website-chat.md has no Composer lifecycle recipe");
  const fixture = resolve(scratch, "composer-lifecycle-recipe.tsx");
  const tsconfig = resolve(scratch, "tsconfig.json");
  writeFileSync(
    tsconfig,
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        jsx: "react-jsx",
        jsxImportSource: "sytui",
      },
    }),
    "utf8",
  );
  const renderCheck = String.raw`
import assert from "node:assert/strict";
import { createComponentTestRenderer } from "@sytui/testing";

function requireCommand(result, commandId, commandTargets, inputRoute) {
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error("input route failed for " + commandId);
  const command = result.value.command;
  assert.ok(command !== null, "input route did not produce a command");
  assert.equal(command.inputRoute, inputRoute);
  assert.notEqual(command.actionId, null);
  assert.notEqual(command.targetId, null);
  const target = commandTargets.find((candidate) => candidate.commandId === command.commandId);
  assert.ok(target !== undefined, "command target was not published");
  assert.equal(target.semanticCommandId, commandId);
  assert.equal(target.actionId.toString(), command.actionId);
  assert.equal(target.nodeId.toString(), command.targetId.toString());
}

let resolveSend;
const sendWork = new Promise((resolve) => {
  resolveSend = resolve;
});
const example = createComposerExample(() => sendWork);
example.controller.setValue("hello");
const renderer = createComponentTestRenderer(example.view(), {
  actions: example.actions,
  viewport: { columns: 80, rows: 12 },
});
try {
  const input = renderer.screen.getByRole("textbox", { name: "composer input" });
  assert.equal((await renderer.user.clickTarget(input)).ok, true);
  requireCommand(
    await renderer.user.keyboard("Control+Enter"),
    "chat.send",
    renderer.output.interaction.commandTargets,
    "keyboard",
  );
  assert.equal(example.state.status, "loading");
  resolveSend();
  await sendWork;
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(example.state.status, "success");
  assert.equal(example.controller.snapshot.value, "");
} finally {
  assert.equal(renderer.dispose().ok, true);
}
example.dispose();
assert.equal(example.controller.disposed, true);

let resolvePending;
let observedSignal;
const pendingWork = new Promise((resolve) => {
  resolvePending = resolve;
});
const pending = createComposerExample((_draft, signal) => {
  observedSignal = signal;
  return pendingWork;
});
pending.controller.setValue("draft");
pending.actions["chat.send"]();
const pendingRenderer = createComponentTestRenderer(pending.view(), {
  actions: pending.actions,
  viewport: { columns: 80, rows: 12 },
});
try {
  const input = pendingRenderer.screen.getByRole("textbox", { name: "composer input" });
  assert.equal((await pendingRenderer.user.clickTarget(input)).ok, true);
  requireCommand(
    await pendingRenderer.user.keyboard("Escape"),
    "chat.cancel",
    pendingRenderer.output.interaction.commandTargets,
    "keyboard",
  );
  assert.equal(pending.state.status, "idle");
  assert.equal(pending.controller.snapshot.value, "");
  assert.equal(observedSignal.aborted, true);

  resolvePending();
  await pendingWork;
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(pending.state.status, "idle");

  const stop = pendingRenderer.screen.getByRole("button", { name: "stop" });
  requireCommand(
    await pendingRenderer.user.clickTarget(stop),
    "chat.cancel",
    pendingRenderer.output.interaction.commandTargets,
    "pointer",
  );
} finally {
  assert.equal(pendingRenderer.dispose().ok, true);
}
pending.dispose();
assert.equal(pending.controller.disposed, true);
`;
  writeFileSync(fixture, `${recipe.source}\n${renderCheck}`, "utf8");
  const result = spawnSync(process.execPath, [TSX_CLI, "--tsconfig", tsconfig, fixture], {
    cwd: REPOSITORY_ROOT,
    encoding: "utf8",
  });
  assert.equal(
    result.status,
    0,
    `Composer lifecycle recipe failed:\n${result.stdout}${result.stderr}`,
  );
}

void test("executes the Composer lifecycle recipe with keyboard and pointer routes", () =>
  withScratchDirectory("sytui-composer-lifecycle-run", executeComposerLifecycleRecipe));

function executeAgentIntegrationRecipe(scratch) {
  const document = readFileSync(resolve(GUIDE_ROOT, "agent-integration.md"), "utf8");
  const recipe = snippets(document)[0];
  assert.ok(recipe !== undefined, "agent-integration.md has no integration recipe");
  const fixture = resolve(scratch, "agent-integration-recipe.tsx");
  const tsconfig = resolve(scratch, "tsconfig.json");
  writeCookbookTsconfig(tsconfig);
  const renderCheck = String.raw`
import assert from "node:assert/strict";
import { createComponentTestRenderer } from "@sytui/testing";

const prompts = [];
const cancelledRuns = [];
let submittedRunId;
let resolvePrompt;
const promptWork = new Promise((resolve) => {
  resolvePrompt = resolve;
});
const workspace = createAgentWorkspace((prompt, runId) => {
  prompts.push(prompt);
  submittedRunId = runId;
  return promptWork;
}, {
  maxStreamEntries: 2,
  onCancel: (runId) => cancelledRuns.push(runId),
});
const renderer = createComponentTestRenderer(workspace.source, {
  actionRegistry: workspace.actionRegistry,
  viewport: { columns: 120, rows: 96 },
});

try {
  assert.equal(workspace.ingest({ type: "assistant.started", id: "answer", title: "answer" }), true);
  assert.equal(workspace.ingest({ type: "assistant.delta", id: "answer", text: "partial" }), true);
  assert.equal(workspace.stream.snapshot.entries.at(-1)?.content, "partial");
  assert.equal(workspace.ingest({ type: "assistant.completed", id: "answer" }), true);
  assert.equal(workspace.ingest({ type: "assistant.delta", id: "answer", text: "stale" }), false);
  assert.equal(workspace.ingest({ type: "tool.started", id: "tool-ok", tool: "tests" }), true);
  assert.equal(workspace.ingest({ type: "tool.completed", id: "tool-ok", content: "passed" }), true);
  assert.equal(workspace.ingest({ type: "tool.started", id: "tool-failed", tool: "lint" }), true);
  assert.equal(workspace.ingest({ type: "tool.failed", id: "tool-failed", error: "failed" }), true);
  for (let index = 0; index < 4; index += 1) {
    assert.equal(
      workspace.ingest({
        type: "assistant.started",
        id: "tail-" + String(index),
      }),
      true,
    );
    assert.equal(
      workspace.ingest({ type: "assistant.completed", id: "tail-" + String(index), content: "tail" }),
      true,
    );
  }
  assert.ok(workspace.stream.snapshot.trimmed > 0);
  await renderer.user.idle();

  assert.equal(renderer.output.frame.columns, 120);
  assert.equal(renderer.output.frame.rows, 96);
  assert.equal(renderer.screen.getByRole("log", { name: "agent output" }).role, "log");
  assert.equal(renderer.screen.getByRole("list", { name: "approvals" }).role, "list");
  assert.match(renderer.screen.captureText(), /tail/u);
  assert.doesNotMatch(renderer.screen.captureText(), /partial/u);

  assert.equal(
    workspace.ingest({
      type: "approval.requested",
      request: { id: "run-tests", title: "Run tests", risk: "medium", tool: "shell" },
    }),
    true,
  );
  await renderer.user.idle();
  const approve = renderer.screen.getByRole("button", { name: "approve" });
  assert.equal((await renderer.user.clickTarget(approve)).ok, true);
  await renderer.user.idle();
  assert.equal(workspace.approvals.snapshot.history.at(-1)?.decision, "approved");
  const approvedToken = workspace.approvals.snapshot.history.at(-1)?.instanceToken;

  assert.equal(
    workspace.ingest({
      type: "approval.requested",
      request: { id: "run-tests", title: "Write file", risk: "high", tool: "filesystem" },
    }),
    true,
  );
  assert.equal(workspace.approvals.approve("run-tests", approvedToken).ok, false);
  await renderer.user.idle();
  const reject = renderer.screen.getByRole("button", { name: "reject" });
  assert.notEqual(reject.nodeId, null);
  const rejectKeyboard = await workspace.actionRegistry.dispatch(
    renderer.output.scene,
    reject.nodeId,
    { kind: "keyboard", key: "r", modifiers: [] },
  );
  if (!rejectKeyboard.ok) throw new Error(JSON.stringify(rejectKeyboard.error));
  assert.equal(rejectKeyboard.ok, true);
  await renderer.user.idle();
  assert.equal(workspace.approvals.snapshot.history.at(-1)?.decision, "rejected");

  const question = {
    id: "plan",
    title: "Choose a plan",
    questions: [{
      question: "Which plan?",
      options: [{ label: "fast" }, { label: "safe", recommended: true }],
    }],
  };
  assert.equal(workspace.ingest({ type: "question.requested", request: question }), true);
  await renderer.user.idle();
  const safe = renderer.screen.getByRole("button", { name: "safe" });
  assert.equal((await renderer.user.clickTarget(safe)).ok, true);
  await renderer.user.idle();
  const reply = renderer.screen.getByRole("button", { name: "reply" });
  assert.notEqual(reply.nodeId, null);
  const replyKeyboard = await workspace.actionRegistry.dispatch(
    renderer.output.scene,
    reply.nodeId,
    { kind: "keyboard", key: "Enter", modifiers: [] },
  );
  assert.equal(replyKeyboard.ok, true);
  await renderer.user.idle();
  assert.equal(workspace.questions.snapshot.history.at(-1)?.resolution, "replied");

  assert.equal(
    workspace.ingest({
      type: "question.requested",
      request: {
        id: "cancel-plan",
        questions: [{ question: "Cancel?", options: [{ label: "yes" }, { label: "no" }] }],
      },
    }),
    true,
  );
  await renderer.user.idle();
  const cancel = renderer.screen.getByRole("button", { name: "cancel" });
  assert.equal((await renderer.user.clickTarget(cancel)).ok, true);
  await renderer.user.idle();
  assert.equal(workspace.questions.snapshot.history.at(-1)?.resolution, "cancelled");

  workspace.composer.setValue("summarize");
  await renderer.user.idle();
  const send = renderer.screen.getByRole("button", { name: "send" });
  assert.notEqual(send.nodeId, null);
  const pendingSubmit = Promise.resolve(
    workspace.actions["agent.submit"]({
      nodeId: send.nodeId,
      actionId: "agent.submit",
      commandId: "agent.submit",
      inputRoute: "programmatic",
    }),
  );
  await Promise.resolve();
  await renderer.user.idle();
  assert.deepEqual(prompts, ["summarize"]);
  assert.notEqual(submittedRunId, undefined);
  assert.notEqual(renderer.screen.queryByRole("button", { name: "stop" }), null);
  assert.equal(
    workspace.ingest({ type: "assistant.started", id: submittedRunId, title: "response" }),
    true,
  );
  assert.equal(workspace.ingest({ type: "tool.started", id: "live-tool", tool: "tests" }), true);
  await renderer.user.idle();
  const stop = renderer.screen.getByRole("button", { name: "stop" });
  assert.equal((await renderer.user.clickTarget(stop)).ok, true);
  await renderer.user.idle();
  assert.deepEqual(cancelledRuns, [submittedRunId]);
  const pointerRunId = submittedRunId;
  assert.equal(workspace.stream.snapshot.entries.find((entry) => entry.id === submittedRunId)?.status, "cancelled");
  assert.equal(workspace.stream.snapshot.entries.find((entry) => entry.id === "live-tool")?.status, "running");
  assert.equal(renderer.screen.queryByRole("button", { name: "stop" }), null);
  resolvePrompt();
  await pendingSubmit;

  workspace.composer.setValue("escape");
  await renderer.user.idle();
  const secondSubmit = Promise.resolve(
    workspace.actions["agent.submit"]({
      nodeId: send.nodeId,
      actionId: "agent.submit",
      commandId: "agent.submit",
      inputRoute: "programmatic",
    }),
  );
  await secondSubmit;
  assert.deepEqual(prompts, ["summarize", "escape"]);
  assert.notEqual(submittedRunId, undefined);
  const escapeRunId = submittedRunId;
  assert.equal(workspace.ingest({ type: "assistant.started", id: escapeRunId, title: "escape" }), true);
  assert.equal(workspace.ingest({ type: "tool.started", id: "escape-tool", tool: "tests" }), true);
  await renderer.user.idle();
  const stopForEscape = renderer.screen.getByRole("button", { name: "stop" });
  assert.notEqual(stopForEscape.nodeId, null);
  const escape = await workspace.actionRegistry.dispatch(
    renderer.output.scene,
    stopForEscape.nodeId,
    { kind: "keyboard", key: "Escape", modifiers: [] },
  );
  assert.equal(escape.ok, true);
  await renderer.user.idle();
  assert.deepEqual(cancelledRuns, [pointerRunId, escapeRunId]);
  assert.equal(workspace.stream.snapshot.entries.find((entry) => entry.id === escapeRunId)?.status, "cancelled");
  assert.equal(workspace.stream.snapshot.entries.find((entry) => entry.id === "escape-tool")?.status, "running");
  assert.equal(renderer.screen.queryByRole("button", { name: "stop" }), null);

  const resized = await renderer.user.resize(20, 96);
  assert.equal(resized.ok, true);
  assert.equal(renderer.output.frame.columns, 20);
  assert.equal(renderer.output.frame.rows, 96);
  assert.equal(renderer.screen.getByRole("log", { name: "agent output" }).role, "log");
  assert.equal(renderer.screen.getByRole("list", { name: "questions" }).role, "list");
  assert.match(renderer.screen.captureText(), /agent/u);
} finally {
  assert.equal(renderer.dispose().ok, true);
  workspace.dispose();
}
`;
  writeFileSync(fixture, `${recipe.source}\n${renderCheck}\n${rejectedPromptCheck()}`, "utf8");
  const result = spawnSync(process.execPath, [TSX_CLI, "--tsconfig", tsconfig, fixture], {
    cwd: REPOSITORY_ROOT,
    encoding: "utf8",
  });
  assert.equal(
    result.status,
    0,
    `agent integration recipe failed:\n${result.stdout}${result.stderr}`,
  );
}

function rejectedPromptCheck() {
  return String.raw`
const rejected = createAgentWorkspace(() => Promise.reject(new Error("transport unavailable")));
const rejectedRenderer = createComponentTestRenderer(rejected.source, {
  actionRegistry: rejected.actionRegistry,
  viewport: { columns: 120, rows: 96 },
});
try {
  rejected.composer.setValue("retry");
  await rejectedRenderer.user.idle();
  const rejectedSend = rejectedRenderer.screen.getByRole("button", { name: "send" });
  assert.equal((await rejectedRenderer.user.clickTarget(rejectedSend)).ok, true);
  await rejectedRenderer.user.idle();
  assert.match(rejectedRenderer.screen.captureText(), /unable to submit prompt/u);
  assert.equal(rejectedRenderer.screen.queryByRole("button", { name: "stop" }), null);
} finally {
  assert.equal(rejectedRenderer.dispose().ok, true);
  rejected.dispose();
}
`;
}

void test("runs the agent integration recipe at 120 and 20 columns", () =>
  withScratchDirectory("sytui-agent-integration-run", executeAgentIntegrationRecipe));

function writeCookbookTsconfig(path) {
  writeFileSync(
    path,
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        jsx: "react-jsx",
        jsxImportSource: "sytui",
      },
    }),
    "utf8",
  );
}

function executeWebCompositionPointerRecipe(scratch) {
  const document = readFileSync(resolve(GUIDE_ROOT, "web-interactive-composition.md"), "utf8");
  const recipe = snippets(document)[3];
  assert.ok(recipe !== undefined, "web-interactive-composition.md has no pointer recipe");
  const fixture = resolve(scratch, "web-composition-pointer-recipe.tsx");
  const tsconfig = resolve(scratch, "tsconfig.json");
  writeCookbookTsconfig(tsconfig);
  writeFileSync(fixture, recipe.source, "utf8");
  const result = spawnSync(process.execPath, [TSX_CLI, "--tsconfig", tsconfig, fixture], {
    cwd: REPOSITORY_ROOT,
    encoding: "utf8",
  });
  assert.equal(
    result.status,
    0,
    `web composition pointer recipe failed:\n${result.stdout}${result.stderr}`,
  );
}

void test("executes the web composition pointer recipe", () =>
  withScratchDirectory("sytui-web-composition-pointer-run", executeWebCompositionPointerRecipe));

function executeResponsiveDrawerRecipe(scratch) {
  const document = readFileSync(resolve(GUIDE_ROOT, "web-interactive-composition.md"), "utf8");
  const recipe = snippets(document)[4];
  assert.ok(recipe !== undefined, "web-interactive-composition.md has no Drawer recipe");
  const fixture = resolve(scratch, "web-composition-drawer-recipe.tsx");
  const tsconfig = resolve(scratch, "tsconfig.json");
  writeCookbookTsconfig(tsconfig);
  const renderCheck = String.raw`
import assert from "node:assert/strict";
import { createComponentTestRenderer } from "@sytui/testing";

for (const columns of [120, 20]) {
  const renderer = createComponentTestRenderer(ResponsiveNavigation({ columns, open: true }), {
    actions: {
      "navigation.toggle": (): void => undefined,
      "navigation.home": (): void => undefined,
      "navigation.settings": (): void => undefined,
    },
    viewport: { columns, rows: 8 },
  });
  try {
    assert.equal(renderer.output.frame.columns, columns);
    const menu = renderer.screen.queryByRole("menu", { name: "navigation" });
    assert.equal(menu !== null, columns === 20);
    if (columns === 20) {
      assert.ok(renderer.output.interaction.focusScopes.length > 0);
      const focus = await renderer.user.keyboard("Tab");
      assert.equal(focus.ok, true);
      assert.notEqual(renderer.screen.queryFocused(), null);
    }
  } finally {
    assert.equal(renderer.dispose().ok, true);
  }
}
`;
  writeFileSync(fixture, `${recipe.source}\n${renderCheck}`, "utf8");
  const result = spawnSync(process.execPath, [TSX_CLI, "--tsconfig", tsconfig, fixture], {
    cwd: REPOSITORY_ROOT,
    encoding: "utf8",
  });
  assert.equal(
    result.status,
    0,
    `web composition Drawer recipe failed:\n${result.stdout}${result.stderr}`,
  );
}

void test("renders web composition Drawer focus at wide and narrow widths", () =>
  withScratchDirectory("sytui-web-composition-drawer-run", executeResponsiveDrawerRecipe));

function executeAnchoredEditorPopoverRecipe(scratch) {
  const document = readFileSync(resolve(GUIDE_ROOT, "navigation-overlays.md"), "utf8");
  const recipe = snippets(document)[2];
  assert.ok(recipe !== undefined, "navigation-overlays.md has no anchored Popover recipe");
  const fixture = resolve(scratch, "navigation-overlays-popover-recipe.tsx");
  const tsconfig = resolve(scratch, "tsconfig.json");
  writeCookbookTsconfig(tsconfig);
  const renderCheck = String.raw`
import assert from "node:assert/strict";
import { DialogController } from "@sytui/controllers";
import { createComponentTestRenderer } from "@sytui/testing";

function visibleUnderlay(layout) {
  return layout.placements
    .filter((placement) => placement.visible && !placement.isOverlay)
    .map((placement) => ({
      id: placement.id,
      rect: placement.rect,
      contentRect: placement.contentRect,
      clippedRect: placement.clippedRect,
    }));
}

function assertOverlayBounds(layout, columns, rows) {
  const overlays = layout.placements.filter((placement) => placement.visible && placement.isOverlay);
  assert.ok(overlays.length > 0, "the open Popover has no visible overlay placement");
  const workspaceStart = columns < 40 ? 4 : 25;
  let contentOverlayCount = 0;
  for (const placement of overlays) {
    const bounds = placement.clippedRect ?? placement.rect;
    assert.ok(bounds.x >= 0 && bounds.y >= 0, "overlay starts inside the viewport");
    assert.ok(bounds.x + bounds.width <= columns, "overlay does not exceed the viewport width");
    assert.ok(bounds.y + bounds.height <= rows, "overlay does not exceed the viewport height");
    if (bounds.x !== 0 || bounds.y !== 0 || bounds.width !== columns || bounds.height !== rows) {
      contentOverlayCount += 1;
      assert.ok(bounds.x >= workspaceStart, "overlay content stays out of the sidebar");
    }
  }
  assert.ok(contentOverlayCount > 0, "the modal Popover has no content overlay placement");
}

for (const columns of [120, 20]) {
  const controller = new DialogController({
    open: false,
    invokerId: "editor-invoker",
    focusableIds: ["editor-input", "editor-cancel"],
    dismissible: true,
    closeOnEscape: true,
    closeOnOutsideClick: true,
  });
  const routes = [];
  const dismissals = [];
  const renderer = createComponentTestRenderer(AnchoredEditorPopover({ columns, controller }), {
    actions: {
      "editor.open": ({ inputRoute }) => {
        routes.push(inputRoute);
        controller.open("editor-invoker");
      },
      "editor.close": ({ inputRoute }) => {
        dismissals.push({ command: "editor.close", inputRoute, reason: "close" });
        controller.dismiss("close");
      },
      "editor.dismiss": ({ inputRoute }) => {
        const reason = inputRoute === "pointer" ? "outside" : "escape";
        dismissals.push({ command: "editor.dismiss", inputRoute, reason });
        controller.dismiss(reason);
      },
    },
    viewport: { columns, rows: 12 },
  });
  try {
    const closedUnderlay = visibleUnderlay(renderer.output.rendered.layout);
    const invoker = renderer.screen.getByRole("button", { name: "Edit details" });
    const pointer = await renderer.user.clickTarget(invoker);
    assert.equal(pointer.ok, true);
    if (!pointer.ok) throw new Error("pointer open route was not accepted");
    assert.equal(pointer.value.command?.inputRoute, "pointer");
    renderer.rerender(AnchoredEditorPopover({ columns, controller }));
    const pointerLayout = renderer.output.rendered.layout;
    assertOverlayBounds(pointerLayout, columns, 12);
    assert.deepEqual(visibleUnderlay(pointerLayout), closedUnderlay);
    assert.equal(controller.snapshot.open, true);
    assert.equal(controller.snapshot.invokerId, "editor-invoker");
    assert.equal(renderer.output.interaction.focusScopes.some((scope) => scope.modal === true), true);
    const editor = renderer.screen.getByRole("textbox", { name: "Details" });
    assert.equal(renderer.screen.queryFocused(), editor.nodeId);

    const closeButton = renderer.screen.getByRole("button", { name: "Cancel" });
    const modalFocus = new Set([editor.nodeId, closeButton.nodeId]);
    const assertModalFocus = () => {
      const focused = renderer.screen.queryFocused();
      assert.ok(focused !== null && modalFocus.has(focused), "focus stayed inside the modal");
    };
    assertModalFocus();
    const tab = await renderer.user.keyboard("Tab");
    assert.equal(tab.ok, true);
    assert.equal(renderer.screen.queryFocused(), closeButton.nodeId);
    const wrappedTab = await renderer.user.keyboard("Tab");
    assert.equal(wrappedTab.ok, true);
    assert.equal(renderer.screen.queryFocused(), editor.nodeId);
    const reverseTab = await renderer.user.keyboard("Shift+Tab");
    assert.equal(reverseTab.ok, true);
    assert.equal(renderer.screen.queryFocused(), closeButton.nodeId);
    const wrappedReverseTab = await renderer.user.keyboard("Shift+Tab");
    assert.equal(wrappedReverseTab.ok, true);
    assert.equal(renderer.screen.queryFocused(), editor.nodeId);
    assertModalFocus();
    const dismissed = await renderer.user.clickTarget(
      renderer.screen.getByRole("region", { name: "dismiss edit details" }),
      { button: "secondary" },
    );
    assert.equal(dismissed.ok, true);
    if (!dismissed.ok) throw new Error("secondary outside route was not accepted");
    assert.equal(dismissed.value.command?.inputRoute, "pointer");
    renderer.rerender(AnchoredEditorPopover({ columns, controller }));
    assert.equal(controller.snapshot.open, false);
    assert.equal(controller.snapshot.invokerId, "editor-invoker");
    assert.equal(renderer.screen.queryFocused(), invoker.nodeId);

    const keyboard = await renderer.user.keyboard("Enter");
    assert.equal(keyboard.ok, true);
    if (!keyboard.ok) throw new Error("keyboard open route was not accepted");
    assert.equal(keyboard.value.command?.inputRoute, "keyboard");
    renderer.rerender(AnchoredEditorPopover({ columns, controller }));
    const keyboardLayout = renderer.output.rendered.layout;
    assertOverlayBounds(keyboardLayout, columns, 12);
    assert.deepEqual(visibleUnderlay(keyboardLayout), closedUnderlay);
    assert.equal(renderer.screen.queryFocused(), editor.nodeId);
    const escape = await renderer.user.keyboard("Escape");
    assert.equal(escape.ok, true);
    if (!escape.ok) throw new Error("keyboard dismiss route was not accepted");
    assert.equal(escape.value.command?.inputRoute, "keyboard");
    renderer.rerender(AnchoredEditorPopover({ columns, controller }));
    assert.equal(controller.snapshot.open, false);
    assert.equal(controller.snapshot.invokerId, "editor-invoker");
    assert.equal(renderer.screen.queryFocused(), invoker.nodeId);
    assert.deepEqual(routes, ["pointer", "keyboard"]);
    assert.deepEqual(dismissals, [
      { command: "editor.dismiss", inputRoute: "pointer", reason: "outside" },
      { command: "editor.dismiss", inputRoute: "keyboard", reason: "escape" },
    ]);
  } finally {
    assert.equal(renderer.dispose().ok, true);
    controller.dispose();
  }
}
`;
  writeFileSync(fixture, `${recipe.source}\n${renderCheck}`, "utf8");
  const result = spawnSync(process.execPath, [TSX_CLI, "--tsconfig", tsconfig, fixture], {
    cwd: REPOSITORY_ROOT,
    encoding: "utf8",
  });
  assert.equal(
    result.status,
    0,
    `anchored editor Popover recipe failed:\n${result.stdout}${result.stderr}`,
  );
}

void test("keeps anchored editor Popover bounds and underlay stable at 120 and 20 columns", () =>
  withScratchDirectory("sytui-anchored-editor-popover-run", executeAnchoredEditorPopoverRecipe));
