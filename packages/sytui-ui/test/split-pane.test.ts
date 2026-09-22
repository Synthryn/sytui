import {
  childAt,
  nodeForCommand,
  projectUi,
  propArrayItem,
  renderNative,
  requireRender,
} from "./helpers.ts";
import { describe, expect, it } from "vitest";

import { Button, Panel, createActionRegistry } from "../src/index.ts";
import { SplitPane } from "../src/split-pane.ts";

const VIEWPORTS = [20, 40, 80, 120] as const;

function paneChildren() {
  return [
    Panel({ label: "left", children: Button({ label: "left action" }) }),
    Panel({ label: "right" }),
  ] as const;
}

function pointerButtonFor(
  scene: ReturnType<typeof projectUi>,
  label: string,
): ReturnType<typeof projectUi>["nodes"][number] {
  const node = scene.nodes.find(
    (candidate) => candidate.semantics?.name === label && candidate.semantics.role === "button",
  );
  if (node === undefined) throw new Error(`missing pointer affordance ${label}`);
  return node;
}

describe("@sytui/ui split pane", () => {
  it("renders bounded panes with a semantic, keyboard and pointer divider", () => {
    const split = SplitPane({
      id: "workspace",
      label: "workspace panes",
      panes: paneChildren(),
      columns: 80,
      split: 60,
      minPaneSize: 8,
      gap: 1,
    });
    const primary = childAt(split, 0);
    const divider = childAt(split, 1);
    const secondary = childAt(split, 2);

    expect(split.props).toMatchObject({
      label: "workspace panes",
      semantics: {
        role: "region",
        name: "workspace panes",
        value: "46:31",
        relationships: ["workspace:primary", "workspace:divider", "workspace:secondary"],
      },
      style: { layout: { direction: "row", gap: 1 } },
    });
    expect(primary.props).toMatchObject({
      id: "workspace:primary",
      semantics: { role: "region", name: "primary pane" },
      style: { layout: { width: { kind: "cells", value: 46 } } },
    });
    expect(secondary.props).toMatchObject({
      id: "workspace:secondary",
      semantics: { role: "region", name: "secondary pane" },
      style: { layout: { width: { kind: "cells", value: 31 } } },
    });
    expect(divider.props).toMatchObject({
      id: "workspace:divider",
      semantics: {
        role: "separator",
        name: "resize divider",
        value: "resizable",
        state: { disabled: false },
      },
      style: { layout: { width: { kind: "cells", value: 1 } } },
      bindings: [
        { commandId: "split-pane.resize-decrease", keyboardRoutes: [{ keys: ["ArrowLeft"] }] },
        { commandId: "split-pane.resize-increase", keyboardRoutes: [{ keys: ["ArrowRight"] }] },
        { commandId: "split-pane.resize-reset", keyboardRoutes: [{ keys: ["Home"] }] },
        {
          commandId: "split-pane.resize",
          pointerRoutes: [{ gesture: "drag", button: "primary" }],
        },
        { commandId: "split-pane.focus-previous" },
        { commandId: "split-pane.focus-next" },
        { commandId: "split-pane.collapse-primary" },
        { commandId: "split-pane.collapse-secondary" },
        { commandId: "split-pane.restore" },
      ],
    });
    expect(propArrayItem(divider, "bindings", 0)).toMatchObject({
      title: "decrease resize divider by 1",
    });
  });

  it("renders compact pointer buttons that dispatch the existing divider commands", async () => {
    const split = SplitPane({ id: "workspace", panes: paneChildren(), columns: 80 });
    const divider = childAt(split, 1);
    const affordances = divider.children.slice(1);
    const commands = [
      ["split-pane.resize-decrease", "decrease resize divider", "ArrowLeft"],
      ["split-pane.resize-increase", "increase resize divider", "ArrowRight"],
      ["split-pane.resize-reset", "reset resize divider", "Home"],
      ["split-pane.focus-previous", "focus previous pane", "Shift+Tab"],
      ["split-pane.focus-next", "focus next pane", "Tab"],
      ["split-pane.collapse-primary", "collapse primary pane", "Control+ArrowLeft"],
      ["split-pane.collapse-secondary", "collapse secondary pane", "Control+ArrowRight"],
    ] as const;
    const affordanceCommands = [
      ...commands,
      ["split-pane.restore", "restore collapsed pane", "Control+0"],
    ] as const;

    expect(affordances).toHaveLength(affordanceCommands.length);
    for (const [, label] of affordanceCommands) {
      const button = affordances.find((candidate) => candidate.props.label === label);
      expect(button?.props.semantics).toMatchObject({
        role: "button",
        name: label,
      });
      expect(button?.props.style).toMatchObject({ interaction: { focusable: false } });
    }
    expect(divider.props.style).toMatchObject({ interaction: { focusable: true } });
    for (const [commandId, title, key] of commands) {
      const button = affordances.find((candidate) => candidate.props.label === title);
      expect(button?.props.bindings).toEqual([
        expect.objectContaining({
          commandId,
          keyboardRoutes: [],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        }),
      ]);
      expect(divider.props.bindings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ commandId, keyboardRoutes: [{ keys: [key] }] }),
        ]),
      );
    }

    const scene = projectUi(split);
    const registry = createActionRegistry();
    for (const [commandId] of commands) {
      expect(registry.register(commandId, () => undefined)).toMatchObject({ ok: true });
    }
    for (const [commandId, title, key] of commands) {
      const keyboardNode = nodeForCommand(scene, commandId);
      const pointerNode = pointerButtonFor(scene, title);
      await expect(
        registry.dispatch(scene, keyboardNode.id, { kind: "keyboard", key }),
      ).resolves.toMatchObject({
        ok: true,
        value: { commandId },
      });
      await expect(
        registry.dispatch(scene, pointerNode.id, {
          kind: "pointer",
          gesture: "activate",
          button: "primary",
        }),
      ).resolves.toMatchObject({ ok: true, value: { commandId } });
    }

    const collapsed = SplitPane({
      id: "collapsed-workspace",
      panes: paneChildren(),
      columns: 80,
      collapsed: "primary",
    });
    const collapsedScene = projectUi(collapsed);
    const restore = pointerButtonFor(collapsedScene, "restore collapsed pane");
    expect(restore.bindings).toEqual([
      expect.objectContaining({
        commandId: "split-pane.restore",
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }),
    ]);
    expect(registry.register("split-pane.restore", () => undefined)).toMatchObject({ ok: true });
    await expect(
      registry.dispatch(collapsedScene, restore.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "split-pane.restore" } });
  });

  it("applies typed part styles without changing geometry or interaction routes", () => {
    const split = SplitPane({
      id: "styled",
      columns: 80,
      splitRatio: 0.25,
      panes: paneChildren(),
      className: "row",
      partStyles: {
        root: { className: "bg-surface", style: { paint: { background: "surface" } } },
        primary: { className: "fg-accent", style: { paint: { foreground: "accent" } } },
        divider: { className: "fg-warning", style: { paint: { foreground: "warning" } } },
        secondary: { className: "underline", style: { paint: { background: "canvas" } } },
      },
    });
    const primary = childAt(split, 0);
    const divider = childAt(split, 1);
    const secondary = childAt(split, 2);

    expect(split.props.className).toContain("row bg-surface");
    expect(split.props).toMatchObject({
      style: { paint: { background: "surface" }, layout: { direction: "row" } },
    });
    expect(primary.props).toMatchObject({
      className: "fg-accent",
      style: { paint: { foreground: "accent" }, layout: { width: { kind: "cells", value: 20 } } },
    });
    expect(divider.props).toMatchObject({
      className: "fg-warning",
      style: { paint: { foreground: "warning" }, interaction: { focusable: true } },
    });
    expect(secondary.props).toMatchObject({
      className: "underline",
      style: { paint: { background: "canvas" }, layout: { width: { kind: "cells", value: 59 } } },
    });
    expect(propArrayItem(divider, "bindings", 3)).toMatchObject({
      commandId: "split-pane.resize",
      pointerRoutes: [{ gesture: "drag", button: "primary" }],
      keyboardRoutes: [{ keys: ["Enter"] }],
    });
  });

  it("supports explicit cell sizes and gives controlled values precedence", () => {
    const initialCells = SplitPane({
      columns: 80,
      panes: paneChildren(),
      initialSplitCells: 12,
    });
    const controlledCells = SplitPane({
      columns: 80,
      panes: paneChildren(),
      initialSplitCells: 12,
      splitCells: 18,
      splitRatio: 0.8,
    });
    const controlledRatio = SplitPane({
      columns: 80,
      panes: paneChildren(),
      initialSplitCells: 12,
      splitRatio: 0.8,
    });

    expect(childAt(initialCells, 0).props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 12 } } },
    });
    expect(childAt(initialCells, 2).props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 67 } } },
    });
    expect(childAt(controlledCells, 0).props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 18 } } },
    });
    expect(childAt(controlledCells, 2).props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 61 } } },
    });
    expect(childAt(controlledRatio, 0).props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 63 } } },
    });
  });

  it("keeps a forced one-cell divider usable in tiny non-compact layouts", () => {
    const split = SplitPane({
      columns: 1,
      compact: false,
      panes: paneChildren(),
    });

    expect(childAt(split, 0).props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 0 } } },
    });
    expect(childAt(split, 1).props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 1 } } },
    });
    expect(childAt(split, 2).props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 0 } } },
    });
    expect(childAt(split, 1).props).toMatchObject({
      style: { interaction: { focusable: true, disabled: false } },
      semantics: { role: "separator" },
    });
  });

  it("accepts JSX children and stacks safely in compact mode", () => {
    const split = SplitPane({
      label: "details",
      children: paneChildren(),
      columns: 20,
      compactBreakpoint: 40,
    });
    const divider = childAt(split, 1);

    expect(split.props).toMatchObject({
      semantics: {
        value: "stacked",
        description: "panes stacked for compact terminal width",
      },
      style: { layout: { direction: "column" } },
    });
    expect(childAt(split, 0).props).toMatchObject({
      style: { layout: { width: { kind: "fraction", weight: 1 } } },
    });
    expect(divider.props).toMatchObject({
      semantics: { value: "stacked", state: { disabled: true } },
      style: { interaction: { focusable: false, disabled: true } },
    });
    expect(propArrayItem(divider, "bindings", 0)).toMatchObject({
      commandId: "split-pane.resize-decrease",
      disabled: true,
    });
    expect(propArrayItem(divider, "bindings", 3)).toMatchObject({
      commandId: "split-pane.resize",
      disabled: true,
    });
  });

  it("disables every divider route without removing caller-provided bindings", () => {
    const split = SplitPane({
      panes: paneChildren(),
      disabled: true,
      bindings: [{ commandId: "workspace.refresh" }],
      dividerBindings: [{ commandId: "workspace.resize" }],
    });
    const divider = childAt(split, 1);

    expect(split.props).toMatchObject({
      style: { interaction: { disabled: true, focusable: false } },
      bindings: [{ commandId: "workspace.refresh", disabled: true }],
    });
    expect(divider.props).toMatchObject({
      style: { interaction: { disabled: true, focusable: false } },
      bindings: [{ commandId: "workspace.resize", disabled: true }],
    });
  });

  it("uses vertical arrow routes and clamps unsafe cell dimensions", () => {
    const split = SplitPane({
      panes: paneChildren(),
      orientation: "vertical",
      rows: Number.MAX_SAFE_INTEGER,
      splitRatio: 0.25,
      minPaneSize: -10,
      gap: Number.MAX_SAFE_INTEGER,
    });
    const divider = childAt(split, 1);
    const primary = childAt(split, 0);

    expect(primary.props).toMatchObject({
      style: { layout: { height: { kind: "cells", value: 1 } } },
    });
    expect(divider.props).toMatchObject({
      style: { layout: { height: { kind: "cells", value: 1 } } },
    });
    expect(propArrayItem(divider, "bindings", 0)).toMatchObject({
      commandId: "split-pane.resize-decrease",
      keyboardRoutes: [{ keys: ["ArrowUp"] }],
    });
    expect(propArrayItem(divider, "bindings", 1)).toMatchObject({
      commandId: "split-pane.resize-increase",
      keyboardRoutes: [{ keys: ["ArrowDown"] }],
    });
  });

  it("enforces a maximum on both panes while preserving the minimum", () => {
    const split = SplitPane({
      panes: paneChildren(),
      columns: 80,
      split: 0.9,
      minPaneSize: 8,
      maxPaneSize: 20,
    });

    expect(childAt(split, 0).props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 20 } } },
    });
    expect(childAt(split, 2).props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 20 } } },
    });
    expect(split.props.semantics).toMatchObject({ value: "20:20" });
  });

  it("enforces a maximum on both panes for vertical layouts", () => {
    const split = SplitPane({
      panes: paneChildren(),
      orientation: "vertical",
      rows: 80,
      splitRatio: 0.1,
      minPaneSize: 8,
      maxPaneSize: 20,
    });

    expect(childAt(split, 0).props).toMatchObject({
      style: { layout: { height: { kind: "cells", value: 20 } } },
    });
    expect(childAt(split, 2).props).toMatchObject({
      style: { layout: { height: { kind: "cells", value: 20 } } },
    });
    expect(split.props.semantics).toMatchObject({ value: "20:20" });

    const divider = childAt(split, 1);
    expect(propArrayItem(divider, "bindings", 0)).toMatchObject({
      commandId: "split-pane.resize-decrease",
      keyboardRoutes: [{ keys: ["ArrowUp"] }],
    });
    expect(propArrayItem(divider, "bindings", 1)).toMatchObject({
      commandId: "split-pane.resize-increase",
      keyboardRoutes: [{ keys: ["ArrowDown"] }],
    });
    expect(propArrayItem(divider, "bindings", 3)).toMatchObject({
      commandId: "split-pane.resize",
      keyboardRoutes: [{ keys: ["Enter"] }],
      pointerRoutes: [{ gesture: "drag", button: "primary" }],
    });
  });

  it("keeps a wide horizontal pair capped instead of filling trailing space", () => {
    const split = SplitPane({
      panes: paneChildren(),
      columns: 200,
      splitRatio: 0.1,
      minPaneSize: 8,
      maxPaneSize: 12,
    });

    expect(childAt(split, 0).props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 12 } } },
    });
    expect(childAt(split, 2).props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 12 } } },
    });
    expect(split.props.semantics).toMatchObject({ value: "12:12" });
  });

  it("keeps a wide vertical pair capped instead of filling trailing space", () => {
    const split = SplitPane({
      panes: paneChildren(),
      orientation: "vertical",
      rows: 200,
      splitRatio: 0.9,
      minPaneSize: 8,
      maxPaneSize: 12,
    });

    expect(childAt(split, 0).props).toMatchObject({
      style: { layout: { height: { kind: "cells", value: 12 } } },
    });
    expect(childAt(split, 2).props).toMatchObject({
      style: { layout: { height: { kind: "cells", value: 12 } } },
    });
    expect(split.props.semantics).toMatchObject({ value: "12:12" });
  });

  it("relaxes an infeasible minimum so the maximum remains authoritative", () => {
    const split = SplitPane({
      panes: paneChildren(),
      columns: 80,
      splitRatio: 0.9,
      minPaneSize: 12,
      maxPaneSize: 4,
    });

    expect(childAt(split, 0).props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 4 } } },
    });
    expect(childAt(split, 2).props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 4 } } },
    });
    expect(split.props.semantics).toMatchObject({ value: "4:4" });
  });

  it("caps the visible pane when the other pane is collapsed", () => {
    const split = SplitPane({
      panes: paneChildren(),
      orientation: "vertical",
      rows: 80,
      gap: 1,
      maxPaneSize: 20,
      collapsed: "primary",
    });

    expect(childAt(split, 0).props).toMatchObject({
      style: { layout: { height: { kind: "cells", value: 0 } } },
    });
    expect(childAt(split, 2).props).toMatchObject({
      style: { layout: { height: { kind: "cells", value: 20 } } },
    });
    expect(split.props.semantics).toMatchObject({ value: "primary collapsed" });
  });

  it("fills a collapsed horizontal pane when its maximum exceeds the available axis", () => {
    const split = SplitPane({
      panes: paneChildren(),
      columns: 80,
      maxPaneSize: 200,
      collapsed: "primary",
    });

    expect(childAt(split, 0).props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 0 } } },
    });
    expect(childAt(split, 2).props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 79 } } },
    });
  });

  it("fills a collapsed vertical pane when its maximum exceeds the available axis", () => {
    const split = SplitPane({
      panes: paneChildren(),
      orientation: "vertical",
      rows: 80,
      maxPaneSize: 200,
      collapsed: "secondary",
    });

    expect(childAt(split, 0).props).toMatchObject({
      style: { layout: { height: { kind: "cells", value: 79 } } },
    });
    expect(childAt(split, 2).props).toMatchObject({
      style: { layout: { height: { kind: "cells", value: 0 } } },
    });
  });

  it("collapses one pane without leaving hidden focus targets", () => {
    const split = SplitPane({
      id: "workspace",
      panes: paneChildren(),
      columns: 80,
      collapsed: "primary",
    });
    const primary = childAt(split, 0);
    const divider = childAt(split, 1);
    const secondary = childAt(split, 2);

    expect(split.props).toMatchObject({
      semantics: {
        value: "primary collapsed",
        description: "primary pane collapsed; use the divider to restore it",
      },
    });
    expect(primary).toMatchObject({
      children: [],
      props: {
        style: {
          layout: {
            width: { kind: "cells", value: 0 },
            height: { kind: "cells", value: 0 },
          },
          interaction: { disabled: true, focusable: false },
        },
        semantics: { state: { disabled: true } },
      },
    });
    expect(secondary.props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 79 } } },
    });
    expect(divider.props).toMatchObject({
      semantics: {
        value: "primary collapsed",
        description: "restore primary pane or resize panes",
      },
    });
    expect(propArrayItem(divider, "bindings", 6)).toMatchObject({
      commandId: "split-pane.collapse-primary",
      disabled: true,
    });
    expect(propArrayItem(divider, "bindings", 7)).toMatchObject({
      commandId: "split-pane.collapse-secondary",
      disabled: false,
    });
    expect(propArrayItem(divider, "bindings", 8)).toMatchObject({
      commandId: "split-pane.restore",
      disabled: false,
      keyboardRoutes: [{ keys: ["Control+0"] }],
    });
  });

  it("preserves caller relationships while adding pane and divider targets", () => {
    const split = SplitPane({
      id: "workspace",
      panes: paneChildren(),
      semantics: { role: "region", relationships: ["help"] },
    });

    expect(split.props.semantics).toMatchObject({
      relationships: ["help", "workspace:primary", "workspace:divider", "workspace:secondary"],
    });
  });

  it.each(VIEWPORTS)("renders a bounded frame at %i columns", (columns) => {
    const rendered = requireRender(
      renderNative(SplitPane({ panes: paneChildren(), columns }), {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns, rows: 12 },
      }),
    );

    expect(rendered.cellFrame.columns).toBe(columns);
    expect(rendered.cellFrame.cells).toHaveLength(columns * 12);
  });
});
