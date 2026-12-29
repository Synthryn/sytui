import { createElement as h } from "react";
import { describe, expect, it } from "vitest";
import { Canvas } from "../../src/components/index.ts";
import doc from "../../../../showcase/src/docs/canvas/canvas.doc.tsx";
import { defineLeafCells } from "./matrix.ts";
import { textInBox, withProp } from "./media-support.ts";
import type { DirectHandle } from "../../src/react/index.ts";
import { mount } from "./support.ts";

const shapes = [{ path: "M 4 4 L 124 4 L 124 40 L 4 40 Z", fill: "#00ff00" }];

describe("Canvas", () => {
  defineLeafCells({
    doc,
    docFile: new URL("../../../../showcase/src/docs/canvas/canvas.doc.tsx", import.meta.url)
      .pathname,
    element: h(Canvas, { width: 16, height: 3, alt: "Box", shapes, cellFallback: "FALLCANVAS" }),
    text: "FALLCANVAS",
    token: null,
  });

  it("retains the encoded shapes and the box as native properties", async () => {
    await mount(h(Canvas, { width: 16, height: 3, alt: "Box", shapes }));
    const canvas = withProp("canvas.paths");
    expect(canvas.kind).toBe("view");
    expect(canvas.props["canvas.paths"]).toBeInstanceOf(Uint8Array);
    expect(canvas.props["canvas.alt"]).toBe("Box");
    expect(canvas.props.style).toMatchObject({ width: "16ch", height: "3ch" });
  });

  it("draws the author fallback on the cell route, or the shapes as blocks", async () => {
    const authored = await mount(
      h(Canvas, {
        width: 16,
        height: 3,
        alt: "Box",
        shapes,
        cellFallback: h("text", null, "FALLCANVAS"),
      }),
    );
    expect(authored.frame()).toContain("FALLCANVAS");
    authored.getByRole("region", { name: "Box" });
    await authored.unmount();
    const plain = await mount(h(Canvas, { width: 16, height: 3, alt: "Box", shapes }));
    // The square starts half a cell in, so its left edge inks the right half of a cell.
    expect(plain.frame()).toContain("▐");
  });

  it("rejects an empty name and a box outside 1 to 512 cells", () => {
    expect(() => Canvas({ width: 1, height: 1, alt: " ", shapes })).toThrow("alt");
    expect(() => Canvas({ width: 0, height: 1, alt: "x", shapes })).toThrow("width");
    expect(() => Canvas({ width: 1, height: 513, alt: "x", shapes })).toThrow("height");
  });

  it("centres a text fallback in its box on both axes", async () => {
    const box: { current: DirectHandle | null } = { current: null };
    const view = await mount(
      h(Canvas, {
        width: 16,
        height: 3,
        alt: "Box",
        shapes,
        cellFallback: "MID",
        ref: (next: DirectHandle | null) => {
          box.current = next;
        },
      }),
      { columns: 40, rows: 12 },
    );
    const at = textInBox(view, box, "MID");
    expect(at.row).toBe(1);
    expect(at.column).toBe(Math.round((at.width - 3) / 2));
  });
});
