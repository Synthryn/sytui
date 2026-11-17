import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { ColorArea } from "../../src/components/color-area/index.ts";
import doc_area from "../../src/components/color-area/color-area.doc.tsx";
import { ColorField } from "../../src/components/color-field/index.ts";
import doc_field from "../../src/components/color-field/color-field.doc.tsx";
import { ColorPicker } from "../../src/components/color-picker/index.ts";
import doc_picker from "../../src/components/color-picker/color-picker.doc.tsx";
import { ColorSlider } from "../../src/components/color-slider/index.ts";
import doc_slider from "../../src/components/color-slider/color-slider.doc.tsx";
import { ColorSwatch } from "../../src/components/color-swatch/index.ts";
import doc_swatch from "../../src/components/color-swatch/color-swatch.doc.tsx";
import {
  ColorSwatchPicker,
  ColorSwatchPickerItem,
} from "../../src/components/color-swatch-picker/index.ts";
import doc_swatch_picker from "../../src/components/color-swatch-picker/color-swatch-picker.doc.tsx";
import { ColorThumb } from "../../src/components/color-thumb/index.ts";
import { ColorWheel, ColorWheelTrack } from "../../src/components/color-wheel/index.ts";
import doc_wheel from "../../src/components/color-wheel/color-wheel.doc.tsx";
import { Label } from "../../src/components/label/label.ts";
import {
  atFraction,
  channelStops,
  parseColor,
  type Color,
  type ColorChannel,
} from "../../src/components/shared/color.ts";
import { I18nProvider } from "../../src/components/shared/i18n.ts";
import { SliderOutput, SliderTrack } from "../../src/components/slider/index.ts";
import { Input } from "../../src/components/text-field/input.ts";
import { instanceOfHandle, type DirectHandle } from "../../src/react/index.ts";
import { getFocused } from "../../src/direct-focus.ts";
import { focusedText, mountList } from "./list-support.ts";
import { defineLeafCells } from "./matrix.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const docFile = (name: string): string =>
  new URL(`../../src/components/${name}/${name}.doc.tsx`, import.meta.url).pathname;

const rtl = (child: ReactElement): ReactElement => h(I18nProvider, { locale: "ar" }, child);

const node = (view: Mounted, role: string) => {
  const found = view.accessibility().nodes.find((entry) => entry.role === role);
  if (found === undefined) throw new Error(`no ${role}`);
  return found;
};

/** What a screen reader hears from the thumb. */
const spoken = (view: Mounted): string | null => node(view, "slider").value ?? null;

/** Whether the thumb's value text starts with hue `degrees` as the Arabic locale writes it. */
const heard = (view: Mounted, degrees: number): boolean =>
  spoken(view)?.startsWith(
    parseColor("hsl(0, 100%, 50%)")
      .withChannelValue("hue", degrees)
      .formatChannelValue("hue", "ar"),
  ) ?? false;

/** The aria-label of the focused element. */
const focusedName = (): unknown => {
  const focused = getFocused();
  return focused === null ? undefined : instanceOfHandle(focused)?.props["aria-label"];
};

const clear = "{Backspace}".repeat(12);

/** The channel of the colour a component last reported, rounded. */
const lastChannel = (changes: Color[], channel: ColorChannel): number =>
  Math.round(changes.at(-1)?.getChannelValue(channel) ?? Number.NaN);

/** The first thumb glyph in the top row of a painted frame. */
function thumbColumn(view: Mounted, columns: number): number {
  const [found] = thumbAt(view, 0, columns);
  if (found === undefined) throw new Error("no thumb painted");
  return found;
}

function rectOf(handle: DirectHandle | null): { column: number; row: number; height: number } {
  const rect = handle?.getRect();
  if (rect === null || rect === undefined) throw new Error("track has no placement");
  return rect;
}

const colorName = (hex: string, locale: string): string => parseColor(hex).getColorName(locale);

const tooBright = (color: Color | null): string | null => (color === null ? null : "Too bright");

const widest = (view: Mounted): number =>
  Math.max(
    ...view
      .frame()
      .split("\n")
      .map((line) => line.length),
  );

/** The columns of the thumb glyph (the focus ring variant included) in row `row`. */
const thumbAt = (view: Mounted, row: number, columns: number, glyphs = "◆◈█"): number[] =>
  Array.from({ length: columns }, (_, column) => column).filter((column) =>
    glyphs.includes(view.cellAt(row, column).text),
  );

/** The distinct backgrounds of cells `from` to `to` (inclusive) of row `row`. */
const fills = (view: Mounted, row: number, from: number, to: number): Set<unknown> =>
  new Set(
    Array.from({ length: to - from + 1 }, (_, index) => view.cellAt(row, from + index).background),
  );

const PAINTED = { painted: true } as const;

