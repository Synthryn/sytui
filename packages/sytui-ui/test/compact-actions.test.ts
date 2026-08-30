import { describe, expect, it } from "vitest";

import { DialogController, ListController } from "@sytui/controllers";
import { lowerSemanticTree, type UIElement } from "@sytui/jsx";
import type { SceneSnapshot } from "@sytui/spec";
import { CompactActions, MAX_COMPACT_ACTION_ITEMS, type CompactActionItem } from "../src/index.ts";
import { renderNative, requireRender, type NativeRendered } from "./helpers.ts";

const ITEMS: readonly CompactActionItem[] = Object.freeze([
  Object.freeze({
    id: "retry",
    label: "Retry",
    commandId: "job.retry",
    keys: ["r"],
  }),
  Object.freeze({
    id: "cancel",
    label: "Cancel",
    commandId: "job.cancel",
    keys: ["Escape"],
  }),
  Object.freeze({
    id: "inspect",
    label: "Inspect",
    commandId: "job.inspect",
    keys: ["i"],
  }),
  Object.freeze({
    id: "logs",
    label: "Logs",
    commandId: "job.logs",
    keys: ["l"],
  }),
]);

function project(element: UIElement): SceneSnapshot {
  const result = lowerSemanticTree(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: { columns: 80, rows: 24 },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function nodeByName(scene: SceneSnapshot, name: string): SceneSnapshot["nodes"][number] {
  const node = scene.nodes.find((candidate) => candidate.semantics?.name === name);
  if (node === undefined) throw new Error(`missing semantic node ${name}`);
  return node;
}

function nodeByRole(
  scene: SceneSnapshot,
  role: NonNullable<SceneSnapshot["nodes"][number]["semantics"]>["role"],
): SceneSnapshot["nodes"][number] {
  const node = scene.nodes.find((candidate) => candidate.semantics?.role === role);
  if (node === undefined) throw new Error(`missing semantic role ${role}`);
  return node;
}

function renderAt(element: UIElement, columns: number, rows: number): NativeRendered {
  return requireRender(
    renderNative(element, {
      sessionGeneration: 1n,
      revision: 1n,
      baseRevision: null,
      viewport: { columns, rows },
    }),
  );
}

describe("@sytui/ui CompactActions", () => {
  it.each([
    { columns: 20, rows: 8 },
    { columns: 20, rows: 16 },
    { columns: 32, rows: 14 },
    { columns: 80, rows: 14 },
  ])("keeps the action surface bounded at $columns x $rows", ({ columns, rows }) => {
    const surface = CompactActions({
      id: `actions-${String(columns)}-${String(rows)}`,
      columns,
      rows,
      items: ITEMS,
      open: columns < 40,
    });
    const rendered = renderAt(surface, columns, rows);
    expect(rendered.cellFrame.columns).toBe(columns);
    expect(rendered.cellFrame.rows).toBe(rows);
    for (const span of rendered.cellFrame.spans) {
      expect(span.startColumn + span.width).toBeLessThanOrEqual(columns);
      expect(span.row).toBeLessThan(rows);
    }
  });

  it("pairs the narrow trigger with keyboard and pointer activation", () => {
    const scene = project(
      CompactActions({ id: "actions", columns: 20, rows: 8, items: ITEMS, open: false }),
    );
    const trigger = nodeByName(scene, "more actions (4)");
    const binding = trigger.bindings.find(
      (candidate) => candidate.commandId === "compact-actions.toggle",
    );

    expect(trigger.semantics).toMatchObject({
      role: "button",
      state: { expanded: false, disabled: false },
      value: "4 actions",
    });
    expect(binding).toMatchObject({
      keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
      pointerRoutes: [{ gesture: "activate", button: "primary" }],
    });
    expect(scene.nodes.some((node) => node.semantics?.role === "menu")).toBe(false);
  });

  it("shows every bounded action in the open drawer and exposes cancellation", () => {
    const surface = CompactActions({
      id: "actions",
      columns: 20,
      rows: 16,
      items: ITEMS,
      open: true,
    });
    const scene = project(surface);
    const menu = nodeByRole(scene, "menu");
    const trigger = nodeByName(scene, "more actions (4)");
    expect(menu.semantics).toMatchObject({
      name: "actions",
      relationships: [trigger.id],
      state: { expanded: true },
    });

    for (const item of ITEMS) {
      const node = nodeByName(scene, item.label);
      const binding = node.bindings.find((candidate) => candidate.commandId === item.commandId);
      expect(binding).toMatchObject({
        keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      });
    }
    const closeBinding = menu.bindings.find(
      (candidate) => candidate.commandId === "compact-actions.close",
    );
    expect(closeBinding).toMatchObject({
      keyboardRoutes: [{ keys: ["Escape"] }],
      pointerRoutes: [{ gesture: "context", button: "secondary" }],
    });
    const backdrop = nodeByName(scene, "close actions");
    expect(backdrop.bindings).toContainEqual(
      expect.objectContaining({
        commandId: "compact-actions.close",
        pointerRoutes: [
          { gesture: "activate", button: "primary" },
          { gesture: "context", button: "secondary" },
        ],
      }),
    );
  });

  it("restores the configured invoker relationship after a controlled close", () => {
    const drawerController = new DialogController();
    expect(drawerController.open("actions:toggle").ok).toBe(true);
    const open = CompactActions({
      id: "actions",
      columns: 20,
      rows: 8,
      items: ITEMS,
      drawerController,
    });
    const openScene = project(open);
    const trigger = nodeByName(openScene, "more actions (4)");
    expect(
      openScene.nodes.find((node) => node.semantics?.role === "menu")?.semantics,
    ).toMatchObject({
      relationships: [trigger.id],
    });

    expect(drawerController.close().ok).toBe(true);
    const closedScene = project(
      CompactActions({ id: "actions", columns: 20, rows: 8, items: ITEMS, drawerController }),
    );
    expect(closedScene.nodes.some((node) => node.semantics?.role === "menu")).toBe(false);
    expect(nodeByName(closedScene, "more actions (4)").semantics).toMatchObject({
      state: { expanded: false },
    });
  });

  it("keeps a focus-selected action in the bounded scrolling window", () => {
    const controller = new ListController({
      items: ITEMS.concat(
        Array.from({ length: 8 }, (_, index) => ({
          id: `extra-${String(index)}`,
          label: `Extra ${String(index)}`,
        })),
      ),
      selectedIndex: ITEMS.length + 7,
    });
    const surface = CompactActions({
      id: "actions",
      columns: 20,
      rows: 8,
      items: ITEMS.concat(
        Array.from({ length: 8 }, (_, index) => ({
          id: `extra-${String(index)}`,
          label: `Extra ${String(index)}`,
          commandId: `job.extra.${String(index)}`,
        })),
      ),
      open: true,
      controller,
      maxVisibleItems: 3,
    });
    const scene = project(surface);
    expect(nodeByName(scene, "Extra 7").semantics).toMatchObject({ role: "listitem" });
    expect(
      scene.nodes.some((node) =>
        node.bindings.some((binding) => binding.commandId === "job.retry"),
      ),
    ).toBe(false);
    const visibleActionCount = scene.nodes.filter((node) =>
      node.bindings.some((binding) => binding.commandId.startsWith("job.")),
    ).length;
    expect(visibleActionCount).toBeLessThanOrEqual(3);
    expect(MAX_COMPACT_ACTION_ITEMS).toBeGreaterThan(ITEMS.length);
  });
});
