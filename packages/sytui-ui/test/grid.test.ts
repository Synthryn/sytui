import { describe, expect, it } from "vitest";

import { renderNative, type NativeRendered } from "./helpers.ts";
import { Grid, GridItem, Text } from "../src/index.ts";

function required<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("expected a rendered grid node");
  return value;
}

function frameCellStyleId(frame: NativeRendered["cellFrame"], index: number): string {
  const cell = required(frame.cells[index]);
  if (cell.kind === "empty") return cell.styleId;
  return required(frame.spans.find((span) => span.id === cell.spanId)).styleId;
}

function clippedRects(
  rendered: NativeRendered,
): readonly NonNullable<NativeRendered["result"]["layout"]["placements"][number]["clippedRect"]>[] {
  return rendered.result.layout.placements.flatMap((placement) =>
    placement.clippedRect === null ? [] : [placement.clippedRect],
  );
}

function makeCapacityGrid(count: number) {
  return Grid({
    id: "capacity-grid",
    columns: [1],
    viewportColumns: 20,
    items: Array.from({ length: count }, (_, index) =>
      GridItem({
        id: `item-${index}`,
        children: Text({
          text: String(index),
          semantics: { role: "status", name: `item-${index}` },
        }),
      }),
    ),
  });
}

describe("@sytui/ui Grid", () => {
  it("lowers explicit tracks, gaps, and one-based placements to cell views", () => {
    const grid = Grid({
      id: "dashboard",
      columns: [4, 6],
      rows: [2, 3],
      gap: 1,
      items: [
        GridItem({ id: "summary", row: 1, column: 2, children: Text({ text: "summary" }) }),
        GridItem({
          id: "details",
          row: 2,
          column: 1,
          columnSpan: 2,
          children: Text({ text: "details" }),
        }),
      ],
      viewportColumns: 20,
    });

    expect(grid.props).toMatchObject({
      semantics: { role: "region", name: "grid", value: "2 grid items" },
      style: { layout: { direction: "column", gap: 1 } },
    });
    expect(grid.children).toHaveLength(2);
    expect(grid.children[0]?.children[0]?.props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 4 }, height: { kind: "cells", value: 2 } },
    });
    expect(grid.children[0]?.children[1]?.props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 6 }, height: { kind: "cells", value: 2 } },
    });
    expect(grid.children[1]?.children[0]?.props).toMatchObject({
      id: "details",
      style: {
        layout: { width: { kind: "cells", value: 11 }, height: { kind: "cells", value: 3 } },
      },
    });
  });

  it("keeps fractional tracks bounded at a twenty-column viewport", () => {
    const grid = Grid({
      columns: [
        { kind: "fraction", weight: 1 },
        { kind: "fraction", weight: 2 },
      ],
      rows: [1],
      gap: 1,
      viewportColumns: 20,
      children: [Text({ text: "left" }), Text({ text: "right" })],
    });

    const row = grid.children[0];
    const first = row?.children[0]?.props.style;
    const second = row?.children[1]?.props.style;
    expect(first).toMatchObject({ layout: { width: { kind: "cells", value: 6 } } });
    expect(second).toMatchObject({ layout: { width: { kind: "cells", value: 13 } } });
    expect(6 + 13 + 1).toBeLessThanOrEqual(20);
  });

  it("applies caller styles before the most-specific part overrides", () => {
    const grid = Grid({
      className: "caller-grid",
      style: { layout: { gap: 4 }, paint: { foreground: "text" } },
      partStyles: {
        root: { className: "root-part", style: { layout: { gap: 2 } } },
        row: { className: "row-part" },
        cell: { className: "cell-part", style: { paint: { background: "surface" } } },
        item: { className: "item-part" },
      },
      columns: [3],
      rows: [1],
      viewportColumns: 20,
      children: [Text({ text: "content" })],
    });

    expect(grid.props.className).toContain("caller-grid");
    expect(grid.props.className).toContain("root-part");
    expect(grid.props.style).toMatchObject({ layout: { gap: 2 }, paint: { foreground: "text" } });
    expect(grid.children[0]?.props.className).toBe("row-part");
    expect(grid.children[0]?.children[0]?.props.className).toBe("item-part");
  });

  it("renders row spans across row gaps and suppresses every occupied cell", () => {
    const grid = Grid({
      id: "span-grid",
      columns: [3, 4],
      rows: [1, 2, 3],
      rowGap: 1,
      columnGap: 1,
      viewportColumns: 20,
      style: { layout: { height: { kind: "cells", value: 8 } } },
      items: [
        GridItem({
          id: "hero",
          row: 1,
          column: 1,
          rowSpan: 3,
          style: { paint: { background: "surface" } },
          children: Text({ text: "hero", semantics: { role: "status", name: "hero" } }),
        }),
        GridItem({
          id: "side",
          row: 1,
          column: 2,
          style: {
            layout: {
              width: { kind: "cells", value: 10 },
              height: { kind: "cells", value: 4 },
              overflow: "visible",
            },
            paint: { background: "surface" },
          },
          children: Text({ text: "side", semantics: { role: "status", name: "side" } }),
        }),
      ],
    });

    expect(grid.children[0]?.children).toHaveLength(2);
    expect(grid.children[1]?.children).toHaveLength(2);
    expect(grid.children[2]?.children).toHaveLength(2);
    expect(grid.children[1]?.children[0]?.props.id).toBeUndefined();
    expect(grid.children[2]?.children[0]?.props.id).toBeUndefined();
    expect(grid.props.style).toMatchObject({ layout: { overflow: "clip" } });
    expect(grid.children[0]?.props.style).toMatchObject({ layout: { overflow: "visible" } });
    expect(grid.children[0]?.children[0]?.props).toMatchObject({
      id: "hero",
      style: { layout: { height: { kind: "cells", value: 8 } } },
    });

    const rendered = renderNative(grid, {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 20, rows: 12 },
    }).value;
    const heroNode = required(
      rendered.semantic.nodes.find((node) => node.semantics.name === "hero"),
    );
    const heroItemNode = rendered.scene.nodes.find((node) => node.children.includes(heroNode.id));
    const heroPlacement = required(
      rendered.result.layout.placements.find((placement) => placement.id === heroItemNode?.id),
    );
    expect(heroPlacement).toMatchObject({
      rect: { x: 0, y: 0, width: 3, height: 8 },
      clippedRect: { x: 0, y: 0, width: 3, height: 8 },
      visible: true,
    });

    const sideNode = required(
      rendered.semantic.nodes.find((node) => node.semantics.name === "side"),
    );
    const sideItemNode = rendered.scene.nodes.find((node) => node.children.includes(sideNode.id));
    const sidePlacement = required(
      rendered.result.layout.placements.find((placement) => placement.id === sideItemNode?.id),
    );
    expect(sidePlacement).toMatchObject({
      rect: { x: 4, y: 0, width: 10, height: 4 },
      clippedRect: { x: 4, y: 0, width: 4, height: 1 },
      visible: true,
    });

    const heroText = required(rendered.cellFrame.spans.find((span) => span.text === "h"));
    for (let row = 0; row < 8; row += 1) {
      for (let column = 0; column < 3; column += 1) {
        expect(frameCellStyleId(rendered.cellFrame, row * 20 + column)).toBe(heroText.styleId);
      }
    }
    const sideText = required(rendered.cellFrame.spans.find((span) => span.text === "s"));
    expect(frameCellStyleId(rendered.cellFrame, 20 + 4)).not.toBe(sideText.styleId);
    expect(frameCellStyleId(rendered.cellFrame, 40 + 4)).not.toBe(sideText.styleId);

    const narrow = renderNative(grid, {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 20, rows: 4 },
    }).value;
    const narrowHero = required(
      narrow.result.layout.placements.find((placement) => placement.id === heroItemNode?.id),
    );
    expect(narrowHero.clippedRect).toMatchObject({ x: 0, y: 0, width: 3, height: 4 });
    for (const clipped of clippedRects(narrow)) {
      expect(clipped.x).toBeGreaterThanOrEqual(0);
      expect(clipped.y).toBeGreaterThanOrEqual(0);
      expect(clipped.x + clipped.width).toBeLessThanOrEqual(20);
      expect(clipped.y + clipped.height).toBeLessThanOrEqual(4);
    }
  });

  it("drops one-column overflow at the shared 64-row capacity", () => {
    for (const source of [makeCapacityGrid(64), makeCapacityGrid(65)]) {
      expect(source.children).toHaveLength(64);
      expect(
        source.children
          .flatMap((row) => row.children)
          .filter((child) => child.props.id !== undefined),
      ).toHaveLength(64);
      expect(source.props.semantics).toMatchObject({ value: "64 grid items" });
      const rendered = renderNative(source, {
        baseRevision: null,
        revision: 1n,
        sessionGeneration: 1n,
        viewport: { columns: 20, rows: 64 },
      }).value;
      const semanticItems = rendered.semantic.nodes.filter((node) =>
        node.semantics.name.startsWith("item-"),
      );
      expect(semanticItems).toHaveLength(64);
      const retainedItemNodes = rendered.scene.nodes.filter((node) =>
        node.children.some((child) => semanticItems.some((item) => item.id === child)),
      );
      expect(retainedItemNodes).toHaveLength(64);
      expect(
        rendered.result.layout.placements.filter((placement) =>
          retainedItemNodes.some((node) => node.id === placement.id),
        ),
      ).toHaveLength(64);
      expect(rendered.cellFrame.cells).toHaveLength(20 * 64);
    }
  });
});
