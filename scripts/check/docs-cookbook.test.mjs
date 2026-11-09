import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import { dirname, relative, resolve } from "node:path";
import { describe, test } from "node:test";
import { findBrokenLinks } from "./check-docs.mjs";
import { configuredWorkerBudget } from "./vitest-worker-budget.mjs";

const SCRIPT_ROOT = dirname(new URL(import.meta.url).pathname);
const REPOSITORY_ROOT = resolve(SCRIPT_ROOT, "../..");
const SITE_ROOT = resolve(REPOSITORY_ROOT, "docs/site");
const GUIDE_ROOT = resolve(SITE_ROOT, "guides");
const require = createRequire(import.meta.url);
const TYPESCRIPT_CLI = resolve(require.resolve("typescript"), "..", "..", "bin", "tsc");
const TSX_CLI = resolve(dirname(require.resolve("tsx/package.json")), "dist/cli.mjs");
const REACT_RUNTIME = "@sytui/react";

// Every markdown page under docs/site is a compile candidate; pages without TypeScript fences are skipped.
// reference/components holds generated JSX usage fragments (no imports or scope), checked by docs:components:check.
const FRAGMENT_DIRECTORIES = new Set([resolve(SITE_ROOT, "reference/components")]);

function discoverDocuments(directory = SITE_ROOT) {
  return readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const path = resolve(directory, entry.name);
      if (entry.isDirectory()) {
        return entry.name === "assets" || FRAGMENT_DIRECTORIES.has(path)
          ? []
          : discoverDocuments(path);
      }
      return entry.name.endsWith(".md") ? [path] : [];
    })
    .toSorted((left, right) => left.localeCompare(right));
}

const COMPILER_FLAGS = [
  "--ignoreConfig",
  "--noEmit",
  "--strict",
  "--target",
  "ES2022",
  "--module",
  "ESNext",
  "--moduleResolution",
  "Bundler",
  "--moduleDetection",
  "force",
  "--jsx",
  "react-jsx",
  "--types",
  "node",
  "--skipLibCheck",
  "--allowImportingTsExtensions",
  "--exactOptionalPropertyTypes",
  "--noUncheckedIndexedAccess",
  "--verbatimModuleSyntax",
  "--isolatedModules",
];
const EXECUTION_TSCONFIG = JSON.stringify({
  compilerOptions: {
    target: "ES2022",
    module: "NodeNext",
    moduleResolution: "NodeNext",
    jsx: "react-jsx",
    jsxImportSource: "@sytui/react",
  },
});
// Each recipe runs in its own Node process; bound them by the Vitest worker budget and host capacity.
const RECIPE_CONCURRENCY = Math.min(configuredWorkerBudget(), availableParallelism());

function readGuide(file) {
  return readFileSync(resolve(GUIDE_ROOT, file), "utf8");
}

function snippets(document) {
  return [...document.matchAll(/```(tsx|ts)\n([\s\S]*?)\n```/gu)].map(
    ([, language, source], index) => ({ language, source, index }),
  );
}

function declares(name) {
  const declaration = new RegExp(
    `^(?:export\\s+)?(?:async\\s+)?(?:function|const|let|class)\\s+${name}\\b`,
    "mu",
  );
  return (source) => declaration.test(source);
}

function findRecipe(file, description, matches) {
  const recipes = snippets(readGuide(file)).filter(({ source }) => matches(source));
  assert.equal(recipes.length, 1, `${file} must contain exactly one ${description} recipe`);
  return recipes[0];
}

function recipeExtension(language) {
  return language === "tsx" ? "tsx" : "ts";
}

async function withScratchDirectory(prefix, callback) {
  const cacheDirectory = resolve(REPOSITORY_ROOT, ".cache");
  await mkdir(cacheDirectory, { recursive: true });
  const scratch = await mkdtemp(resolve(cacheDirectory, `${prefix}-`));
  try {
    return await callback(scratch);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

function runNode(args) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, args, {
      cwd: REPOSITORY_ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const collect = (chunk) => {
      output += chunk;
    };
    child.stdout.setEncoding("utf8").on("data", collect);
    child.stderr.setEncoding("utf8").on("data", collect);
    child.once("error", rejectRun);
    child.once("close", (status, signal) => resolveRun({ status, signal, output }));
  });
}