describe("ColorSwatch", () => {
  afterEach(unmountAll);

  defineLeafCells({
    doc: doc_swatch,
    docFile: docFile("color-swatch"),
    element: h(ColorSwatch, { color: "#e5484d", children: "S" }),
    text: "S",
    token: null,
  });

  it("is an image named by the colour whose two cells are filled with it", async () => {
    const view = await mount(h(ColorSwatch, { color: "#e5484d" }), {
      columns: 10,
      rows: 4,
      ...PAINTED,
    });
    expect(node(view, "group")).toMatchObject({ name: "vibrant red" });
    const first = view.cellAt(0, 0);
    expect(first.background).not.toBeNull();
    expect(view.cellAt(0, 1).background).toEqual(first.background);
    expect(view.cellAt(0, 2).background).toBeNull();
    expect(view.cellAt(1, 0).background).toBeNull();
    await view.rerender(h(ColorSwatch, { color: "#3b82f6" }));
    expect(view.cellAt(0, 0).background).not.toEqual(first.background);
    expect(node(view, "group").name).not.toBe("vibrant red");
  });

  it("prefixes its aria-label to the name and names the colour in the locale", async () => {
    const view = await mount(
      h(ColorSwatch, { color: "#e5484d", "aria-label": "Accent", locale: "de-DE" }),
    );
    const german = parseColor("#e5484d").getColorName("de-DE");
    expect(german).not.toBe("vibrant red");
    expect(node(view, "group").name).toBe(`Accent, ${german}`);
  });

  it("reads black or white on the colour, and the colour is replaced by a style knowingly", async () => {
    const view = await mount(h(ColorSwatch, { color: "#ffffff", children: "A" }), {
      columns: 10,
      rows: 3,
      ...PAINTED,
    });
    const light = view.cell("A").foreground;
    await view.rerender(h(ColorSwatch, { color: "#000000", children: "A" }));
    expect(view.cell("A").foreground).not.toEqual(light);
    const black = view.cell("A").background;
    await view.rerender(
      h(ColorSwatch, { color: "#000000", children: "A", style: { backgroundColor: "#ffffff" } }),
    );
    expect(view.cell("A").background).not.toBeNull();
    expect(view.cell("A").background).not.toEqual(black);
  });

  it.each([10, 80])("renders whole at %i columns", async (columns) => {
    const view = await mount(h(ColorSwatch, { color: "#30a46c" }), {
      columns,
      rows: 3,
      ...PAINTED,
    });
    expect(view.cellAt(0, 1).background).not.toBeNull();
    expect(widest(view)).toBeLessThanOrEqual(columns);
  });

  it("is the same in a right-to-left locale", async () => {
    const view = await mount(rtl(h(ColorSwatch, { color: "#e5484d" })), {
      columns: 10,
      rows: 3,
      ...PAINTED,
    });
    expect(view.cellAt(0, 0).background).not.toBeNull();
    expect(view.cellAt(0, 1).background).not.toBeNull();
  });
});

const slider = (props: Record<string, unknown> = {}): ReactElement =>
  h(
    ColorSlider,
    { channel: "hue", defaultValue: "hsl(210, 100%, 50%)", ...props },
    h(SliderTrack, null, h(ColorThumb)),
  );

