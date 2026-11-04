import { describe, expect, it } from "vitest";
import { Markdown } from "@sytui/ui";

import { projectSytuiCellFrame } from "../src/index.ts";

describe("public CellFrame projection of wrapped Markdown", () => {
  it("wraps a paragraph at word boundaries through the native Rust wrap provider", async () => {
    const frame = await projectSytuiCellFrame(Markdown({ source: "alpha beta gamma delta" }), {
      viewport: { columns: 11, rows: 4 },
    });

    const rowTexts = (row: number): string =>
      frame.spans
        .filter((span) => span.row === row)
        .map((span) => span.text)
        .join("");
    // Words are never split across rows; the space after "beta" still fits the 11 columns.
    expect([0, 1, 2].map(rowTexts)).toEqual(["alpha beta ", "gamma delta", ""]);
  });
});