function compileCookbookRecipes() {
  return withScratchDirectory("sytui-cookbook", async (scratch) => {
    const fixturesByRuntime = new Map();
    for (const path of discoverDocuments()) {
      const file = relative(SITE_ROOT, path);
      for (const { language, source, index } of snippets(readFileSync(path, "utf8"))) {
        const runtime = REACT_RUNTIME;
        const fixture = resolve(
          scratch,
          `${file.replaceAll("/", "-")}-recipe-${index + 1}.${recipeExtension(language)}`,
        );
        await writeFile(fixture, source, "utf8");
        fixturesByRuntime.set(runtime, [...(fixturesByRuntime.get(runtime) ?? []), fixture]);
      }
    }
    assert.ok(fixturesByRuntime.get(REACT_RUNTIME)?.length > 0, "no React entry recipe found");
    for (const [runtime, fixtures] of fixturesByRuntime) {
      const result = await runNode([
        TYPESCRIPT_CLI,
        ...COMPILER_FLAGS,
        "--jsxImportSource",
        runtime,
        ...fixtures,
      ]);
      assert.equal(
        result.status,
        0,
        `cookbook recipes using the ${runtime} JSX runtime failed to compile:\n${result.output}`,
      );
    }
  });
}

function executeRecipe({ name, recipe, check, label }) {
  return withScratchDirectory(`sytui-cookbook-${name}`, async (scratch) => {
    const fixture = resolve(scratch, `${name}.${recipeExtension(recipe.language)}`);
    const tsconfig = resolve(scratch, "tsconfig.json");
    await writeFile(tsconfig, EXECUTION_TSCONFIG, "utf8");
    await writeFile(
      fixture,
      check === undefined ? recipe.source : `${recipe.source}\n${check}`,
      "utf8",
    );
    const result = await runNode([TSX_CLI, "--tsconfig", tsconfig, fixture]);
    assert.equal(result.status, 0, `${label} failed:\n${result.output}`);
  });
}

const REACT_HELPERS = String.raw`
import { createRoot } from "@sytui/react";
const reactRoots = new WeakMap();
function renderReact(element, options = {}) {
  const { actions, ...rest } = options;
  const root = createRoot(actions === undefined ? {} : { actions });
  root.render(element);
  const renderer = createComponentTestRenderer(root, { actionRegistry: root.actionRegistry, ...rest });
  reactRoots.set(renderer, root);
  return renderer;
}
async function reRender(renderer, element) {
  reactRoots.get(renderer).render(element);
  await renderer.user.idle();
}
`;

const REVIEW_CHECK = String.raw`
import assert from "node:assert/strict";
import { createComponentTestRenderer } from "@sytui/testing";
${REACT_HELPERS}

async function activate(renderer, role, name, commandId) {
  const targets = renderer.output.interaction.commandTargets;
  const result = await renderer.user.clickTarget(renderer.screen.getByRole(role, { name }));
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error("pointer route failed for " + commandId);
  const command = result.value.command;
  assert.ok(command !== null, "pointer route did not produce " + commandId);
  const target = targets.find((candidate) => candidate.commandId === command.commandId);
  assert.equal(target?.semanticCommandId, commandId);
}
const confirmation = (renderer) =>
  renderer.screen.queryByRole("dialog", { name: "post review comment" });
const selected = (renderer, name) =>
  renderer.screen.getByRole("button", { name }).node?.state.selected;

const renderer = renderReact(<Screen />, {
  actions,
  viewport: { columns: 80, rows: 40 },
});
try {
  await activate(renderer, "button", "open review thread", "review.thread.open");
  await activate(renderer, "listitem", "src/parser.ts", "review.file.parser");
  assert.deepEqual(source.getSnapshot(), {
    selectedFile: "src/parser.ts",
    threadOpen: false,
    confirmationOpen: false,
    postedComment: undefined,
  });
  assert.equal(renderer.screen.queryByRole("region", { name: "review thread" }), null);
  assert.notEqual(renderer.screen.queryByRole("list", { name: "src/parser.ts diff" }), null);

  const renderedReview = renderer.screen.captureText();
  assert.match(
    renderedReview,
    /Review note\n[^\S\n]*Keep parsing failures visible before accepting the value\./u,
  );
  assert.doesNotMatch(renderedReview, /Review note\\nKeep parsing failures/u);

  const draftInput = renderer.screen.getByRole("textbox", { name: "Reply draft" });
  assert.equal((await renderer.user.clickTarget(draftInput)).ok, true);
  assert.equal((await renderer.user.fill("  Ship it  ")).ok, true);
  await activate(renderer, "button", "post comment", "review.post.open");
  assert.notEqual(confirmation(renderer), null);
  assert.equal(source.getSnapshot().postedComment, undefined);
  assert.equal(selected(renderer, "Keep editing"), true);
  assert.equal(selected(renderer, "Post"), false);

  await activate(renderer, "button", "Keep editing", "review.post.cancel");
  assert.equal(confirmation(renderer), null);
  assert.equal(source.getSnapshot().postedComment, undefined);
  assert.equal(draft.snapshot.value, "  Ship it  ");

  assert.equal((await renderer.user.resize(20, 40)).ok, true);
  await activate(renderer, "listitem", "src/review.ts", "review.file.review");
  await activate(renderer, "button", "open review thread", "review.thread.open");
  assert.equal(renderer.screen.queryByRole("list", { name: "changed files" }), null);
  assert.notEqual(renderer.screen.queryByRole("region", { name: "review thread" }), null);
  await activate(renderer, "button", "back to review", "review.thread.close");
  assert.notEqual(renderer.screen.queryByRole("list", { name: "changed files" }), null);

  assert.equal((await renderer.user.resize(80, 40)).ok, true);
  await activate(renderer, "listitem", "src/parser.ts", "review.file.parser");

  await activate(renderer, "button", "post comment", "review.post.open");
  await activate(renderer, "button", "Post", "review.post.confirm");
  assert.equal(confirmation(renderer), null);
  assert.equal(source.getSnapshot().postedComment, "Ship it");
  assert.match(renderer.screen.captureText(), /Posted: Ship it/u);
} finally {
  assert.equal(renderer.dispose().ok, true);
  draft.dispose();
}
`;

