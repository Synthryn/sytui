import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { CalendarDate } from "@internationalized/date";
import { DateField, DateInput, DateSegment } from "../../src/components/date-field/index.ts";
import { Button } from "../../src/components/button/index.ts";
import { Checkbox } from "../../src/components/checkbox/index.ts";
import { ColorField } from "../../src/components/color-field/index.ts";
import { ColorSwatch } from "../../src/components/color-swatch/index.ts";
import { Group } from "../../src/components/group/group.ts";
import { Icon } from "../../src/components/icon/icon.ts";
import { Menu, MenuItem } from "../../src/components/menu/index.ts";
import { Meter } from "../../src/components/meter/index.ts";
import { NumberField } from "../../src/components/number-field/index.ts";
import { Pagination } from "../../src/components/pagination/index.ts";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "../../src/components/resizable-panes/index.ts";
import { styleContrastRatio } from "../../src/core/style-contrast.ts";
import { componentThemeCss, DEFAULT_COMPONENT_THEME } from "../../src/components/shared/tokens.ts";
import { Skeleton } from "../../src/components/skeleton/index.ts";
import { Slider, SliderThumb, SliderTrack } from "../../src/components/slider/index.ts";
import { Switch } from "../../src/components/switch/index.ts";
import { Input } from "../../src/components/text-field/index.ts";
import type { DirectHandle } from "../../src/react/index.ts";
import { mount, unmountAll } from "./support.ts";

const OPTIONS = {
  columns: 60,
  rows: 12,
  painted: true,
  tailwind: { theme: componentThemeCss() },
  styleEnvironment: { colorDepth: "truecolor" },
} as const;

describe("a filled one-row button", () => {
  afterEach(unmountAll);

  it("keeps its fill under keyboard focus, between brackets", async () => {
    const view = await mount(
      h(Button, { size: "small", variant: "destructive" }, "Delete"),
      OPTIONS,
    );
    const resting = view.cell("Delete").background;
    await view.user.keyboard("{Tab}");
    expect(view.cell("Delete").background).toEqual(resting);
    expect(view.frame()).toBe("[Delete]");
  });
});

describe("a pending button", () => {
  afterEach(unmountAll);

  it("of size icon shows the spinner in its box", async () => {
    const button: { current: DirectHandle | null } = { current: null };
    const view = await mount(
      h(
        "div",
        { className: "flex flex-row items-start ps-4" },
        h(
          Button,
          { size: "icon", isPending: true, "aria-label": "Add", ref: button },
          h(Icon, { name: "plus" }),
        ),
      ),
      OPTIONS,
    );
    expect(view.frame()).not.toContain("+");
    const box = button.current?.getRect();
    const column = Number(
      view
        .frame()
        .split("\n")[1]
        ?.search(/[\u2800-\u28ff]/u),
    );
    expect(column).toBeGreaterThanOrEqual(Number(box?.column));
    expect(column).toBeLessThan(Number(box?.column) + Number(box?.width));
  });

  it("of the quiet variant has no fill", async () => {
    const view = await mount(h(Button, { variant: "quiet", isPending: true }, "Save"), OPTIONS);
    expect(view.cell("Save").background).toBeNull();
  });
});

const cardFill = DEFAULT_COMPONENT_THEME["--color-card"];
const fillOf = DEFAULT_COMPONENT_THEME["--color-primary"];
const PAGES = { pageCount: 3, defaultPage: 2 } as const;
const VOLUME = { "aria-label": "Volume", defaultValue: 0 } as const;

/** Whether the swatch of a colour field shows its colour at full strength. */
async function showsRed(isDisabled: boolean): Promise<boolean> {
  const view = await mount(
    h(
      ColorField,
      { "aria-label": "Accent", defaultValue: "#e5484d", isDisabled },
      h(Group, null, h(ColorSwatch, { color: "#e5484d" }), h(Input, {})),
    ),
    OPTIONS,
  );
  const found = [0, 1, 2].some((row) =>
    Array.from({ length: 10 }, (_, at) => view.cellAt(row, at).background).includes(
      "rgb(229,72,77)",
    ),
  );
  await view.unmount();
  return found;
}

describe("what has no text", () => {
  afterEach(unmountAll);

  it("draws a meter's empty part well apart from its fill", async () => {
    const view = await mount(h(Meter, { value: 0, "aria-label": "Disk" }), OPTIONS);
    expect(styleContrastRatio(String(view.cellAt(0, 0).background), fillOf)).toBeGreaterThan(2);
  });

  it("draws a skeleton that shows on a card", async () => {
    const view = await mount(h(Skeleton, { className: "w-[8ch] animate-none" }), OPTIONS);
    expect(styleContrastRatio(String(view.cellAt(0, 2).background), cardFill)).toBeGreaterThan(1.2);
  });

  it("dims the current page of a disabled Pagination", async () => {
    const live = await mount(h(Pagination, PAGES), OPTIONS);
    const filled = live.cell("2").background;
    await live.unmount();
    const view = await mount(h(Pagination, { ...PAGES, isDisabled: true }), OPTIONS);
    expect(view.cell("2").background).not.toEqual(filled);
  });

  it("dims the thumb of a disabled slider", async () => {
    const live = await mount(h(Slider, VOLUME, h(SliderTrack, null, h(SliderThumb))), OPTIONS);
    const bright = live.cellAt(0, 0).foreground;
    await live.unmount();
    const view = await mount(
      h(Slider, { ...VOLUME, isDisabled: true }, h(SliderTrack, null, h(SliderThumb))),
      OPTIONS,
    );
    expect(view.cellAt(0, 0).foreground).not.toEqual(bright);
  });

  it("dims the swatch of a disabled colour field", async () => {
    expect([await showsRed(false), await showsRed(true)]).toEqual([true, false]);
  });
});

