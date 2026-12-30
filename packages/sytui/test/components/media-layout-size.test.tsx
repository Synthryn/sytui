import { createElement as h } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Canvas } from "../../src/components/canvas/index.ts";
import { Image, type MediaSource } from "../../src/components/image/index.ts";
import type { LayoutEvent } from "../../src/components/shared/events.ts";
import { PNG } from "./media-support.ts";
import { mount, unmountAll } from "./support.ts";

const source: MediaSource = { data: PNG, mimeType: "image/png", width: 8, height: 4 };

describe("Image and Canvas without their own size", () => {
  afterEach(unmountAll);

  it("draw in the box the layout gives them", async () => {
    const sized = vi.fn<(event: LayoutEvent) => void>();
    const view = await mount(
      h(
        "div",
        { className: "flex flex-col" },
        h(Image, { alt: "Picture", source, fit: "fill", className: "h-[2lh]" }),
        h(Canvas, {
          alt: "Box",
          className: "h-[2lh]",
          onLayoutChange: sized,
          shapes: [
            {
              fill: { red: 255, green: 0, blue: 0, alpha: 255 },
              path: [["M", 0, 0], ["L", 800, 0], ["L", 800, 800], ["L", 0, 800], ["Z"]],
            },
          ],
        }),
      ),
      { columns: 20, rows: 8, painted: true },
    );
    // Each fills the 20 columns of its container, two rows high.
    expect(view.cellAt(0, 19).background).not.toEqual(view.cellAt(5, 19).background);
    expect(view.cellAt(3, 19)).not.toEqual(view.cellAt(5, 19));
    expect(sized.mock.lastCall?.[0].contentRect).toMatchObject({ width: 20, height: 2 });
  });
});
