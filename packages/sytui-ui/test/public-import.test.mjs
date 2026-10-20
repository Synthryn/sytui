import assert from "node:assert/strict";
import test from "node:test";
import { createComponentTestRenderer } from "@sytui/testing";

const ui = await import("@sytui/ui");
const jsx = await import("@sytui/jsx");

test("public Button width utility controls its layout and semantic hit region", () => {
  const renderer = createComponentTestRenderer(
    ui.Row({
      id: "button-row",
      style: {
        layout: { width: { kind: "cells", value: 40 }, height: { kind: "cells", value: 1 } },
      },
      children: [
        ui.Text({ text: "x" }),
        ui.Button({ id: "save", className: "w-8", label: "Save", commandId: "button.save" }),
      ],
    }),
    { actionPolicy: "allow-unmanaged", viewport: { columns: 40, rows: 2 } },
  );

  try {
    const node = renderer.scene.nodes.find((candidate) =>
      candidate.bindings.some((binding) => binding.commandId === "button.save"),
    );
    assert.ok(node);
    assert.deepEqual(node.style.layout.width, { kind: "cells", value: 8 });
    assert.equal(
      renderer.output.rendered.layout.placements.find((placement) => placement.id === node.id)?.rect
        .width,
      8,
    );
    assert.equal(
      renderer.output.interaction.hitRegions.find((region) => region.targetId === BigInt(node.id))
        ?.rect.width,
      8,
    );
  } finally {
    assert.equal(renderer.dispose().ok, true);
  }
});

const WIDGET_EXPORTS = Object.freeze([
  "AgentStream",
  "StructuredToolParts",
  "ApprovalQueue",
  "AsciiHeading",
  "Avatar",
  "Box",
  "Breadcrumb",
  "Button",
  "CenteredStage",
  "CodeBlock",
  "Combobox",
  "CompactActions",
  "ContextMenu",
  "Column",
  "DataGrid",
  "DataGridColumnHeader",
  "Dialog",
  "Diff",
  "DocumentEditor",
  "DocumentEditorView",
  "Drawer",
  "Editor",
  "EmptyState",
  "FailureState",
  "Focusable",
  "Form",
  "FormField",
  "Grid",
  "GridCell",
  "GridItem",
  "Image",
  "Inspector",
  "Input",
  "KeyboardLegend",
  "List",
  "LogView",
  "LogViewer",
  "LoadingState",
  "Markdown",
  "Media",
  "Menu",
  "Navbar",
  "Overlay",
  "Panel",
  "Popover",
  "Progress",
  "ProcessView",
  "QRCode",
  "Radio",
  "RadioGroup",
  "RichText",
  "ResponsiveShell",
  "Row",
  "ResizableRegion",
  "ScrollArea",
  "ScrollBarCorner",
  "SegmentedControl",
  "Select",
  "SecretInput",
  "Sheet",
  "Sidebar",
  "SplitPane",
  "Spacer",
  "Stack",
  "StatusState",
  "Switch",
  "Slider",
  "Table",
  "Tabs",
  "TerminalSurface",
  "TerminalSurfaceController",
  "ThemePicker",
  "Text",
  "Tooltip",
  "Transcript",
  "Tree",
  "VirtualizedList",
]);

const CONTROLLER_EXPORTS = Object.freeze([
  "ClipboardCapability",
  "AgentStreamController",
  "StructuredToolPartController",
  "ApprovalQueueController",
  "ComboboxController",
  "ContextMenuController",
  "DialogController",
  "DocumentEditorController",
  "DocumentEditorInputController",
  "ListController",
  "MarkdownController",
  "MenuController",
  "SelectionController",
  "TableController",
  "TabsController",
  "TextInputController",
  "TranscriptController",
  "TranscriptSearchController",
  "TooltipTimingController",
  "TreeController",
  "VirtualizationController",
  "copyDocumentInputToClipboard",
  "copyTextInputToClipboard",
  "createClipboardCapability",
  "createSynchronousClipboardAdapter",
  "cutDocumentInputToClipboard",
  "cutTextInputToClipboard",
  "pasteDocumentInputFromClipboard",
  "pasteTextInputFromClipboard",
]);