describe("ColorSlider", () => {
  afterEach(unmountAll);

  defineLeafCells({
    doc: doc_slider,
    docFile: docFile("color-slider"),
    element: slider(),
    text: "◆",
    token: null,
    long: h(
      ColorSlider,
      { channel: "hue", defaultValue: "#336699" },
      h(Label, null, "v".repeat(500)),
      h(SliderOutput),
      h(SliderTrack, null, h(ColorThumb)),
    ),
  });

  it("is a slider named by its channel whose value text is the channel and the colour name", async () => {
    const view = await mount(slider());
    expect(node(view, "slider")).toMatchObject({ name: "Hue" });
    expect(spoken(view)).toBe("210°, vibrant cyan blue");
    await view.unmount();
    const saturation = await mount(
      slider({ channel: "saturation", defaultValue: "hsl(210, 50%, 50%)" }),
    );
    expect(node(saturation, "slider").name).toBe("Saturation");
    expect(spoken(saturation)).toMatch(/^50%, /u);
  });

  it("converts a value that lacks the channel: hue on an RGB colour", async () => {
    const view = await mount(slider({ defaultValue: "#336699" }));
    expect(spoken(view)).toMatch(/^210°/u);
  });

  it("names the colour in the locale", async () => {
    const view = await mount(slider({ locale: "de-DE" }));
    expect(spoken(view)).toBe(`210°, ${parseColor("hsl(210, 100%, 50%)").getColorName("de-DE")}`);
  });

  it.each([10, 80])(
    "paints the track with a gradient and puts the thumb on the value at %i columns",
    async (columns) => {
      const view = await mount(slider({ defaultValue: "hsl(0, 100%, 50%)" }), {
        columns,
        rows: 3,
        ...PAINTED,
      });
      // A hue track runs through many colours; the thumb sits on the first cell at 0°.
      expect(fills(view, 0, 1, columns - 1).size).toBeGreaterThan(Math.min(columns - 2, 4));
      expect(thumbAt(view, 0, columns)).toEqual([0]);
      expect(widest(view)).toBeLessThanOrEqual(columns);
      await view.user.keyboard("{Tab}{End}");
      expect(thumbAt(view, 0, columns)).toEqual([columns - 1]);
    },
  );

  it("fills the thumb with the colour it picks", async () => {
    const view = await mount(slider({ defaultValue: "hsl(120, 100%, 50%)" }), {
      columns: 40,
      rows: 3,
      ...PAINTED,
    });
    const green = view.cellAt(0, thumbColumn(view, 40)).background;
    expect(green).not.toBeNull();
    await view.user.keyboard("{Tab}{Home}");
    expect(view.cellAt(0, 0).background).not.toEqual(green);
  });

  it("moves with Arrow, Page, Home and End; Shift makes an arrow a page; one end per key", async () => {
    const changes: Color[] = [];
    const ends: Color[] = [];
    const view = await mount(
      slider({
        defaultValue: "hsl(100, 100%, 50%)",
        onChange: (next: Color) => changes.push(next),
        onChangeEnd: (next: Color) => ends.push(next),
      }),
      { columns: 40, rows: 3 },
    );
    await view.user.keyboard("{Tab}");
    await view.user.keyboard("{ArrowRight}");
    expect(spoken(view)).toMatch(/^101°/u);
    await view.user.keyboard("{ArrowDown}");
    expect(spoken(view)).toMatch(/^100°/u);
    await view.user.keyboard("{ArrowUp}{ArrowLeft}{ArrowLeft}");
    expect(spoken(view)).toMatch(/^99°/u);
    await view.user.keyboard("{PageUp}");
    expect(spoken(view)).toMatch(/^114°/u);
    await view.user.keyboard("{Shift>}{ArrowRight}{/Shift}");
    expect(spoken(view)).toMatch(/^129°/u);
    await view.user.keyboard("{Shift>}{ArrowLeft}{ArrowDown}{/Shift}");
    expect(spoken(view)).toMatch(/^99°/u);
    await view.user.keyboard("{Home}");
    expect(spoken(view)).toMatch(/^0°/u);
    await view.user.keyboard("{End}");
    expect(spoken(view)).toMatch(/^360°/u);
    // Eleven keys, each one change and one end.
    expect(ends).toHaveLength(11);
    expect(changes).toHaveLength(11);
    expect(lastChannel(changes, "hue")).toBe(360);
  });

  it("presses and drags by cell", async () => {
    const changes: Color[] = [];
    const ends: Color[] = [];
    const view = await mount(
      slider({
        onChange: (next: Color) => changes.push(next),
        onChangeEnd: (next: Color) => ends.push(next),
      }),
      { columns: 40, rows: 3, ...PAINTED },
    );
    await view.user.pointer({ column: 0, row: 0, action: "down" });
    expect(spoken(view)).toMatch(/^0°/u);
    await view.user.pointer({ column: 20, row: 0, action: "move" });
    expect(spoken(view)).toMatch(/^18[0-9]°/u);
    await view.user.pointer({ column: 39, row: 2, action: "move" });
    expect(spoken(view)).toMatch(/^360°/u);
    expect(ends).toHaveLength(0);
    await view.user.pointer({ column: 39, row: 0, action: "up" });
    expect(ends).toHaveLength(1);
    expect(thumbAt(view, 0, 40, "◆◈")).toEqual([39]);
    expect(new Set(changes.map((color) => color.toString("hsla"))).size).toBe(changes.length);
  });

  it("a vertical slider runs from the bottom up", async () => {
    const track: { handle: DirectHandle | null } = { handle: null };
    const view = await mount(
      h(
        ColorSlider,
        { channel: "hue", orientation: "vertical", defaultValue: "hsl(0, 100%, 50%)" },
        h(
          SliderTrack,
          {
            className: "w-[8px] h-[160px]",
            ref: (handle: DirectHandle | null) => {
              track.handle = handle;
            },
          },
          h(ColorThumb),
        ),
      ),
      { columns: 6, rows: 12 },
    );
    await view.user.keyboard("{Tab}{ArrowUp}");
    expect(spoken(view)).toMatch(/^1°/u);
    const { column, row, height } = rectOf(track.handle);
    expect(height).toBe(10);
    await view.user.pointer({ column, row, action: "down" });
    await view.user.pointer({ column, row, action: "up" });
    expect(spoken(view)).toMatch(/^360°/u);
    await view.user.pointer({ column, row: row + height - 1, action: "down" });
    await view.user.pointer({ column, row: row + height - 1, action: "up" });
    expect(spoken(view)).toMatch(/^0°/u);
  });

  it("is controlled: the value prop is what shows, and the colour is reported", async () => {
    const changes: Color[] = [];
    const view = await mount(
      slider({ value: "hsl(10, 100%, 50%)", onChange: (next: Color) => changes.push(next) }),
      { columns: 40, rows: 3 },
    );
    await view.user.keyboard("{Tab}{ArrowRight}");
    expect(changes.map((color) => Math.round(color.getChannelValue("hue")))).toEqual([11]);
    expect(spoken(view)).toMatch(/^10°/u);
    await view.rerender(slider({ value: parseColor("hsl(200, 100%, 50%)") }));
    expect(spoken(view)).toMatch(/^200°/u);
  });

  it("disabled: no keys and no press", async () => {
    const changes: Color[] = [];
    const view = await mount(
      slider({ isDisabled: true, onChange: (next: Color) => changes.push(next) }),
      { columns: 40, rows: 3 },
    );
    await view.user.keyboard("{Tab}{ArrowRight}{End}");
    await view.user.pointer({ column: 5, row: 0, action: "down" });
    await view.user.pointer({ column: 5, row: 0, action: "up" });
    expect(changes).toEqual([]);
    expect(node(view, "slider").state).toMatchObject({ disabled: true });
  });

  it("is mirrored in a right-to-left locale: the track and the arrow keys", async () => {
    const left = await mount(slider({ defaultValue: "hsl(90, 100%, 50%)" }), {
      columns: 40,
      rows: 3,
      ...PAINTED,
    });
    const ltr = thumbColumn(left, 40);
    await left.unmount();
    const view = await mount(rtl(slider({ defaultValue: "hsl(90, 100%, 50%)" })), {
      columns: 40,
      rows: 3,
      ...PAINTED,
    });
    expect(thumbColumn(view, 40)).toBe(39 - ltr);
    await view.user.keyboard("{Tab}{ArrowLeft}");
    expect(heard(view, 91)).toBe(true);
    await view.user.keyboard("{ArrowRight}{ArrowRight}");
    expect(heard(view, 89)).toBe(true);
    await view.user.pointer({ column: 39, row: 0, action: "down" });
    await view.user.pointer({ column: 39, row: 0, action: "up" });
    expect(heard(view, 0)).toBe(true);
  });
});

const area = (props: Record<string, unknown> = {}): ReactElement =>
  h(
    ColorArea,
    {
      defaultValue: "hsb(210, 50%, 50%)",
      colorSpace: "hsb",
      xChannel: "saturation",
      yChannel: "brightness",
      ...props,
    },
    h(ColorThumb),
  );

