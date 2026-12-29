import { at } from "../../src/runtime/indexed.ts";
import { createElement as h, type ReactElement } from "react";
import type { DirectHandle } from "../../src/react/index.ts";
import { afterEach, describe, expect, it } from "vitest";
import { Label } from "../../src/components/label/label.ts";
import {
  Slider,
  SliderOutput,
  SliderThumb,
  SliderTrack,
  type SliderProps,
} from "../../src/components/slider/index.ts";
import doc from "../../../../showcase/src/docs/slider/slider.doc.tsx";
import { getFocused } from "../../src/direct-focus.ts";
import { defineLeafCells } from "./matrix.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

interface Track {
  handle: DirectHandle | null;
}

const slider = (props: SliderProps = {}, track?: Track, trackClass?: string): ReactElement =>
  h(
    Slider,
    { "aria-label": "Volume", ...props },
    h(
      SliderTrack,
      {
        ...(trackClass === undefined ? {} : { className: trackClass }),
        ref: (node: DirectHandle | null) => {
          if (track !== undefined) track.handle = node;
        },
      },
      h(SliderThumb),
    ),
  );

const thumbNodes = (view: Mounted) =>
  view.accessibility().nodes.filter((node) => node.role === "slider");

const value = (view: Mounted, index = 0): string | null => thumbNodes(view)[index]?.value ?? null;

/** The column of every thumb glyph in the painted frame. */
const thumbColumns = (view: Mounted): number[] =>
  view
    .frame()
    .split("\n")
    .flatMap((line) => [...line.matchAll(/[█▏▎▍▌▋▊▉]/gu)].map((match) => match.index));

function placed(track: Track): { column: number; row: number; width: number; height: number } {
  const rect = track.handle?.getRect();
  if (rect === null || rect === undefined) throw new Error("track has no placement");
  return rect;
}

async function open(
  props: SliderProps = {},
  columns = 40,
  trackClass?: string,
): Promise<{
  view: Mounted;
  rect: () => { column: number; row: number; width: number; height: number };
}> {
  const track: Track = { handle: null };
  const view = await mount(slider(props, track, trackClass), { columns, rows: 16 });
  return {
    view,
    rect: () => placed(track),
  };
}