const DATA_GRID_COLUMN_EXPORTS = Object.freeze([
  "createDataGridColumnModel",
  "createDataGridColumnState",
  "dataGridColumnIdForAction",
  "dataGridColumnRegions",
  "dataGridColumnStyle",
  "normalizeDataGridColumnState",
  "reconcileDataGridColumnState",
  "resolveDataGridColumns",
  "resizeDataGridColumn",
]);

const CHART_INTERACTION_EXPORTS = Object.freeze([
  "ChartInteractionController",
  "createChartInteractionController",
  "createChartInteractionModel",
  "createChartHitTargets",
  "resolveChartPointer",
  "nearestChartDatum",
  "moveChartFocus",
  "createChartTooltipState",
]);

test("compiled ui entrypoint exposes operational widgets and controllers", () => {
  for (const name of [...WIDGET_EXPORTS, ...CONTROLLER_EXPORTS]) {
    assert.equal(typeof ui[name], "function", `missing compiled @sytui/ui export: ${name}`);
  }
  for (const name of CHART_INTERACTION_EXPORTS) {
    assert.equal(typeof ui[name], "function", `missing compiled @sytui/ui export: ${name}`);
  }
  assert.equal(ui.LogView, ui.LogViewer);
  assert.equal(typeof ui.createActionBinding, "function");
  assert.equal(typeof ui.createViewportElement, "function");
  assert.equal(typeof ui.createActionRegistry, "function");
  assert.equal(typeof ui.createVirtualizedList, "function");
  assert.equal(typeof ui.responsiveMode, "function");
  assert.equal(typeof ui.cx, "function");
  assert.equal(ui.QRCode({ content: "sytui", columns: 80 }).kind, "view");
  assert.equal(ui.MAX_CLASS_NAME_TOKENS, 256);
  assert.equal(ui.MAX_TREE_DEPTH, 64);
  assert.equal(ui.DEFAULT_CLIPBOARD_MAX_BYTES, 1_048_576);
  assert.equal(ui.MAX_CLIPBOARD_BYTES, 4_194_304);
  assert.equal(ui.DEFAULT_CLIPBOARD_TIMEOUT_MS, 5_000);
  assert.equal(ui.MAX_CLIPBOARD_TIMEOUT_MS, 30_000);
  assert.equal(ui.MAX_PROCESS_VIEW_OUTPUT_BYTES, 4 * 1024 * 1024);
  assert.equal(ui.PROCESS_VIEW_OUTPUT_TRUNCATION_MARKER, "process: older output omitted");
  assert.equal(ui.TERMINAL_SURFACE_DISCLOSURE.startsWith("embedded child terminal;"), true);
  assert.equal(ui.TERMINAL_SURFACE_PROTOCOL, "sytui.child-vt/0.1");
  assert.deepEqual(ui.UI_THEME_PRESET_NAMES, ["dark", "light", "high-contrast", "distinctive"]);
  for (const name of ui.UI_THEME_PRESET_NAMES) {
    assert.equal(ui.UI_THEME_PRESETS[name].id, `sytui-${name}`);
  }
});

test("compiled ui entrypoint exposes DataGrid column state APIs", () => {
  for (const name of DATA_GRID_COLUMN_EXPORTS) {
    assert.equal(typeof ui[name], "function", `missing compiled @sytui/ui export: ${name}`);
  }
});

test("compiled ui entrypoint exposes a complete executable component catalogue", () => {
  assert.equal(typeof ui.CATALOGUE_REVISION, "string");
  assert.equal(typeof ui.CATALOGUE_HASH, "string");
  assert.equal(typeof ui.getCatalogueContract, "function");
  assert.equal(ui.CATALOGUE_TRUSTED_HASHES[ui.CATALOGUE_REVISION], ui.CATALOGUE_HASH);
  assert.equal(ui.verifyCatalogueHash(), true);
  assert.ok(ui.CATALOGUE.length >= 79);
  for (const entry of ui.CATALOGUE) {
    assert.equal(typeof entry.component, "function", `missing component: ${entry.name}`);
    assert.ok(entry.props.length > 0, `missing props: ${entry.name}`);
    assert.ok(entry.states.length > 0, `missing states: ${entry.name}`);
    assert.ok(entry.contract.parts.includes("root"), `missing root part: ${entry.name}`);
    assert.ok(
      entry.contract.dataAttributes.includes("data-state"),
      `missing state attribute: ${entry.name}`,
    );
    assert.ok(entry.examples.length > 0, `missing examples: ${entry.name}`);
    for (const example of entry.examples) {
      assert.equal(typeof example.render().kind, "string", `example did not render: ${entry.name}`);
    }
  }
});