describe("gradient stops", () => {
  it("are whole #rrggbb colours when a channel sits at a fraction of its range", () => {
    // Half of green's range is 127.5; the row of an RGB area sweeps red from there.
    const row = atFraction(parseColor("#336699"), "green", 0.5);

    expect(channelStops(row, "red")).toEqual([
      "#008099",
      "#408099",
      "#808099",
      "#BF8099",
      "#FF8099",
    ]);
  });
});

describe("ColorArea", () => {
  afterEach(unmountAll);

  defineLeafCells({
    doc: doc_area,
    docFile: docFile("color-area"),
    element: area(),
    text: "◆",
    token: null,
  });

  it("is a 2D slider naming both channels, the values and the colour", async () => {
    const view = await mount(area());
    expect(node(view, "slider")).toMatchObject({ name: "Saturation, Brightness" });
    expect(spoken(view)).toMatch(/^Saturation 50%, Brightness 50%, /u);
  });

  it.each([10, 80])("paints twelve gradient rows within %i columns", async (columns) => {
    const view = await mount(area(), { columns, rows: 14, ...PAINTED });
    // Brightness falls with the row: the bottom row is black, the top is not.
    expect(fills(view, 11, 0, Math.min(columns, 32) - 1).size).toBe(1);
    expect(fills(view, 0, 0, Math.min(columns, 32) - 1).size).toBeGreaterThan(1);
    expect(thumbAt(view, 5, columns).length + thumbAt(view, 6, columns).length).toBe(1);
    expect(widest(view)).toBeLessThanOrEqual(columns);
  });

  it("moves with Arrow keys per axis; Shift makes an arrow a page; one end per key", async () => {
    const changes: Color[] = [];
    const ends: Color[] = [];
    const view = await mount(
      area({
        onChange: (next: Color) => changes.push(next),
        onChangeEnd: (next: Color) => ends.push(next),
      }),
      { columns: 40, rows: 14 },
    );
    await view.user.keyboard("{Tab}{ArrowRight}");
    expect(spoken(view)).toMatch(/^Saturation 51%, Brightness 50%/u);
    await view.user.keyboard("{ArrowUp}");
    expect(spoken(view)).toMatch(/^Saturation 51%, Brightness 51%/u);
    await view.user.keyboard("{ArrowLeft}{ArrowDown}");
    expect(spoken(view)).toMatch(/^Saturation 50%, Brightness 50%/u);
    await view.user.keyboard("{Shift>}{ArrowRight}{/Shift}");
    expect(spoken(view)).toMatch(/^Saturation 60%, Brightness 50%/u);
    await view.user.keyboard("{Shift>}{ArrowDown}{/Shift}");
    expect(spoken(view)).toMatch(/^Saturation 60%, Brightness 40%/u);
    await view.user.keyboard("{PageUp}");
    expect(spoken(view)).toMatch(/^Saturation 60%, Brightness 50%/u);
    await view.user.keyboard("{End}");
    expect(spoken(view)).toMatch(/^Saturation 70%/u);
    await view.user.keyboard("{Home}{Home}");
    expect(spoken(view)).toMatch(/^Saturation 50%/u);
    expect(ends).toHaveLength(changes.length);
  });

  it("presses and drags: the corners are the extremes", async () => {
    const ends: Color[] = [];
    const view = await mount(area({ onChangeEnd: (next: Color) => ends.push(next) }), {
      columns: 40,
      rows: 14,
      ...PAINTED,
    });
    // 32 columns by 12 rows.
    await view.user.pointer({ column: 31, row: 0, action: "down" });
    expect(spoken(view)).toMatch(/^Saturation 100%, Brightness 100%/u);
    await view.user.pointer({ column: 0, row: 11, action: "move" });
    expect(spoken(view)).toMatch(/^Saturation 0%, Brightness 0%/u);
    await view.user.pointer({ column: 39, row: 13, action: "move" });
    expect(spoken(view)).toMatch(/^Saturation 100%, Brightness 0%/u);
    expect(ends).toHaveLength(0);
    await view.user.pointer({ column: 39, row: 13, action: "up" });
    expect(ends).toHaveLength(1);
    expect(view.cellAt(11, 31).text).toBe("◆");
  });

  it("is controlled and disabled", async () => {
    const changes: Color[] = [];
    const view = await mount(
      area({ value: "hsb(210, 50%, 50%)", onChange: (next: Color) => changes.push(next) }),
      { columns: 40, rows: 14 },
    );
    await view.user.keyboard("{Tab}{ArrowRight}");
    expect(changes).toHaveLength(1);
    expect(spoken(view)).toMatch(/^Saturation 50%/u);
    await view.rerender(area({ value: "hsb(210, 80%, 50%)", isDisabled: true }));
    expect(spoken(view)).toMatch(/^Saturation 80%/u);
    await view.user.keyboard("{ArrowRight}");
    expect(changes).toHaveLength(1);
  });

  it("mirrors the horizontal axis and its keys in a right-to-left locale", async () => {
    const changes: Color[] = [];
    const view = await mount(
      rtl(
        area({
          defaultValue: "hsb(210, 100%, 100%)",
          onChange: (next: Color) => changes.push(next),
        }),
      ),
      { columns: 40, rows: 14, ...PAINTED },
    );
    // Full saturation is the left edge, and ArrowLeft raises it.
    expect(thumbAt(view, 0, 40)).toEqual([0]);
    await view.user.keyboard("{Tab}{ArrowRight}");
    expect(lastChannel(changes, "saturation")).toBe(99);
    await view.user.keyboard("{ArrowLeft}");
    expect(lastChannel(changes, "saturation")).toBe(100);
    await view.user.pointer({ column: 31, row: 0, action: "down" });
    await view.user.pointer({ column: 31, row: 0, action: "up" });
    expect(changes.at(-1)?.getChannelValue("saturation")).toBe(0);
  });
});