const MEDIA_HANDOFF_CHECK = String.raw`
import assert from "node:assert/strict";
import { createComponentTestRenderer } from "@sytui/testing";
${REACT_HELPERS}

const pngBase64 = "iVBORw0KGgo=";
const preview = createBuildPreview(pngBase64);
assert.equal(preview.props.source.mimeType, "image/png");
assert.equal(preview.props.source.data, pngBase64);
const renderer = renderReact(preview, { viewport: { columns: 30, rows: 8 } });
try {
  const region = renderer.screen.getByRole("region", { name: "Build preview" });
  assert.equal(region.name, "Build preview");
  assert.equal(renderer.screen.text.includes("No preview"), true);
  assert.deepEqual(
    renderer.output.accessibility.nodes.map((node) => [node.bounds.width, node.bounds.height]),
    [[14, 5]],
  );
} finally {
  renderer.dispose();
}
`;

const KEYBOARD_POINTER_RESPONSIVE_CHECK = String.raw`
import assert from "node:assert/strict";
import { createStyleStateSnapshot } from "@sytui/core";
import { createComponentTestRenderer } from "@sytui/testing";
${REACT_HELPERS}

const routes = [];
for (const columns of [20, 40, 80]) {
  const renderer = renderReact(BuildScreen({ runs: 0 }, { columns, rows: 8 }), {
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

const baselineRenderer = renderReact(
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

const styledRenderer = renderReact(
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

const disabledRenderer = renderReact(BuildScreen({ runs: 3 }, { columns: 40, rows: 8 }), {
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
const guardedRenderer = renderReact(<Screen />, {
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
}
`;

const APPSHELL_DRAWER_CHECK = String.raw`
import assert from "node:assert/strict";
import { createComponentTestRenderer } from "@sytui/testing";
${REACT_HELPERS}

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

const renderer = renderReact(<Navigation />, {
  actions,
  styleEnvironment: { mouse: true, noColor: true },
  viewport: { columns: 20, rows: 24 },
});
try {
  assert.equal(renderer.output.frame.columns, 20);
  assert.equal(store.getSnapshot().drawerOpen, false);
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
  assert.equal(store.getSnapshot().drawerOpen, true);
  const modalScope = renderer.output.interaction.focusScopes.findLast((scope) => scope.modal);
  assert.ok(modalScope !== undefined, "drawer did not create a modal focus scope");
  const focusedNodeId = renderer.screen.queryFocused();
  assert.notEqual(focusedNodeId, null);
  assert.ok(modalScope.nodeIds.includes(BigInt(focusedNodeId)));

  const escapeTargets = renderer.output.interaction.commandTargets;
  const escapeClose = await renderer.user.keyboard("Escape");
  requireCommand(escapeClose, "navigation.drawer.close", "keyboard", escapeTargets);
  assert.equal(store.getSnapshot().drawerOpen, false);

  const pointerToggleTargets = renderer.output.interaction.commandTargets;
  const pointerOpen = await renderer.user.clickTarget(
    renderer.screen.getByRole("button", { name: "open nav" }),
  );
  requireCommand(pointerOpen, "navigation.drawer.toggle", "pointer", pointerToggleTargets);
  assert.equal(store.getSnapshot().drawerOpen, true);
  const cancelTargets = renderer.output.interaction.commandTargets;
  const pointerCancel = await renderer.user.clickTarget(
    renderer.screen.getByRole("button", { name: "close nav" }),
  );
  requireCommand(pointerCancel, "navigation.drawer.close", "pointer", cancelTargets);
  assert.equal(store.getSnapshot().drawerOpen, false);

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
`;