describe("Slider", () => {
  afterEach(unmountAll);

  defineLeafCells({
    doc,
    docFile: new URL("../../../../showcase/src/docs/slider/slider.doc.tsx", import.meta.url)
      .pathname,
    element: slider({ defaultValue: 0 }),
    text: "█",
    token: "foreground",
    long: h(
      Slider,
      { defaultValue: 0 },
      h(Label, null, "v".repeat(500)),
      h(SliderOutput),
      h(SliderTrack, null, h(SliderThumb)),
    ),
  });

  it("is a slider named by its Label whose value is the formatted text", async () => {
    const view = await mount(
      h(
        Slider,
        {
          defaultValue: 0.25,
          minValue: 0,
          maxValue: 1,
          step: 0.05,
          formatOptions: { style: "percent" },
        },
        h(Label, null, "Opacity"),
        h(SliderOutput),
        h(SliderTrack, null, h(SliderThumb)),
      ),
    );
    view.getByRole("slider", { name: "Opacity" });
    view.getByRole("group", { name: "Opacity" });
    expect(value(view)).toBe("25%");
    expect(view.queryByText("25%")).not.toBeNull();
  });

  it("formats with the locale", async () => {
    const view = await mount(
      slider({ defaultValue: 1234.5, minValue: 0, maxValue: 5000, step: 0.5, locale: "de-DE" }),
    );
    expect(value(view)).toBe("1.234,5");
  });

  it("moves with Arrow, Page, Home and End keys and ends the change once per key", async () => {
    const changes: unknown[] = [];
    const ends: unknown[] = [];
    const { view } = await open({
      defaultValue: 50,
      step: 5,
      onChange: (next) => changes.push(next),
      onChangeEnd: (next) => ends.push(next),
    });
    await view.user.keyboard("{Tab}");
    expect(getFocused()).not.toBeNull();
    await view.user.keyboard("{ArrowRight}");
    expect(value(view)).toBe("55");
    await view.user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(value(view)).toBe("45");
    await view.user.keyboard("{ArrowUp}");
    expect(value(view)).toBe("50");
    await view.user.keyboard("{ArrowDown}");
    expect(value(view)).toBe("45");
    await view.user.keyboard("{PageUp}");
    expect(value(view)).toBe("55");
    await view.user.keyboard("{PageDown}{PageDown}");
    expect(value(view)).toBe("35");
    await view.user.keyboard("{End}");
    expect(value(view)).toBe("100");
    await view.user.keyboard("{ArrowRight}");
    expect(value(view)).toBe("100");
    await view.user.keyboard("{Home}");
    expect(value(view)).toBe("0");
    expect(changes.at(-1)).toBe(0);
    // A key at the end of the range still ends its change.
    expect(ends).toEqual([55, 50, 45, 50, 45, 55, 45, 35, 100, 100, 0]);
  });

  it("Shift+Arrow moves by a page and still ends the change once per key", async () => {
    const ends: unknown[] = [];
    const { view } = await open({
      defaultValue: 50,
      step: 5,
      onChangeEnd: (next) => ends.push(next),
    });
    await view.user.keyboard("{Tab}");
    await view.user.keyboard("{Shift>}{ArrowRight}{/Shift}");
    expect(value(view)).toBe("60");
    await view.user.keyboard("{Shift>}{ArrowDown}{/Shift}");
    expect(value(view)).toBe("50");
    await view.user.keyboard("{Shift>}{ArrowLeft}{ArrowLeft}{/Shift}");
    expect(value(view)).toBe("30");
    await view.user.keyboard("{Shift>}{ArrowUp}{/Shift}{ArrowUp}");
    expect(value(view)).toBe("45");
    expect(ends).toEqual([60, 50, 40, 30, 40, 45]);
  });

  it("a vertical slider runs bottom-up: ArrowUp raises and a press low on the track is low", async () => {
    const { view, rect } = await open({ defaultValue: 50, orientation: "vertical" });
    view.getByRole("slider", { name: "Volume", orientation: "vertical" });
    view.getByRole("group", { name: "Volume" });
    await view.user.keyboard("{Tab}{ArrowUp}");
    expect(value(view)).toBe("51");
    const { column, row, height } = rect();
    await view.user.pointer({ column, row: row + height - 1, action: "down" });
    await view.user.pointer({ column, row: row + height - 1, action: "up" });
    expect(value(view)).toBe("0");
    await view.user.pointer({ column, row, action: "down" });
    await view.user.pointer({ column, row, action: "up" });
    expect(value(view)).toBe("100");
    const half = row + Math.round((height - 1) / 2);
    await view.user.pointer({ column, row: half, action: "down" });
    expect(Number(value(view))).toBeGreaterThanOrEqual(40);
    expect(Number(value(view))).toBeLessThanOrEqual(60);
    await view.user.pointer({ column, row: half, action: "up" });
  });

  describe.each([10, 150])("at %i columns", (columns) => {
    it("places the thumb on the first and last cell and reads presses by cell", async () => {
      const changes: unknown[] = [];
      const { view, rect } = await open(
        { defaultValue: 0, onChange: (next) => changes.push(next) },
        columns,
      );
      const { column, row, width } = rect();
      expect(width).toBe(columns);
      expect(thumbColumns(view)).toEqual([0]);
      await view.user.pointer({ column: column + width - 1, row, action: "down" });
      await view.user.pointer({ column: column + width - 1, row, action: "up" });
      expect(value(view)).toBe("100");
      expect(thumbColumns(view)).toEqual([width - 1]);
      await view.user.pointer({ column, row, action: "down" });
      await view.user.pointer({ column, row, action: "up" });
      expect(value(view)).toBe("0");
      expect(thumbColumns(view)).toEqual([0]);
      const middle = Math.floor((width - 1) / 2);
      await view.user.pointer({ column: middle, row, action: "down" });
      await view.user.pointer({ column: middle, row, action: "up" });
      expect(Number(value(view))).toBe(Math.round((middle / (width - 1)) * 100));
      // A hundred values over 150 cells: the thumb lands within a cell of the press,
      // and between two columns it takes both.
      expect(thumbColumns(view).length).toBeLessThanOrEqual(2);
      expect(Math.abs(at(thumbColumns(view), 0) - middle)).toBeLessThanOrEqual(1);
      expect(changes).toEqual([100, 0, Math.round((middle / (width - 1)) * 100)]);
    });

    it("drags with the pointer, follows it outside the track and ends once on release there", async () => {
      const changes: unknown[] = [];
      const ends: unknown[] = [];
      const { view, rect } = await open(
        {
          defaultValue: 50,
          onChange: (next) => changes.push(next),
          onChangeEnd: (next) => ends.push(next),
        },
        columns,
      );
      const { column, row, width } = rect();
      const start = Math.round(0.5 * (width - 1));
      await view.user.pointer({ column: start, row, action: "down" });
      // Grabbing the thumb where it is does not move it.
      expect(changes).toEqual([]);
      await view.user.pointer({ column: width - 1, row: row + 5, action: "move" });
      expect(value(view)).toBe("100");
      await view.user.pointer({ column, row: row + 9, action: "move" });
      expect(value(view)).toBe("0");
      await view.user.pointer({ column: Math.min(width - 1, 3), row: row + 9, action: "up" });
      expect(ends).toHaveLength(1);
      const after = value(view);
      await view.user.pointer({ column: width - 1, row, action: "move" });
      expect(value(view)).toBe(after);
      expect(ends).toHaveLength(1);
      expect(new Set(changes).size).toBe(changes.length);
    });
  });

  it("clamps a drag past either end of a track narrower than the terminal", async () => {
    const { view, rect } = await open({ defaultValue: 50 }, 100, "w-[400px] h-[16px] bg-muted");
    const { column, row, width } = rect();
    expect(width).toBe(50);
    await view.user.pointer({ column: column + 10, row, action: "down" });
    await view.user.pointer({ column: 99, row, action: "move" });
    expect(value(view)).toBe("100");
    await view.user.pointer({ column: 0, row: row + 3, action: "move" });
    expect(value(view)).toBe("0");
    await view.user.pointer({ column: 99, row, action: "up" });
    expect(value(view)).toBe("100");
  });

  it("emits one change per distinct value across 200 rapid pointer moves", async () => {
    const changes: unknown[] = [];
    const { view, rect } = await open(
      { defaultValue: 0, onChange: (next) => changes.push(next) },
      40,
    );
    const { row, width } = rect();
    await view.user.pointer({ column: 0, row, action: "down" });
    // 40 cells, five moves on each: a value is reported once, not once per move.
    for (let move = 0; move < 200; move += 1) {
      await view.user.pointer({ column: Math.floor(move / 5), row, action: "move" });
    }
    await view.user.pointer({ column: 39, row, action: "up" });
    expect(changes).toHaveLength(width - 1);
    expect(changes).toEqual([...changes].toSorted((left, right) => Number(left) - Number(right)));
    expect(new Set(changes).size).toBe(changes.length);
  });

  it("a range has a thumb per entry: the nearest one moves and thumbs never cross", async () => {
    const changes: unknown[] = [];
    const track: Track = { handle: null };
    const view = await mount(
      h(
        Slider,
        { defaultValue: [20, 80], "aria-label": "Price", onChange: (next) => changes.push(next) },
        h(
          SliderTrack,
          {
            ref: (node: DirectHandle | null) => {
              track.handle = node;
            },
          },
          h(SliderThumb, { index: 0, "aria-label": "Minimum" }),
          h(SliderThumb, { index: 1, "aria-label": "Maximum" }),
        ),
      ),
      { columns: 101, rows: 6 },
    );
    view.getByRole("slider", { name: "Minimum" });
    view.getByRole("slider", { name: "Maximum" });
    expect(thumbNodes(view).map((node) => node.value)).toEqual(["20", "80"]);
    const rect = placed(track);
    await view.user.pointer({ column: 70, row: rect.row, action: "down" });
    await view.user.pointer({ column: 70, row: rect.row, action: "up" });
    expect(thumbNodes(view).map((node) => node.value)).toEqual(["20", "70"]);
    await view.user.pointer({ column: 5, row: rect.row, action: "down" });
    await view.user.pointer({ column: 95, row: rect.row, action: "move" });
    expect(thumbNodes(view).map((node) => node.value)).toEqual(["70", "70"]);
    await view.user.pointer({ column: 95, row: rect.row, action: "up" });
    expect(changes.at(-1)).toEqual([70, 70]);
  });

  it("disabled: no keys, no drag, published as disabled", async () => {
    const changes: unknown[] = [];
    const { view, rect } = await open({
      defaultValue: 30,
      isDisabled: true,
      onChange: (n) => changes.push(n),
    });
    await view.user.keyboard("{Tab}{ArrowRight}{End}");
    const { column, row } = rect();
    await view.user.pointer({ column: column + 20, row, action: "down" });
    await view.user.pointer({ column: column + 20, row, action: "up" });
    expect(changes).toEqual([]);
    expect(thumbNodes(view)[0]).toMatchObject({ value: "30", state: { disabled: true } });
  });

  it("is controlled: the value prop is what shows", async () => {
    const changes: unknown[] = [];
    const { view } = await open({ value: 10, onChange: (next) => changes.push(next) });
    await view.user.keyboard("{Tab}{ArrowRight}");
    expect(changes).toEqual([11]);
    expect(value(view)).toBe("10");
    await view.rerender(slider({ value: 40 }));
    expect(value(view)).toBe("40");
  });

  it("className, style and children accept render-prop functions", async () => {
    const seen: string[] = [];
    const view = await mount(
      h(Slider, {
        "aria-label": "Volume",
        orientation: "vertical",
        className: (values) => (
          seen.push(`${values.orientation}/${values.isDisabled}`),
          "flex-col"
        ),
        style: () => ({}),
        children: () =>
          h(SliderTrack, null, h(SliderThumb, { className: () => "text-foreground" })),
      }),
      { columns: 20, rows: 12 },
    );
    expect(seen).toContain("vertical/false");
    expect(thumbNodes(view)).toHaveLength(1);
  });

  it("survives rapid keys and a 10-column terminal", async () => {
    const { view } = await open({ defaultValue: 0 }, 40);
    await view.user.keyboard("{Tab}");
    await view.user.keyboard("{ArrowRight}".repeat(60));
    expect(value(view)).toBe("60");
    await view.user.resize(10, 16);
    const widest = Math.max(
      ...view
        .frame()
        .split("\n")
        .map((line) => line.length),
    );
    expect(widest).toBeLessThanOrEqual(10);
    expect(thumbColumns(view).length).toBeGreaterThan(0);
    expect(thumbColumns(view).length).toBeLessThanOrEqual(2);
  });

  it("moves the thumb to a press on the cell beside the one it is drawn on", async () => {
    const { view, rect } = await open({ defaultValue: 31 }, 30);
    const { column, row } = rect();
    // 31% of 29 columns is 8.99: the thumb is drawn on column 9 alone.
    await view.user.pointer({ column: column + 8, row, action: "down" });
    await view.user.pointer({ column: column + 8, row, action: "up" });
    expect(value(view)).toBe("28");
  });

  it("keeps an inline style on a thumb between columns", async () => {
    const view = await mount(
      h(
        Slider,
        { "aria-label": "Volume", defaultValue: 1 },
        h(SliderTrack, null, h(SliderThumb, { style: { color: "#ff0000" } })),
      ),
      { columns: 21, rows: 4, painted: true },
    );
    expect(view.cell("█").foreground).toBe(196);
  });

  it("moves the thumb by an eighth of a cell for a step smaller than a column", async () => {
    const { view } = await open({ defaultValue: 0 }, 21);
    await view.user.keyboard("{Tab}{ArrowRight}");
    expect(value(view)).toBe("1");
    // 1% of twenty columns of travel is a fifth of a cell: two eighths, over two cells.
    expect(view.frame()).toContain("▎▎");
  });
});
