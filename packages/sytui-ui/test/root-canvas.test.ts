import { describe, expect, it } from "vitest";

import { View, type UIElement } from "@sytui/jsx";
import { Text } from "../src/index.ts";
import { renderNative, requireRender } from "./helpers.ts";

function styleIds(element: UIElement): readonly string[] {
  const rendered = requireRender(
    renderNative(element, {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 12, rows: 3 },
    }),
  );
  const { cells, spans } = rendered.cellFrame;
  const spanStyles = new Map(spans.map((span) => [span.id, span.styleId] as const));
  return cells.map((cell) =>
    cell.kind === "empty" ? cell.styleId : (spanStyles.get(cell.spanId) ?? ""),
  );
}

describe("root canvas background", () => {
  it("fills viewport cells that no element paints with the root background", () => {
    const filled = styleIds(
      View({ className: "w-4 h-1 bg-blue-500", children: Text({ text: "ab" }) }),
    );
    const bare = styleIds(View({ className: "w-4 h-1", children: Text({ text: "ab" }) }));
    const last = 2 * 12 + 11;
    // Row 2, column 11 lies outside the 4x1 root; the root color paints it.
    expect(filled[last]).toBe(filled[3]);
    expect(filled[last]).not.toBe(bare[last]);
    expect(bare[last]).toBe(bare[12]);
  });
});