test("compiled ui entrypoint does not expose implementation helpers", () => {
  for (const name of ["NativeOverlay", "NativeView", "cleanProps", "drawerCells"]) {
    assert.equal(name in ui, false, `private implementation leaked from @sytui/ui: ${name}`);
  }
});

test("compiled ThemePicker renders duplicate options with paired activation routes", () => {
  const picker = ui.ThemePicker({
    id: "themes",
    columns: 80,
    showPreview: false,
    themes: [
      { id: "same", label: "dark", theme: theme("dark") },
      { id: "same", label: "light", theme: theme("light") },
    ],
  });
  const rendered = jsx.lowerSemanticTree(picker, {
    baseRevision: null,
    revision: 1n,
    sessionGeneration: 1n,
    viewport: { columns: 80, rows: 8 },
  });
  assert.ok(rendered.ok, "ThemePicker duplicate options must render");
  const options = rendered.value.nodes.filter((node) => node.semantics?.role === "option");
  assert.equal(options.length, 2);
  assert.equal(new Set(options.map((node) => node.id)).size, 2);
  const actions = options.map((node) =>
    node.bindings.find((binding) => binding.commandId === "theme.select"),
  );
  assert.equal(new Set(actions.map((action) => action?.actionId)).size, 2);
  for (const action of actions) {
    assert.deepEqual(action?.keyboardRoutes, [{ keys: ["Enter"] }, { keys: [" "] }]);
    assert.deepEqual(action?.pointerRoutes, [{ gesture: "activate", button: "primary" }]);
  }
});