// The recipe's timeline controller is module state that a measured commit
// reconciles, so each width runs in its own process from a clean controller.
const websiteChatCheck = (width) => String.raw`
import assert from "node:assert/strict";
import { createComponentTestRenderer } from "@sytui/testing";
${REACT_HELPERS}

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

for (const columns of [${width}]) {
  history.product = makeHistory("product");
  history.support = makeHistory("support");
  CHAT_ACTIONS["chat.thread.product"]();
  const renderContext = { viewport: { columns, rows: 24 } };
  const view = () => <ChatSourceView />;
  const renderer = renderReact(view(), {
    actions: CHAT_ACTIONS,
    viewport: renderContext.viewport,
  });
  try {
    assert.deepEqual([renderer.output.frame.columns, renderer.output.frame.rows], [columns, 24]);
    assert.ok(renderer.output.accessibility.nodes.some((node) => node.name === "messages"));
    assert.ok(renderer.output.accessibility.nodes.some((node) => node.name === "message composer"));

    await activate(renderer, "Support thread", "chat.thread.support");
    await reRender(renderer, view());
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
    await reRender(renderer, view());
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
    await reRender(renderer, view());
    await activate(renderer, "new messages 1", "chat.timeline.latest");
    assert.equal(chatSource.getSnapshot().messages.at(-1)?.id, pendingId);
    assert.equal(chatSource.getSnapshot().pending, 0);
  } finally {
    const disposed = renderer.dispose();
    assert.equal(disposed.ok, true);
  }
}
`;

