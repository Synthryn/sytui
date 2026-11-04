import { describe, expect, it } from "vitest";

import {
  createComponentTestRenderer,
  type ComponentTestRenderer,
  type ComponentTestSource,
} from "@sytui/testing";
import { View, type UIActionContext, type UIElement } from "@sytui/jsx";
import {
  Button,
  Dialog,
  Input,
  List,
  ListController,
  Table,
  TableController,
  Text,
  TextInputController,
  dispatchControllerAction,
} from "../src/index.ts";

const VIEWPORT = { columns: 20, rows: 24 } as const;

const LIST_ITEMS = [
  { id: "reports", label: "Reports" },
  { id: "deploy", label: "Deploy" },
  { id: "settings", label: "Settings" },
] as const;

const TABLE_ROWS = [
  { id: "queued", cells: ["queued"] },
  { id: "running", cells: ["running"] },
  { id: "done", cells: ["done"] },
] as const;

interface JourneyState {
  readonly dialogOpen: boolean;
  readonly activations: readonly string[];
}

interface JourneyHarness {
  readonly source: ComponentTestSource<JourneyState>;
  readonly input: TextInputController;
  readonly list: ListController;
  readonly table: TableController;
  openDialog(): void;
  closeDialog(): void;
  recordActivation(name: string): void;
}