const wheel = (props: Record<string, unknown> = {}): ReactElement =>
  h(ColorWheel, { defaultValue: "hsl(0, 100%, 50%)", ...props }, h(ColorWheelTrack), h(ColorThumb));

describe("ColorWheel", () => {
  afterEach(unmountAll);

  defineLeafCells({
    doc: doc_wheel,
    docFile: docFile("color-wheel"),
    element: wheel(),
    text: "◆",
    token: null,
  });

  it("is a slider of the hue with the hue and its name as value text", async () => {
    const view = await mount(wheel({ defaultValue: "hsl(210, 100%, 50%)" }));
    expect(node(view, "slider")).toMatchObject({ name: "Hue" });
    expect(spoken(view)).toBe("210°, cyan blue");
  });

  it.each([40, 80])("paints a ring of 24 by 12 cells at %i columns", async (columns) => {
    const view = await mount(wheel(), { columns, rows: 14, ...PAINTED });
    const painted = (row: number): number =>
      Array.from({ length: 24 }, (_, column) => view.cellAt(row, column)).filter(
        (cell) => cell.background !== null,
      ).length;
    // The ring is empty at its centre and a ring band at the top and the middle.
    expect(view.cellAt(5, 12).background).toBeNull();
    expect(view.cellAt(6, 12).background).toBeNull();
    expect(painted(0)).toBeGreaterThan(2);
    expect(painted(6)).toBeLessThan(painted(1) + 12);
    expect(view.cellAt(6, 21).background).not.toBeNull();
    expect(view.cellAt(0, 0).background).toBeNull();
    // 0° is on the right of the ring, in the cell the thumb sits in.
    expect(thumbAt(view, 6, 24).length + thumbAt(view, 5, 24).length).toBe(1);
    expect(widest(view)).toBeLessThanOrEqual(columns);
  });

  it("moves with Arrow, Page, Home and End; Shift makes an arrow a page; one end per key", async () => {
    const ends: Color[] = [];
    const view = await mount(
      wheel({
        defaultValue: "hsl(100, 100%, 50%)",
        onChangeEnd: (next: Color) => ends.push(next),
      }),
      { columns: 40, rows: 14 },
    );
    await view.user.keyboard("{Tab}{ArrowRight}");
    expect(spoken(view)).toMatch(/^101°/u);
    await view.user.keyboard("{ArrowDown}{ArrowLeft}");
    expect(spoken(view)).toMatch(/^99°/u);
    await view.user.keyboard("{ArrowUp}");
    expect(spoken(view)).toMatch(/^100°/u);
    await view.user.keyboard("{PageUp}");
    expect(spoken(view)).toMatch(/^120°/u);
    await view.user.keyboard("{Shift>}{ArrowRight}{/Shift}");
    expect(spoken(view)).toMatch(/^135°/u);
    await view.user.keyboard("{Shift>}{ArrowDown}{ArrowLeft}{/Shift}");
    expect(spoken(view)).toMatch(/^105°/u);
    await view.user.keyboard("{PageDown}");
    expect(spoken(view)).toMatch(/^90°/u);
    await view.user.keyboard("{Home}");
    expect(spoken(view)).toMatch(/^0°/u);
    await view.user.keyboard("{End}");
    expect(spoken(view)).toMatch(/^359°/u);
    expect(ends).toHaveLength(11);
  });

  it("a press on the ring picks the hue under the pointer, drags with it and ignores the hole", async () => {
    const ends: Color[] = [];
    const view = await mount(wheel({ onChangeEnd: (next: Color) => ends.push(next) }), {
      columns: 40,
      rows: 14,
      ...PAINTED,
    });
    // The ring spans columns 0 to 23 and rows 0 to 11; its centre is at (6, 12).
    await view.user.pointer({ column: 12, row: 6, action: "down" });
    expect(spoken(view)).toMatch(/^0°/u);
    await view.user.pointer({ column: 12, row: 6, action: "up" });
    expect(ends).toHaveLength(0);
    await view.user.pointer({ column: 22, row: 6, action: "down" });
    await view.user.pointer({ column: 22, row: 6, action: "up" });
    expect(spoken(view)).toMatch(/^(0|[1-9]|[1-9][0-9])°/u);
    await view.user.pointer({ column: 12, row: 11, action: "down" });
    expect(spoken(view)).toMatch(/^(8|9|10)[0-9]°/u);
    await view.user.pointer({ column: 0, row: 6, action: "move" });
    expect(spoken(view)).toMatch(/^(17|18)[0-9]°/u);
    await view.user.pointer({ column: 12, row: 0, action: "move" });
    expect(spoken(view)).toMatch(/^2[67][0-9]°/u);
    await view.user.pointer({ column: 12, row: 0, action: "up" });
    expect(ends).toHaveLength(2);
  });

  it("is controlled and disabled", async () => {
    const changes: Color[] = [];
    const view = await mount(
      wheel({ value: "hsl(30, 100%, 50%)", onChange: (next: Color) => changes.push(next) }),
      { columns: 40, rows: 14 },
    );
    await view.user.keyboard("{Tab}{ArrowRight}");
    expect(changes).toHaveLength(1);
    expect(spoken(view)).toMatch(/^30°/u);
    await view.rerender(wheel({ value: "hsl(60, 100%, 50%)", isDisabled: true }));
    expect(spoken(view)).toMatch(/^60°/u);
    await view.user.keyboard("{ArrowRight}");
    await view.user.pointer({ column: 22, row: 6, action: "down" });
    await view.user.pointer({ column: 22, row: 6, action: "up" });
    expect(changes).toHaveLength(1);
  });

  it("keeps its geometry and its keys in a right-to-left locale and names the hue in it", async () => {
    const view = await mount(rtl(wheel({ defaultValue: "hsl(100, 100%, 50%)", locale: "ar" })), {
      columns: 40,
      rows: 14,
      ...PAINTED,
    });
    // A ring is angular: no mirroring, ArrowRight still raises.
    expect(view.cellAt(0, 0).background).toBeNull();
    expect(view.cellAt(6, 21).background).not.toBeNull();
    await view.user.keyboard("{Tab}{ArrowRight}");
    expect(node(view, "slider").value).toContain(
      parseColor("hsl(101, 100%, 50%)").formatChannelValue("hue", "ar"),
    );
  });

  it("rejects radii that do not make a ring", async () => {
    await expect(mount(wheel({ innerRadius: 96, outerRadius: 96 }))).rejects.toThrow(
      /innerRadius/u,
    );
  });
});

