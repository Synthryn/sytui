import { describe, expect, it } from "vitest";

import { createSytuiRenderRoot, type SytuiCellFrame } from "../src/index.ts";
import type { UIElement } from "@sytui/jsx";
import { renderContext } from "./public-facade-fixtures.tsx";
import { requireNativeFrame } from "./native-render-evidence.ts";

const ROWS = 5;

function render(root: UIElement, columns: number): SytuiCellFrame {
  const viewport = { columns, rows: ROWS };
  const rendered = createSytuiRenderRoot()(root, {
    ...renderContext,
    interaction: { ...renderContext.interaction, viewport },
  });
  return requireNativeFrame(rendered, { viewport });
}

function card(
  columns: number,
  paint: Record<string, unknown>,
  content: string,
  className?: string,
): UIElement {
  return (
    <view
      id={1n}
      {...(className === undefined ? {} : { className })}
      style={{
        layout: {
          direction: "column",
          width: { kind: "cells", value: columns },
          height: { kind: "cells", value: ROWS },
          overflow: "clip",
        },
        paint: { background: "blue", ...paint },
      }}
    >
      <text id={2n} text={content} />
    </view>
  );
}

/** Text of each terminal row, reconstructed from the frame's cell grid. */
function rowsOf(frame: SytuiCellFrame): readonly string[] {
  const spans = new Map(frame.spans.map((span) => [span.id, span] as const));
  const rows: string[] = [];
  for (let row = 0; row < frame.rows; row += 1) {
    let text = "";
    for (let column = 0; column < frame.columns; column += 1) {
      const cell = frame.cells[row * frame.columns + column];
      if (cell?.kind === "head") text += spans.get(cell.spanId)?.text ?? "?";
      else if (cell?.kind === "empty") text += " ";
    }
    rows.push(text);
  }
  return rows;
}

function spanAt(frame: SytuiCellFrame, row: number, startColumn: number) {
  const span = frame.spans.find((item) => item.row === row && item.startColumn === startColumn);
  if (span === undefined) throw new Error(`no span at ${row},${startColumn}`);
  return span;
}

function styleAt(frame: SytuiCellFrame, row: number, startColumn: number) {
  const { styleId } = spanAt(frame, row, startColumn);
  const style = frame.styles.find((item) => item.id === styleId);
  if (style === undefined) throw new Error(`no style ${styleId}`);
  return style;
}

describe("public native border presentation", () => {
  it.each([20, 80, 120])("outlines a %i-column card with corners and edges", (columns) => {
    const rows = rowsOf(
      render(card(columns, { border: "white", borderWidth: 1 }, "content"), columns),
    );

    expect(rows[0]).toBe(`┌${"─".repeat(columns - 2)}┐`);
    expect(rows[ROWS - 1]).toBe(`└${"─".repeat(columns - 2)}┘`);
    expect(rows[1]).toBe(`│content${" ".repeat(columns - 9)}│`);
    for (const middle of rows.slice(1, ROWS - 1)) {
      expect(middle.startsWith("│")).toBe(true);
      expect(middle.endsWith("│")).toBe(true);
    }
  });

  it("paints the outline with the authored color and attributes the whole outlined box to the card", () => {
    const frame = render(card(20, { border: "white", borderWidth: 1 }, "content"), 20);

    expect(spanAt(frame, 0, 0)).toMatchObject({ text: "┌", hitOwner: "1" });
    expect(styleAt(frame, 0, 0)).toMatchObject({ foreground: "white", background: "blue" });
    expect(spanAt(frame, 1, 1)).toMatchObject({ text: "c", hitOwner: "1" });
  });

  it("clips overlong content inside the outline instead of over the right edge", () => {
    const rows = rowsOf(render(card(20, { border: "white", borderWidth: 1 }, "x".repeat(60)), 20));

    expect(rows[1]).toBe(`│${"x".repeat(18)}│`);
  });

  it("keeps the inset but draws no outline when only a width is authored", () => {
    const frame = render(card(20, { borderWidth: 1 }, "content"), 20);
    const rows = rowsOf(frame);

    expect(rows[0]?.trim()).toBe("");
    expect(rows[1]).toBe(` content${" ".repeat(12)}`);
    expect(frame.spans.some((span) => /[┌┐└┘─│]/u.test(span.text))).toBe(false);
  });

  it("lets the explicit style color win over a class color", () => {
    const frame = render(
      card(20, { border: "red", borderWidth: 1 }, "content", "border-white"),
      20,
    );

    expect(styleAt(frame, 0, 0).foreground).toBe("red");
  });

  it("drops an unsupported border line style token and keeps the authored inset", () => {
    const frame = render(card(20, { borderWidth: 1 }, "content", "border-solid"), 20);

    expect(rowsOf(frame)[1]).toBe(` content${" ".repeat(12)}`);
    expect(frame.spans.some((span) => /[┌┐└┘─│]/u.test(span.text))).toBe(false);
  });
});