function createJourneyHarness(): JourneyHarness {
  let state: JourneyState = { activations: [], dialogOpen: false };
  const listeners = new Set<() => void>();
  const input = new TextInputController({ value: "query" });
  const list = new ListController({ items: LIST_ITEMS, activeId: "reports", loop: true });
  const table = new TableController({
    items: TABLE_ROWS.map(({ id, cells }) => ({ id, label: cells[0] ?? id })),
    activeId: "queued",
    loop: true,
  });

  const notify = (): void => {
    for (const listener of listeners) listener();
  };

  const source: ComponentTestSource<JourneyState> = {
    dispose: () => {
      input.dispose();
      list.dispose();
      table.dispose();
    },
    getSnapshot: () => state,
    render: (snapshot) => journeySurface(snapshot, input, list, table),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  return {
    closeDialog: () => {
      state = { ...state, dialogOpen: false };
      notify();
    },
    input,
    list,
    openDialog: () => {
      state = { ...state, dialogOpen: true };
      notify();
    },
    recordActivation: (name) => {
      state = { ...state, activations: [...state.activations, name] };
      notify();
    },
    source,
    table,
  };
}

function journeySurface(
  state: JourneyState,
  input: TextInputController,
  list: ListController,
  table: TableController,
): UIElement {
  return View({
    children: [
      Button({
        id: "open-dialog",
        label: "Open help",
        commandId: "dialog.open",
        children: Text({ text: "Open help" }),
        style: { layout: { height: { kind: "cells", value: 1 } } },
      }),
      List({
        id: "files",
        label: "Files",
        controller: list,
        items: LIST_ITEMS,
        style: { layout: { height: { kind: "cells", value: 3 } } },
      }),
      Table({
        id: "jobs",
        label: "Jobs",
        controller: table,
        columns: [{ id: "state", label: "state" }],
        rows: TABLE_ROWS,
        viewportRows: 4,
        style: { layout: { height: { kind: "cells", value: 4 } } },
      }),
      Input({
        id: 100n,
        label: "Search",
        controller: input,
        style: { layout: { height: { kind: "cells", value: 1 } } },
      }),
      Button({
        id: "finish",
        label: "Finish",
        commandId: "journey.finish",
        children: Text({ text: "Finish" }),
        style: { layout: { height: { kind: "cells", value: 1 } } },
      }),
      Dialog({
        id: "help-dialog",
        columns: VIEWPORT.columns,
        label: "Help",
        open: state.dialogOpen,
        dismissible: true,
        invokerId: "open-dialog",
        closeLabel: "Close",
        children: Button({
          id: "confirm-help",
          label: "Confirm",
          commandId: "dialog.confirm",
          children: Text({ text: "Confirm" }),
        }),
      }),
    ],
    id: "keyboard-journey",
    style: {
      layout: {
        direction: "column",
        height: { kind: "cells", value: VIEWPORT.rows },
        overflow: "clip",
        width: { kind: "cells", value: VIEWPORT.columns },
      },
    },
  });
}

function selectionAction(
  renderer: ComponentTestRenderer<JourneyState> | undefined,
  harness: JourneyHarness,
  context: UIActionContext,
): void {
  const node = renderer?.scene.nodes.find((candidate) => candidate.id === context.nodeId);
  const controller =
    node?.semantics?.role === "listitem"
      ? harness.list
      : node?.semantics?.role === "row"
        ? harness.table
        : undefined;
  if (controller === undefined)
    throw new Error(`selection target missing for ${context.commandId}`);
  const dispatched = dispatchControllerAction(controller, context);
  if (!dispatched.ok) throw new Error(dispatched.error.code);
  if (context.commandId === "list.select" || context.commandId === "table.select") {
    harness.recordActivation(context.commandId);
  }
}

function requiredNode(
  renderer: ComponentTestRenderer<JourneyState>,
  role: Parameters<ComponentTestRenderer<JourneyState>["screen"]["getByRole"]>[0],
  name: string,
): NonNullable<ReturnType<ComponentTestRenderer<JourneyState>["screen"]["getByRole"]>["node"]> {
  const node = renderer.screen.getByRole(role, { name }).node;
  if (node === null) throw new Error(`missing ${role} ${name} accessibility node`);
  return node;
}

function expectSemanticControl(
  renderer: ComponentTestRenderer<JourneyState>,
  role: Parameters<ComponentTestRenderer<JourneyState>["screen"]["getByRole"]>[0],
  name: string,
  actions: readonly ("activate" | "decrement" | "focus" | "increment" | "set-value")[],
  selected = false,
): string {
  const node = requiredNode(renderer, role, name);
  expect(node).toMatchObject({
    actions,
    name,
    role,
    state: { checked: null, disabled: false, expanded: null, selected },
  });
  expect(node.bounds).not.toBeNull();
  return node.id;
}

function expectBounded(renderer: ComponentTestRenderer<JourneyState>): void {
  expect(renderer.frame.columns).toBe(VIEWPORT.columns);
  expect(renderer.frame.rows).toBe(VIEWPORT.rows);
  expect(renderer.frame.cells).toHaveLength(VIEWPORT.columns * VIEWPORT.rows);
  for (const placement of renderer.output.rendered.layout.placements) {
    expect(placement.clippedRect === null).toBe(!placement.visible);
    if (placement.clippedRect === null) continue;
    expect(placement.clippedRect.x).toBeGreaterThanOrEqual(0);
    expect(placement.clippedRect.y).toBeGreaterThanOrEqual(0);
    expect(placement.clippedRect.x + placement.clippedRect.width).toBeLessThanOrEqual(
      VIEWPORT.columns,
    );
    expect(placement.clippedRect.y + placement.clippedRect.height).toBeLessThanOrEqual(
      VIEWPORT.rows,
    );
  }
}

function expectFocus(renderer: ComponentTestRenderer<JourneyState>, nodeId: string): void {
  expect(renderer.screen.queryFocused()).toBe(nodeId);
  expect(renderer.accessibility.focusedNodeId).toBe(nodeId);
  expect(renderer.output.interaction.focusOrder).toContain(BigInt(nodeId));
}

describe("@sytui/ui keyboard-only accessibility journeys", () => {
  it("keeps a 20-column journey semantic, bounded, and keyboard-operable", async () => {
    const harness = createJourneyHarness();
    let renderer: ComponentTestRenderer<JourneyState> | undefined;
    renderer = createComponentTestRenderer(harness.source, {
      actions: {
        "dialog.close": () => harness.closeDialog(),
        "dialog.confirm": () => harness.recordActivation("dialog.confirm"),
        "dialog.open": () => {
          harness.recordActivation("dialog.open");
          harness.openDialog();
        },
        "journey.finish": () => harness.recordActivation("journey.finish"),
        "list.select": (context) => selectionAction(renderer, harness, context),
        "selection.first": (context) => selectionAction(renderer, harness, context),
        "selection.last": (context) => selectionAction(renderer, harness, context),
        "selection.next": (context) => selectionAction(renderer, harness, context),
        "selection.previous": (context) => selectionAction(renderer, harness, context),
        "table.select": (context) => selectionAction(renderer, harness, context),
      },
      inputBindings: [{ nodeId: 100n, controller: harness.input }],
      viewport: VIEWPORT,
    });

    try {
      const opener = expectSemanticControl(renderer, "button", "Open help", ["activate", "focus"]);
      expectSemanticControl(renderer, "listitem", "Reports", ["activate", "focus"], true);
      expectSemanticControl(renderer, "row", "row queued", ["activate", "focus"], true);
      expectSemanticControl(renderer, "textbox", "Search", ["activate", "focus", "set-value"]);
      expectSemanticControl(renderer, "button", "Finish", ["activate", "focus"]);
      expectFocus(renderer, opener);
      expectBounded(renderer);

      const tabStops = [
        ["listitem", "Reports"],
        ["row", "row queued"],
        ["textbox", "Search"],
        ["button", "Finish"],
      ] as const;
      for (const [role, name] of tabStops) {
        await expect(renderer.user.keyboard("Tab")).resolves.toMatchObject({ ok: true });
        expectFocus(renderer, requiredNode(renderer, role, name).id);
        expectBounded(renderer);
      }
      await expect(renderer.user.keyboard("Tab")).resolves.toMatchObject({ ok: true });
      expectFocus(renderer, opener);
      const reverseStops = [
        ["button", "Finish"],
        ["textbox", "Search"],
        ["row", "row queued"],
        ["listitem", "Reports"],
        ["button", "Open help"],
      ] as const;
      for (const [role, name] of reverseStops) {
        await expect(
          renderer.user.keyboard({ key: "Tab", modifiers: ["shift"] }),
        ).resolves.toMatchObject({ ok: true });
        expectFocus(renderer, requiredNode(renderer, role, name).id);
        expectBounded(renderer);
      }

      await expect(renderer.user.keyboard("Enter")).resolves.toMatchObject({ ok: true });
      expect(harness.source.getSnapshot().activations).toContain("dialog.open");
      const dialog = requiredNode(renderer, "dialog", "Help");
      const confirm = requiredNode(renderer, "button", "Confirm");
      expect(dialog).toMatchObject({
        actions: ["activate", "focus"],
        name: "Help",
        role: "dialog",
        state: { checked: null, disabled: false, expanded: null, selected: false },
      });
      expect(confirm).toMatchObject({
        actions: ["activate", "focus"],
        name: "Confirm",
        role: "button",
        state: { checked: null, disabled: false, expanded: null, selected: false },
      });
      expect(dialog.bounds).not.toBeNull();
      expect(confirm.bounds).not.toBeNull();
      expect(renderer.output.interaction.focusScopes.some((scope) => scope.modal === true)).toBe(
        true,
      );
      expect(renderer.screen.queryFocused()).not.toBe(opener);
      expectBounded(renderer);

      const modalStops = renderer.output.interaction.focusOrder.map((nodeId) => nodeId.toString());
      expect(modalStops).toEqual(expect.arrayContaining([dialog.id, confirm.id]));
      expectFocus(renderer, dialog.id);
      await expect(renderer.user.keyboard("Tab")).resolves.toMatchObject({ ok: true });
      expectFocus(renderer, confirm.id);
      await expect(renderer.user.keyboard("Enter")).resolves.toMatchObject({ ok: true });
      expect(harness.source.getSnapshot().activations).toContain("dialog.confirm");

      await expect(renderer.user.keyboard("Escape")).resolves.toMatchObject({ ok: true });
      expect(renderer.screen.queryByRole("dialog", { name: "Help" })).toBeNull();
      expectFocus(renderer, opener);
      expectBounded(renderer);

      await expect(renderer.user.keyboard("Tab")).resolves.toMatchObject({ ok: true });
      expectFocus(renderer, requiredNode(renderer, "listitem", "Reports").id);
      await expect(renderer.user.keyboard("ArrowDown")).resolves.toMatchObject({ ok: true });
      const deploy = requiredNode(renderer, "listitem", "Deploy");
      expect(deploy).toMatchObject({ state: { disabled: false, selected: false } });
      expectFocus(renderer, deploy.id);
      expectBounded(renderer);
      await expect(renderer.user.keyboard("Enter")).resolves.toMatchObject({ ok: true });
      expect(harness.source.getSnapshot().activations).toContain("list.select");
      expect(requiredNode(renderer, "listitem", "Deploy")).toMatchObject({
        state: { disabled: false, selected: true },
      });

      await expect(renderer.user.keyboard("Tab")).resolves.toMatchObject({ ok: true });
      expectFocus(renderer, requiredNode(renderer, "row", "row queued").id);
      await expect(renderer.user.keyboard("ArrowDown")).resolves.toMatchObject({ ok: true });
      const running = requiredNode(renderer, "row", "row running");
      expect(running).toMatchObject({ state: { disabled: false, selected: false } });
      expectFocus(renderer, running.id);
      expectBounded(renderer);
      await expect(renderer.user.keyboard("Enter")).resolves.toMatchObject({ ok: true });
      expect(harness.source.getSnapshot().activations).toContain("table.select");
      expect(requiredNode(renderer, "row", "row running")).toMatchObject({
        state: { disabled: false, selected: true },
      });

      await expect(renderer.user.keyboard("Tab")).resolves.toMatchObject({ ok: true });
      const search = requiredNode(renderer, "textbox", "Search");
      expectFocus(renderer, search.id);
      await expect(renderer.user.type("!")).resolves.toMatchObject({ ok: true });
      expect(harness.input.snapshot.value).toBe("query!");
      expect(requiredNode(renderer, "textbox", "Search")).toMatchObject({
        actions: ["activate", "focus", "set-value"],
        role: "textbox",
        state: { disabled: false },
        value: "query!",
      });
      expectBounded(renderer);
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });
});
