import { describe, expect, it } from "vitest";

import { Grid, GridItem, Text } from "../src/index.ts";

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
});