const field = (props: Record<string, unknown> = {}): ReactElement =>
  h(ColorField, { "aria-label": "Accent", defaultValue: "#e5484d", ...props }, h(Input));

const input = (view: Mounted) => {
  const found = view
    .accessibility()
    .nodes.find((entry) => entry.role === "textbox" || entry.role === "spinbutton");
  if (found === undefined) throw new Error("no input");
  return found;
};

describe("ColorField", () => {
  afterEach(unmountAll);

  defineLeafCells({
    doc: doc_field,
    docFile: docFile("color-field"),
    element: field(),
    text: "#E5484D",
    token: "foreground",
    long: field({ defaultValue: "#e5484d", "aria-label": "v".repeat(500) }),
  });

  it("is a textbox named by its Label holding the hex colour", async () => {
    const view = await mount(
      h(ColorField, { defaultValue: "#e5484d" }, h(Label, null, "Accent"), h(Input)),
    );
    expect(input(view)).toMatchObject({ role: "textbox", name: "Accent", value: "#E5484D" });
  });

  it("commits typed hex on Enter and on blur, and reports null when emptied", async () => {
    const changes: (Color | null)[] = [];
    const view = await mount(
      h(
        "view",
        null,
        field({ onChange: (next: Color | null) => changes.push(next) }),
        h("text", null, "after"),
      ),
      { columns: 40, rows: 6 },
    );
    await view.user.keyboard("{Tab}");
    await view.user.keyboard(`${clear}#3b82f6{Enter}`);
    expect(changes.map((color) => color?.toString("hex").toLowerCase())).toEqual(["#3b82f6"]);
    expect(input(view).value).toBe("#3B82F6");
    await view.user.keyboard(`${clear}{Enter}`);
    expect(changes.at(-1)).toBeNull();
    expect(input(view).value).toBe("");
  });

  it("steps the colour with ArrowUp and ArrowDown", async () => {
    const changes: (Color | null)[] = [];
    const view = await mount(
      field({ defaultValue: "#000000", onChange: (next: Color | null) => changes.push(next) }),
      { columns: 40, rows: 4 },
    );
    await view.user.keyboard("{Tab}{ArrowUp}");
    expect(input(view).value).not.toBe("#000000");
    await view.user.keyboard("{ArrowDown}");
    expect(input(view).value).toBe("#000000");
  });

  it("with a channel it is a spinbutton: Arrow and Page step, Home and End jump", async () => {
    const view = await mount(
      field({ channel: "hue", defaultValue: "hsl(100, 100%, 50%)", "aria-label": "Hue" }),
      { columns: 40, rows: 4 },
    );
    expect(input(view)).toMatchObject({ role: "spinbutton" });
    expect(input(view).value).toBe("100°");
    await view.user.keyboard("{Tab}{ArrowUp}");
    expect(input(view).value).toBe("101°");
    await view.user.keyboard("{ArrowDown}{ArrowDown}");
    expect(input(view).value).toBe("99°");
    await view.user.keyboard("{PageUp}");
    expect(input(view).value).toBe("109°");
    await view.user.keyboard("{PageDown}");
    expect(input(view).value).toBe("99°");
    await view.user.keyboard("{Home}");
    expect(input(view).value).toBe("0°");
    await view.user.keyboard("{End}");
    expect(input(view).value).toBe("360°");
  });

  it("a channel field edits one channel and keeps the others", async () => {
    const changes: (Color | null)[] = [];
    const view = await mount(
      field({
        channel: "red",
        defaultValue: "#102030",
        onChange: (next: Color | null) => changes.push(next),
      }),
      { columns: 40, rows: 4 },
    );
    await view.user.keyboard(`{Tab}${clear}255{Enter}`);
    expect(changes.at(-1)?.toString("hex").toLowerCase()).toBe("#ff2030");
  });

  it("is invalid for text that is not a colour once it commits, and by validate", async () => {
    const view = await mount(field({ validate: tooBright }), { columns: 40, rows: 4 });
    await view.user.keyboard(`{Tab}${clear}#fff{Enter}`);
    expect(view.getByRole("textbox", { invalid: true })).toBeDefined();
  });

  it("is controlled: the value prop is what shows", async () => {
    const changes: (Color | null)[] = [];
    const view = await mount(
      field({ value: "#102030", onChange: (next: Color | null) => changes.push(next) }),
      { columns: 40, rows: 4 },
    );
    await view.user.keyboard("{Tab}{ArrowUp}");
    expect(changes).toHaveLength(1);
    expect(input(view).value).toBe("#102030");
    await view.rerender(field({ value: "#aabbcc" }));
    expect(input(view).value).toBe("#AABBCC");
  });

  it("read only and disabled do not edit", async () => {
    const changes: (Color | null)[] = [];
    const view = await mount(
      field({ isReadOnly: true, onChange: (next: Color | null) => changes.push(next) }),
      { columns: 40, rows: 4 },
    );
    await view.user.keyboard("{Tab}{ArrowUp}x");
    expect(input(view).value).toBe("#E5484D");
    await view.rerender(
      field({ isDisabled: true, onChange: (next: Color | null) => changes.push(next) }),
    );
    expect(input(view).state).toMatchObject({ disabled: true });
    expect(changes).toEqual([]);
  });

  it.each([10, 80])("fits %i columns", async (columns) => {
    const view = await mount(field(), { columns, rows: 4 });
    expect(widest(view)).toBeLessThanOrEqual(columns);
  });

  it("formats and parses a channel in the locale and keeps hex keys in a right-to-left locale", async () => {
    const view = await mount(
      rtl(field({ channel: "hue", defaultValue: "hsl(100, 100%, 50%)", locale: "ar" })),
      { columns: 40, rows: 4 },
    );
    expect(input(view).value).toBe(
      parseColor("hsl(100, 100%, 50%)").formatChannelValue("hue", "ar"),
    );
    await view.user.keyboard("{Tab}{ArrowUp}");
    expect(input(view).value).toBe(
      parseColor("hsl(101, 100%, 50%)").formatChannelValue("hue", "ar"),
    );
    await view.rerender(rtl(field()));
    expect(input(view).value).toBe("#E5484D");
  });
});

