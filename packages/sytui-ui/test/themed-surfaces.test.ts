import { createStyleStateSnapshot, type StyleStateSnapshot, type StyleTheme } from "@sytui/core";
import { describe, expect, it } from "vitest";

import { Button, Drawer, Input, Panel, Text } from "../src/index.ts";
import { UI_THEME_PRESETS } from "../src/theme.ts";
import { renderNative, requireRender, type NativeRendered } from "./helpers.ts";

const DISTINCTIVE_THEME: StyleTheme = UI_THEME_PRESETS.distinctive;

function surface(columns: number, drawerOpen: boolean) {
  return Panel({
    id: "painted-surface",
    className: "col gap-1 p-1 bg-raised border border-border",
    style: {
      layout: {
        width: { kind: "fraction", weight: 1 },
        height: { kind: "fraction", weight: 1 },
      },
    },
    children: [
      Button({ id: "surface-action", label: "Action", children: "Action" }),
      Input({ id: "surface-input", label: "Query", value: "query" }),
      Drawer({
        id: "surface-drawer",
        open: drawerOpen,
        transparent: true,
        columns,
        size: Math.min(8, columns),
        children: Text({ text: "Drawer" }),
      }),
    ],
  });
}

function renderSurface(
  columns: number,
  styleState?: StyleStateSnapshot,
  drawerOpen = true,
): NativeRendered {
  return requireRender(
    renderNative(surface(columns, drawerOpen), {
      baseRevision: null,
      revision: styleState === undefined ? 1n : 2n,
      sessionGeneration: 1n,
      viewport: { columns, rows: 12 },
      theme: DISTINCTIVE_THEME,
      ...(styleState === undefined ? {} : { styleState }),
    }),
  );
}

function backgroundStyles(rendered: NativeRendered): readonly string[] {
  return rendered.cellFrame.styles
    .map((style) => style.background)
    .filter((background) => background !== "default");
}

function required<Value>(value: Value | undefined, label: string): Value {
  if (value === undefined) throw new Error(`missing ${label}`);
  return value;
}

function hasEmptyCellBackground(rendered: NativeRendered, background: string): boolean {
  const backgrounds = new Map(
    rendered.cellFrame.styles.map((style) => [style.id, style.background] as const),
  );
  return rendered.cellFrame.cells.some(
    (cell) => cell.kind === "empty" && backgrounds.get(cell.styleId) === background,
  );
}

describe("themed interactive surfaces", () => {
  it.each([80, 20])(
    "renders Button, Input, and Drawer over a painted Panel at %i columns",
    (columns) => {
      const baseline = renderSurface(columns);
      const backgrounds = backgroundStyles(baseline);
      const panel = required(
        baseline.scene.nodes.find((node) => node.semantics?.name === "panel"),
        "panel",
      );

      expect(baseline.scene.nodes.some((node) => node.semantics?.role === "button")).toBe(true);
      expect(baseline.scene.nodes.some((node) => node.semantics?.role === "textbox")).toBe(true);
      expect(baseline.scene.nodes.some((node) => node.semantics?.role === "menu")).toBe(true);
      expect(backgrounds).toContain("truecolor:2e1c52");
      expect(backgrounds).toContain("truecolor:1d1235");
      const panelPlacement = required(
        baseline.result.layout.placements.find((placement) => placement.id === panel.id),
        "panel placement",
      );
      expect(panelPlacement.contentRect.x).toBeGreaterThanOrEqual(0);
      expect(panelPlacement.contentRect.y).toBeGreaterThanOrEqual(0);
      expect(panelPlacement.contentRect.x).toBe(panelPlacement.rect.x + 2);
      expect(panelPlacement.contentRect.y).toBe(panelPlacement.rect.y + 2);
      expect(panelPlacement.contentRect.width).toBeLessThan(panelPlacement.rect.width);
      expect(panelPlacement.contentRect.height).toBeLessThan(panelPlacement.rect.height);
    },
  );

  it("projects an active selection fill in the themed native frame", () => {
    const baseline = renderSurface(20, undefined, false);
    const button = required(
      baseline.scene.nodes.find((node) => node.semantics?.name === "Action"),
      "Action button",
    );
    const styleState = createStyleStateSnapshot({
      interaction: baseline.interaction,
      activeNodeIds: [BigInt(button.id)],
    });
    const active = renderSurface(20, styleState, false);
    const activeButton = required(
      active.scene.nodes.find((node) => node.semantics?.name === "Action"),
      "active Action button",
    );

    expect(activeButton.style.paint.emphasis).toContain("inverse");
    expect(activeButton.style.paint.emphasis).toContain("underline");
    expect(hasEmptyCellBackground(active, "truecolor:6f4bd8")).toBe(true);
  });
});