describe("cell geometry", () => {
  afterEach(unmountAll);

  it("insets the text of a large field more than that of a default one", async () => {
    const view = await mount(
      h(
        "div",
        { className: "flex flex-row items-start" },
        h(Input, { "aria-label": "A", value: "one", className: "w-[20ch]" }),
        h(Input, { "aria-label": "B", size: "large", value: "two", className: "w-[20ch]" }),
      ),
      OPTIONS,
    );
    const line = String(
      view
        .frame()
        .split("\n")
        .find((row) => row.includes("one")),
    );
    expect(line.indexOf("two") - 20).toBeGreaterThan(line.indexOf("one"));
  });

  it("keeps both steppers of a narrow NumberField", async () => {
    const view = await mount(
      h(
        NumberField,
        { "aria-label": "Count", defaultValue: 5, className: "w-[16ch]" },
        h(
          Group,
          null,
          h(Button, { slot: "decrement" }, "-"),
          h(Input, {}),
          h(Button, { slot: "increment" }, "+"),
        ),
      ),
      OPTIONS,
    );
    expect(view.frame()).toContain("+");
  });

  it("draws one line to a resize grip on pixels, which lies over it", async () => {
    const view = await mount(
      h(
        ResizablePanelGroup,
        { orientation: "horizontal", className: "w-[21ch] h-[5lh]" },
        h(ResizablePanel, null, "a"),
        h(ResizableHandle, { withHandle: true }),
        h(ResizablePanel, null, "b"),
      ),
      { ...OPTIONS, renderer: "kitty" },
    );
    const column = Number(view.frame().split("\n")[1]?.indexOf("│"));
    const cells = [0, 1, 2, 3, 4].map((row) => view.cellAt(row, column));
    // No gap: each row holds the line, or the grip box over it.
    expect(
      cells.map((cell) => [cell.text === "│", cell.background !== null].includes(true)),
    ).toEqual(Array(5).fill(true));
    expect(cells.filter((cell) => cell.background !== null)).toHaveLength(1);
  });
});

describe("a focused menu row", () => {
  afterEach(unmountAll);

  it("keeps the focus text colour while the pointer presses it", async () => {
    const view = await mount(
      h(Menu, { "aria-label": "Edit", autoFocus: "first" }, h(MenuItem, { id: "a" }, "Copy")),
      OPTIONS,
    );
    await view.user.keyboard("{ArrowDown}");
    const focused = view.cell("Copy").foreground;
    await view.user.pointer({ target: view.getByText("Copy"), action: "down" });
    expect(view.cell("Copy").foreground).toEqual(focused);
  });
});

const held = { "data-hovered": "true" };

describe("a state held on a selection control", () => {
  afterEach(unmountAll);

  it("shows in its mark, which is drawn from the render values", async () => {
    const view = await mount(
      h("div", null, h(Checkbox, null, "Resting"), h(Checkbox, { ...held, id: "held" }, "Held")),
      OPTIONS,
    );
    expect(view.cellAt(1, 0).background).not.toEqual(view.cellAt(0, 0).background);
  });
});

describe("a focused switch on cells", () => {
  afterEach(unmountAll);

  it("keeps the focus fill on both sides of its knob, which moves with the state", async () => {
    const view = await mount(h(Switch, null, "Wi-Fi"), OPTIONS);
    const track = (): unknown[] => [1, 2].map((column) => view.cellAt(0, column).background);
    await view.user.keyboard("{Tab}");
    const off = track();
    expect(off[0]).not.toEqual(off[1]);
    await view.user.keyboard(" ");
    expect(track()).toEqual(off.toReversed());
  });
});

describe("a date part in focus", () => {
  afterEach(unmountAll);

  it.each(["small", "default"] as const)(
    "of size %s keeps its colours under the pointer",
    async (size) => {
      const view = await mount(
        h(
          DateField,
          { "aria-label": "Date", defaultValue: new CalendarDate(2026, 3, 14) },
          h(DateInput, { size, children: (segment) => h(DateSegment, { segment }) }),
        ),
        OPTIONS,
      );
      await view.user.keyboard("{Tab}");
      const focused = view.cell("3").background;
      await view.user.hover(view.getByText("3"));
      expect(view.cell("3").background).toEqual(focused);
    },
  );
});