const palette = (props: Record<string, unknown> = {}): ReactElement =>
  h(
    ColorSwatchPicker,
    { "aria-label": "Accent", ...props },
    h(ColorSwatchPickerItem, { color: "#e5484d" }),
    h(ColorSwatchPickerItem, { color: "#30a46c" }),
    h(ColorSwatchPickerItem, { color: "#3b82f6" }),
  );

const options = (view: Mounted) =>
  view.accessibility().nodes.filter((entry) => entry.role === "option");

const pickedName = (view: Mounted): string | undefined =>
  options(view).find((entry) => entry.state.selected)?.name;

describe("ColorSwatchPicker", () => {
  afterEach(unmountAll);

  defineLeafCells({
    doc: doc_swatch_picker,
    docFile: docFile("color-swatch-picker"),
    element: palette({ defaultValue: "#30a46c" }),
    text: "●",
    token: null,
  });

  it("is a listbox of options named by their colours", async () => {
    const view = await mount(palette({ defaultValue: "#30a46c" }));
    expect(node(view, "listbox")).toMatchObject({ name: "Accent" });
    expect(options(view).map((entry) => entry.name)).toEqual([
      parseColor("#e5484d").getColorName("en-US"),
      parseColor("#30a46c").getColorName("en-US"),
      parseColor("#3b82f6").getColorName("en-US"),
    ]);
    expect(pickedName(view)).toBe(parseColor("#30a46c").getColorName("en-US"));
  });

  it("fills each swatch and draws a dot on the picked one", async () => {
    const view = await mount(palette({ defaultValue: "#30a46c" }), {
      columns: 10,
      rows: 3,
      ...PAINTED,
    });
    // Three two-cell swatches, each with a cell of focus ring room on both sides.
    expect(view.cellAt(0, 0).background).toBeNull();
    expect(view.cellAt(0, 1).background).not.toBeNull();
    expect(view.cellAt(0, 3).background).toBeNull();
    expect(view.cellAt(0, 5).background).not.toBeNull();
    expect(view.cellAt(0, 5).background).not.toEqual(view.cellAt(0, 1).background);
    expect(view.cellAt(0, 5).text.concat(view.cellAt(0, 6).text)).toContain("●");
    expect(view.cellAt(0, 1).text.concat(view.cellAt(0, 2).text)).not.toContain("●");
  });

  it("picks by press and reports the swatch's colour", async () => {
    const changes: Color[] = [];
    const view = await mount(palette({ onChange: (next: Color) => changes.push(next) }), {
      columns: 20,
      rows: 3,
    });
    expect(pickedName(view)).toBeUndefined();
    await view.user.pointer({ column: 9, row: 0, action: "down" });
    await view.user.pointer({ column: 9, row: 0, action: "up" });
    expect(changes.map((color) => color.toString("hex").toLowerCase())).toEqual(["#3b82f6"]);
    expect(pickedName(view)).toBe(parseColor("#3b82f6").getColorName("en-US"));
  });

  it("is one Tab stop: arrows move focus with wrap, Home and End jump, Enter and Space pick", async () => {
    const changes: Color[] = [];
    const view = await mountList(
      palette({ defaultValue: "#30a46c", onChange: (next: Color) => changes.push(next) }),
      { columns: 30, rows: 6 },
    );
    await view.user.keyboard("{Tab}");
    expect(focusedName()).toBe(parseColor("#30a46c").getColorName("en-US"));
    await view.user.keyboard("{ArrowRight}");
    expect(focusedName()).toBe(parseColor("#3b82f6").getColorName("en-US"));
    await view.user.keyboard("{ArrowRight}");
    expect(focusedName()).toBe(parseColor("#e5484d").getColorName("en-US"));
    await view.user.keyboard("{ArrowLeft}");
    expect(focusedName()).toBe(parseColor("#3b82f6").getColorName("en-US"));
    await view.user.keyboard("{Home}");
    expect(focusedName()).toBe(parseColor("#e5484d").getColorName("en-US"));
    await view.user.keyboard("{Enter}");
    expect(changes.at(-1)?.toString("hex").toLowerCase()).toBe("#e5484d");
    await view.user.keyboard("{End}{ }");
    expect(changes.at(-1)?.toString("hex").toLowerCase()).toBe("#3b82f6");
    await view.user.keyboard("{Tab}");
    expect(focusedText()).toBe("after");
  });

  it("wraps the swatches onto rows in a grid and keeps one row in a stack", async () => {
    const grid = await mount(palette(), { columns: 9, rows: 6, ...PAINTED });
    // Two four-cell items fill the first row; the third wraps below.
    expect(grid.cellAt(0, 5).background).not.toBeNull();
    expect(grid.cellAt(1, 1).background).not.toBeNull();
    expect(grid.cellAt(2, 1).background).toBeNull();
    await grid.unmount();
    const stack = await mount(palette({ layout: "stack" }), { columns: 12, rows: 6, ...PAINTED });
    expect(stack.cellAt(0, 9).background).not.toBeNull();
    expect(stack.cellAt(1, 1).background).toBeNull();
  });

  it("is controlled and disabled", async () => {
    const changes: Color[] = [];
    const view = await mount(
      palette({ value: "#e5484d", onChange: (next: Color) => changes.push(next) }),
      { columns: 20, rows: 3 },
    );
    await view.user.pointer({ column: 6, row: 0, action: "down" });
    await view.user.pointer({ column: 6, row: 0, action: "up" });
    expect(changes).toHaveLength(1);
    expect(pickedName(view)).toBe(parseColor("#e5484d").getColorName("en-US"));
    await view.rerender(palette({ value: "#3b82f6", isDisabled: true }));
    expect(pickedName(view)).toBe(parseColor("#3b82f6").getColorName("en-US"));
    await view.user.pointer({ column: 0, row: 0, action: "down" });
    await view.user.pointer({ column: 0, row: 0, action: "up" });
    expect(changes).toHaveLength(1);
  });

  it("lays out right to left and mirrors the arrow keys in a right-to-left locale", async () => {
    const view = await mount(rtl(palette({ defaultValue: "#e5484d" })), {
      columns: 12,
      rows: 3,
      ...PAINTED,
    });
    // The first swatch is on the right edge, inside its ring room.
    expect(view.cellAt(0, 10).background).not.toBeNull();
    expect(view.cellAt(0, 0).background).toBeNull();
    expect(focusedName()).toBe(colorName("#e5484d", "ar"));
    await view.user.keyboard("{ArrowLeft}");
    expect(focusedName()).toBe(colorName("#30a46c", "ar"));
    await view.user.keyboard("{ArrowRight}");
    expect(focusedName()).toBe(colorName("#e5484d", "ar"));
  });

  it.each([10, 80])("fits %i columns", async (columns) => {
    const view = await mount(palette({ defaultValue: "#30a46c" }), { columns, rows: 6 });
    expect(widest(view)).toBeLessThanOrEqual(columns);
  });
});

