import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Slider, SliderThumb, SliderTrack } from "../../src/components/slider/index.ts";
import { mount, unmountAll } from "./support.ts";

function thumbAt(frame: string): { row: number; column: number } {
  const rows = frame.split("\n").map((line, row) => ({ row, column: line.indexOf("█") }));
  const found = rows.find((at) => at.column >= 0);
  if (found === undefined) throw new Error("no thumb painted");
  return found;
}

describe("Slider thumb paint", () => {
  afterEach(unmountAll);

  it("keeps the thumb apart from the filled bar while it is hovered, pressed and dragged", async () => {
    const view = await mount(
      h(
        Slider,
        // One value per column of travel, so the thumb always stands on a whole column.
        { "aria-label": "Volume", defaultValue: 29, maxValue: 29 },
        h(SliderTrack, null, h(SliderThumb)),
      ),
      { columns: 30, rows: 6, painted: true },
    );
    const thumb = thumbAt(view.frame());
    const bar = () => view.cellAt(thumb.row, thumb.column - 1).background;
    const thumbFg = () => view.cellAt(thumb.row, thumb.column).foreground;
    expect(thumbFg()).not.toEqual(bar());
    const rest = thumbFg();
    await view.user.pointer({ column: thumb.column, row: thumb.row, action: "move" });
    expect(thumbFg(), "hovered").not.toEqual(rest);
    expect(thumbFg(), "hovered").not.toEqual(bar());
    await view.user.pointer({ column: thumb.column, row: thumb.row, action: "down" });
    expect(thumbFg(), "dragging").not.toEqual(bar());
    await view.user.pointer({ column: thumb.column - 5, row: thumb.row, action: "move" });
    const moved = thumbAt(view.frame()).column;
    expect(moved).toBeLessThan(thumb.column);
    expect(view.cellAt(thumb.row, moved).foreground, "dragging").not.toEqual(
      view.cellAt(thumb.row, moved - 1).background,
    );
    await view.user.pointer({ column: moved, row: thumb.row, action: "up" });
  });
});