test("compiled Tree preserves range navigation and pointer parity at narrow widths", async () => {
  const items = Object.freeze([
    Object.freeze({ id: "root", label: "Root" }),
    Object.freeze({ id: "child", label: "Child" }),
    Object.freeze({ id: "leaf", label: "Leaf" }),
  ]);
  const controller = new ui.TreeController({ items, selectionMode: "multiple" });
  const contexts = [];
  const registry = ui.createActionRegistry();
  for (const commandId of ["tree.select", "tree.next", "tree.previous"]) {
    assert.equal(
      registry.register(commandId, (context) => {
        contexts.push(context);
        dispatchTreeOrThrow(ui, controller, context);
      }).ok,
      true,
    );
  }

  let scene = lowerTree(ui, jsx, controller, items, 80);
  const root = treeNode(scene, "Root");
  const next = root.bindings.find((binding) => binding.commandId === "tree.next");
  assert.deepEqual(next?.keyboardRoutes, [
    { keys: ["ArrowDown"] },
    { keys: ["j"] },
    { keys: ["Shift+ArrowDown"] },
  ]);
  assert.equal(
    scene.nodes
      .flatMap((candidate) => candidate.bindings)
      .filter((binding) =>
        binding.keyboardRoutes.some((route) => route.keys[0] === "Shift+ArrowDown"),
      ).length,
    1,
  );

  await registry.dispatch(scene, root.id, {
    kind: "pointer",
    gesture: "activate",
    button: "primary",
  });
  assert.deepEqual(controller.snapshot.selectedIds, ["root"]);

  scene = lowerTree(ui, jsx, controller, items, 20);
  const activeRoot = scene.nodes.find((candidate) => candidate.style.interaction.focusable);
  assert.ok(activeRoot);
  const down = await registry.dispatch(scene, activeRoot.id, {
    kind: "keyboard",
    key: "ArrowDown",
  });
  assert.deepEqual(down, {
    ok: true,
    value: {
      nodeId: activeRoot.id,
      actionId: expectActionId(activeRoot, "tree.next"),
      commandId: "tree.next",
      inputRoute: "keyboard",
    },
  });
  assert.deepEqual(controller.snapshot.selectedIds, ["root"]);

  scene = lowerTree(ui, jsx, controller, items, 20);
  const activeChild = scene.nodes.find((candidate) => candidate.style.interaction.focusable);
  assert.ok(activeChild);
  const shiftDown = await registry.dispatch(scene, activeChild.id, {
    kind: "keyboard",
    key: "ArrowDown",
    modifiers: ["shift"],
  });
  assert.equal(shiftDown.ok, true);
  assert.deepEqual(controller.snapshot.selectedIds, ["root", "child", "leaf"]);
  assert.deepEqual(contexts.at(-1), {
    nodeId: activeChild.id,
    actionId: expectActionId(activeChild, "tree.next"),
    commandId: "tree.next",
    inputRoute: "keyboard",
    key: "ArrowDown",
    modifiers: ["shift"],
    sequence: [{ key: "down", modifiers: ["shift"] }],
  });

  scene = lowerTree(ui, jsx, controller, items, 20);
  const activeLeaf = scene.nodes.find((candidate) => candidate.style.interaction.focusable);
  assert.ok(activeLeaf);
  const shiftUp = await registry.dispatch(scene, activeLeaf.id, {
    kind: "keyboard",
    key: "ArrowUp",
    modifiers: ["shift"],
  });
  assert.equal(shiftUp.ok, true);
  assert.deepEqual(controller.snapshot.selectedIds, ["root", "child"]);
  assert.equal(controller.snapshot.activeId, "child");
  assert.equal(contexts.at(-1)?.commandId, "tree.previous");
  assert.deepEqual(contexts.at(-1)?.modifiers, ["shift"]);

  const wide = lowerTree(ui, jsx, controller, items, 80);
  const narrow = lowerTree(ui, jsx, controller, items, 20);
  assert.equal(treeNode(wide, "Leaf").id, treeNode(narrow, "Leaf").id);
  const wideLeaf = treeNode(wide, "Leaf");
  const pointer = await registry.dispatch(wide, wideLeaf.id, {
    kind: "pointer",
    gesture: "activate",
    button: "primary",
  });
  assert.deepEqual(pointer, {
    ok: true,
    value: {
      nodeId: wideLeaf.id,
      actionId: expectActionId(wideLeaf, "tree.select"),
      commandId: "tree.select",
      inputRoute: "pointer",
    },
  });
  assert.deepEqual(controller.snapshot.selectedIds, ["leaf"]);

  const narrowLeaf = treeNode(narrow, "Leaf");
  const narrowPointer = await registry.dispatch(narrow, narrowLeaf.id, {
    kind: "pointer",
    gesture: "activate",
    button: "primary",
  });
  assert.deepEqual(narrowPointer, {
    ok: true,
    value: {
      nodeId: narrowLeaf.id,
      actionId: expectActionId(narrowLeaf, "tree.select"),
      commandId: "tree.select",
      inputRoute: "pointer",
    },
  });
  assert.deepEqual(controller.snapshot.selectedIds, ["leaf"]);
  controller.dispose();
});

function dispatchTreeOrThrow(uiModule, controller, context) {
  const dispatched = uiModule.dispatchControllerAction(controller, context);
  if (!dispatched.ok) throw new Error(dispatched.error.code);
}

function lowerTree(uiModule, jsxModule, controller, items, columns) {
  const result = jsxModule.lowerSemanticTree(
    uiModule.Tree({ id: "public-tree", controller, items }),
    {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns, rows: 8 },
    },
  );
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function treeNode(scene, name) {
  const result = scene.nodes.find((candidate) => candidate.semantics?.name === name);
  if (result === undefined) throw new Error(`missing tree item ${name}`);
  return result;
}

function expectActionId(node, commandId) {
  const binding = node.bindings.find((candidate) => candidate.commandId === commandId);
  if (binding?.actionId === undefined) throw new Error(`missing ${commandId} action`);
  return binding.actionId;
}

function theme(id) {
  return {
    id,
    mode: "dark",
    colorDepth: "ansi16",
    tokens: {},
    glyphs: {},
  };
}