const picker = (props: Record<string, unknown> = {}): ReactElement =>
  h(
    ColorPicker,
    { defaultValue: "hsl(210, 100%, 50%)", ...props },
    h(
      "view",
      { className: "flex-col w-full" },
      h(ColorSwatch, { children: "S" }),
      h(ColorSlider, { channel: "hue" }, h(SliderTrack, null, h(ColorThumb))),
      h(ColorField, { "aria-label": "Hex" }, h(Input)),
    ),
  );

describe("ColorPicker", () => {
  afterEach(unmountAll);

  defineLeafCells({
    doc: doc_picker,
    docFile: docFile("color-picker"),
    element: picker(),
    text: "S",
    token: null,
  });

  it("shares one colour among its parts: a slider key changes the field and the swatch", async () => {
    const changes: Color[] = [];
    const view = await mount(picker({ onChange: (next: Color) => changes.push(next) }), {
      columns: 40,
      rows: 8,
      ...PAINTED,
    });
    const hex = parseColor("hsl(210, 100%, 50%)").toString("hex").toUpperCase();
    expect(input(view).value).toBe(hex);
    expect(node(view, "group").name).toBeDefined();
    const before = view.cell("S").background;
    // The host focuses the first focusable element on mount: the slider's thumb.
    await view.user.keyboard("{Shift>}{ArrowRight}{/Shift}");
    expect(changes).toHaveLength(1);
    expect(input(view).value).toBe(changes[0]?.toString("hex").toUpperCase());
    expect(input(view).value).not.toBe(hex);
    expect(spoken(view)).toMatch(/^225°/u);
    expect(view.cell("S").background).not.toEqual(before);
  });

  it("the field edits the colour the slider shows", async () => {
    const view = await mount(picker(), { columns: 40, rows: 8 });
    await view.user.keyboard("{Tab}");
    expect(getFocused()?.kind).toBe("input");
    await view.user.keyboard(`${clear}#ff0000{Enter}`);
    expect(spoken(view)).toMatch(/^0°/u);
  });

  it("is controlled and accepts a render function of the colour", async () => {
    const changes: Color[] = [];
    const view = await mount(
      h(ColorPicker, {
        value: "#ff0000",
        onChange: (next: Color) => changes.push(next),
        children: ({ color }: { color: Color }) =>
          h("view", null, h("text", null, color.toString("hex")), h(ColorSwatch)),
      }),
      { columns: 40, rows: 4 },
    );
    expect(view.queryByText("#FF0000")).not.toBeNull();
    await view.rerender(
      h(ColorPicker, {
        value: "#00ff00",
        children: ({ color }: { color: Color }) => h("text", null, color.toString("hex")),
      }),
    );
    expect(view.queryByText("#00FF00")).not.toBeNull();
  });

  it.each([10, 80])("fits %i columns and mirrors in a right-to-left locale", async (columns) => {
    const view = await mount(rtl(picker()), { columns, rows: 8 });
    expect(widest(view)).toBeLessThanOrEqual(columns);
    await view.user.keyboard("{ArrowLeft}");
    expect(heard(view, 211)).toBe(true);
  });
});