const COMPOSER_LIFECYCLE_CHECK = String.raw`
import assert from "node:assert/strict";
import { createComponentTestRenderer } from "@sytui/testing";
${REACT_HELPERS}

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
const renderer = renderReact(example.view(), {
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
const pendingRenderer = renderReact(pending.view(), {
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

const AGENT_INTEGRATION_CHECK = String.raw`
import assert from "node:assert/strict";
import { createComponentTestRenderer } from "@sytui/testing";
${REACT_HELPERS}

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
const renderer = renderReact(workspace.element, {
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
const rejected = createAgentWorkspace(() => Promise.reject(new Error("transport unavailable")));
const rejectedRenderer = renderReact(rejected.element, {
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

const WEB_COMPOSITION_DRAWER_CHECK = String.raw`
import assert from "node:assert/strict";
import { createComponentTestRenderer } from "@sytui/testing";
${REACT_HELPERS}

for (const columns of [120, 20]) {
  const renderer = renderReact(ResponsiveNavigation({ columns, open: true }), {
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

const ANCHORED_EDITOR_POPOVER_CHECK = String.raw`
import assert from "node:assert/strict";
import { DialogController } from "@sytui/controllers";
import { createComponentTestRenderer } from "@sytui/testing";
${REACT_HELPERS}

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
  const renderer = renderReact(AnchoredEditorPopover({ columns, controller }), {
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
    await reRender(renderer, AnchoredEditorPopover({ columns, controller }));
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
    await reRender(renderer, AnchoredEditorPopover({ columns, controller }));
    assert.equal(controller.snapshot.open, false);
    assert.equal(controller.snapshot.invokerId, "editor-invoker");
    assert.equal(renderer.screen.queryFocused(), invoker.nodeId);

    const keyboard = await renderer.user.keyboard("Enter");
    assert.equal(keyboard.ok, true);
    if (!keyboard.ok) throw new Error("keyboard open route was not accepted");
    assert.equal(keyboard.value.command?.inputRoute, "keyboard");
    await reRender(renderer, AnchoredEditorPopover({ columns, controller }));
    const keyboardLayout = renderer.output.rendered.layout;
    assertOverlayBounds(keyboardLayout, columns, 12);
    assert.deepEqual(visibleUnderlay(keyboardLayout), closedUnderlay);
    assert.equal(renderer.screen.queryFocused(), editor.nodeId);
    const escape = await renderer.user.keyboard("Escape");
    assert.equal(escape.ok, true);
    if (!escape.ok) throw new Error("keyboard dismiss route was not accepted");
    assert.equal(escape.value.command?.inputRoute, "keyboard");
    await reRender(renderer, AnchoredEditorPopover({ columns, controller }));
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

void describe("hygiene: cookbook documentation", () => {
  void test("hygiene: local markdown links resolve inside docs/site", () => {
    assert.deepEqual(findBrokenLinks({ root: REPOSITORY_ROOT, docsDir: SITE_ROOT }), []);
  });

  void test("hygiene: the animation guide imports only public application roots", () => {
    assert.doesNotMatch(
      readGuide("animation-and-motion.md"),
      /from\s+["']@sytui\/(?:host-node|jsx|ui)["']/u,
    );
  });
});

void describe("cookbook recipes", { concurrency: RECIPE_CONCURRENCY }, () => {
  void test(
    "compiles every cookbook TypeScript recipe against public packages",
    compileCookbookRecipes,
  );

  const testingRecipes = snippets(readGuide("testing.md"));
  assert.ok(testingRecipes.length > 0, "testing.md has no executable recipe");
  for (const recipe of testingRecipes) {
    const number = recipe.index + 1;
    void test(`executes testing guide recipe ${number}`, () =>
      executeRecipe({
        name: `testing-recipe-${number}`,
        recipe,
        label: `testing.md recipe ${number}`,
      }));
  }

  void test("executes the pull request review recipe with safe cancel and trimmed posting", () =>
    executeRecipe({
      name: "pull-request-review",
      recipe: findRecipe("common-workflows.md", "pull request review", declares("ReviewScreen")),
      check: REVIEW_CHECK,
      label: "pull request review recipe",
    }));

  void test("executes the retained image routing recipe with bytes and cell fallback", () =>
    executeRecipe({
      name: "media-handoff",
      recipe: findRecipe(
        "opentui-migration.md",
        "retained image routing",
        declares("createBuildPreview"),
      ),
      check: MEDIA_HANDOFF_CHECK,
      label: "retained image routing consumer contract",
    }));

  void test("renders keyboard-pointer responsive recipe at 20 columns", () =>
    executeRecipe({
      name: "keyboard-pointer-responsive",
      recipe: findRecipe("keyboard-pointer-responsive.md", "layout", declares("BuildScreen")),
      check: KEYBOARD_POINTER_RESPONSIVE_CHECK,
      label: "keyboard-pointer responsive recipe",
    }));

  void test("executes the controlled AppShell drawer recipe at 20, 80, and 120 columns", () =>
    executeRecipe({
      name: "responsive-appshell",
      recipe: findRecipe("responsive-layout.md", "AppShell drawer", declares("Navigation")),
      check: APPSHELL_DRAWER_CHECK,
      label: "AppShell drawer recipe",
    }));

  for (const width of [120, 80, 40, 20]) {
    void test(`renders the website chat recipe at ${width} columns`, () =>
      executeRecipe({
        name: `website-chat-${width}`,
        recipe: findRecipe("website-chat.md", "chat layout", declares("chatSource")),
        check: websiteChatCheck(width),
        label: `website chat render recipe at ${width} columns`,
      }));
  }

  void test("executes the Composer lifecycle recipe with keyboard and pointer routes", () =>
    executeRecipe({
      name: "composer-lifecycle",
      recipe: findRecipe(
        "website-chat.md",
        "Composer lifecycle",
        declares("createComposerExample"),
      ),
      check: COMPOSER_LIFECYCLE_CHECK,
      label: "Composer lifecycle recipe",
    }));

  void test("runs the agent integration recipe at 120 and 20 columns", () =>
    executeRecipe({
      name: "agent-integration",
      recipe: findRecipe("agent-integration.md", "integration", declares("createAgentWorkspace")),
      check: AGENT_INTEGRATION_CHECK,
      label: "agent integration recipe",
    }));

  void test("executes the web composition pointer recipe", () =>
    executeRecipe({
      name: "web-composition-pointer",
      recipe: findRecipe("web-interactive-composition.md", "pointer", declares("routes")),
      label: "web composition pointer recipe",
    }));

  void test("renders web composition Drawer focus at wide and narrow widths", () =>
    executeRecipe({
      name: "web-composition-drawer",
      recipe: findRecipe(
        "web-interactive-composition.md",
        "Drawer",
        declares("ResponsiveNavigation"),
      ),
      check: WEB_COMPOSITION_DRAWER_CHECK,
      label: "web composition Drawer recipe",
    }));

  void test("keeps anchored editor Popover bounds and underlay stable at 120 and 20 columns", () =>
    executeRecipe({
      name: "anchored-editor-popover",
      recipe: findRecipe(
        "navigation-overlays.md",
        "anchored Popover",
        declares("AnchoredEditorPopover"),
      ),
      check: ANCHORED_EDITOR_POPOVER_CHECK,
      label: "anchored editor Popover recipe",
    }));
});
