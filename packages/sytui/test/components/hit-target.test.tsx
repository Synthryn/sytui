import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/button.ts";
import { Checkbox } from "../../src/components/checkbox/checkbox.ts";
import { Radio, RadioGroup } from "../../src/components/radio-group/index.ts";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";
import { Menu, MenuItem } from "../../src/components/menu/index.ts";
import { Switch } from "../../src/components/switch/switch.ts";
import { Tag, TagGroup, TagList } from "../../src/components/tag-group/index.ts";
import { componentThemeCss } from "../../src/components/shared/tokens.ts";
import { Disclosure } from "../../src/components/disclosure/disclosure.ts";
import { DisclosurePanel } from "../../src/components/disclosure/disclosure-panel.ts";
import { boxOf, boxes } from "./layout-support.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

/** A cell of the control's drawn indicator: its first row with a fill or a rounded end. */
const filled = (view: Mounted): { row: number | null; column: number | null } => {
  for (let row = 1; row < 8; row += 1) {
    const cell = view.cellAt(row, 0);
    if (cell.background !== null || cell.text === "▐") return { row, column: 0 };
  }
  return { row: null, column: null };
};

const place = (handle: {
  row: number | null;
  column: number | null;
}): { row: number; column: number } => {
  if (handle.row === null || handle.column === null) throw new Error("the glyph is not on screen");
  return { row: handle.row, column: handle.column };
};

/** The control has one empty row of its parent above and below it; a click on each is a click beside the glyph. */
const around = (control: ReactElement): ReactElement =>
  h("div", { className: "flex flex-col w-[40ch] py-1" }, control);

async function clicksAround(
  control: ReactElement,
  locate: (view: Mounted) => { row: number | null; column: number | null },
  log: string[],
): Promise<number[]> {
  const view = await mount(around(control), {
    painted: true,
    tailwind: { theme: componentThemeCss() },
  });
  const at = place(locate(view));
  const counts: number[] = [];
  for (const row of [at.row - 1, at.row, at.row + 1]) {
    log.length = 0;
    await view.user.pointer({ row, column: at.column, action: "click" });
    counts.push(log.length);
  }
  return counts;
}

describe("hit target", () => {
  afterEach(unmountAll);

  it("a checkbox presses from the rows around its one-row glyph", async () => {
    const log: string[] = [];
    const counts = await clicksAround(
      h(Checkbox, { "aria-label": "Agree", onChange: () => log.push("press") }),
      filled,
      log,
    );
    expect(counts).toEqual([1, 1, 1]);
  });

  it("a switch presses from the rows around its glyph", async () => {
    const log: string[] = [];
    const counts = await clicksAround(
      h(Switch, { "aria-label": "Wi-Fi", onChange: () => log.push("press") }),
      filled,
      log,
    );
    expect(counts).toEqual([1, 1, 1]);
  });

  it("a radio presses from the rows around its glyph", async () => {
    const log: string[] = [];
    const counts = await clicksAround(
      h(
        RadioGroup,
        { "aria-label": "Plan", className: "flex flex-col py-1" },
        h(Radio, { value: "a", "aria-label": "A", onPress: () => log.push("press") }),
      ),
      filled,
      log,
    );
    expect(counts).toEqual([1, 1, 1]);
  });

  it("a quiet small button presses from the rows around its glyph and shows no more than the glyph", async () => {
    const log: string[] = [];
    const counts = await clicksAround(
      h(
        Button,
        {
          variant: "quiet",
          size: "small",
          "aria-label": "Close",
          onPress: () => log.push("press"),
        },
        "x",
      ),
      (view) => view.getByText("x"),
      log,
    );
    expect(counts).toEqual([1, 1, 1]);
  });

  it("a tag's remove button presses from the rows around its glyph", async () => {
    const log: string[] = [];
    const counts = await clicksAround(
      h(
        TagGroup,
        { "aria-label": "Fruit", onRemove: () => log.push("press") },
        h(
          TagList,
          null,
          h(
            Tag,
            { id: "a", textValue: "Apple" },
            "Apple",
            h(Button, { slot: "remove", children: "x" }),
          ),
        ),
      ),
      (view) => view.getByRole("button", { name: "Remove Apple" }),
      log,
    );
    expect(counts).toEqual([1, 1, 1]);
  });

  it("a quiet small button presses from the columns beside its glyph, inside its slop", async () => {
    const log: string[] = [];
    const view = await mount(
      around(
        h(
          "div",
          { className: "px-4" },
          h(
            Button,
            {
              variant: "quiet",
              size: "small",
              "aria-label": "Close",
              onPress: () => log.push("press"),
            },
            "x",
          ),
        ),
      ),
      { painted: true, tailwind: { theme: componentThemeCss() } },
    );
    const glyph = place(view.getByText("x"));
    const box = boxOf("button");
    // 48 px is six 8 px columns on the cell route; the slop splits what the box lacks left and right.
    const extra = Math.max(0, 6 - box.width);
    const first = box.column - Math.floor(extra / 2);
    const last = box.column + box.width - 1 + Math.ceil(extra / 2);
    for (const column of [first, last]) {
      log.length = 0;
      await view.user.pointer({ row: glyph.row, column, action: "click" });
      expect(log, `click at column ${column}`).toEqual(["press"]);
    }
    for (const column of [first - 1, last + 1]) {
      log.length = 0;
      await view.user.pointer({ row: glyph.row, column, action: "click" });
      expect(log, `click at column ${column}`).toEqual([]);
    }
  });

  it("the slop never takes a click from a neighbour's visible bounds", async () => {
    const log: string[] = [];
    const small = (name: string): ReactElement =>
      h(
        Button,
        { variant: "quiet", size: "small", "aria-label": name, onPress: () => log.push(name) },
        name,
      );
    const view = await mount(
      h("div", { className: "flex flex-col w-[40ch]" }, small("a"), small("b"), small("c")),
      { painted: true, tailwind: { theme: componentThemeCss() } },
    );
    for (const name of ["a", "b", "c"]) {
      log.length = 0;
      await view.user.pointer({ ...place(view.getByText(name)), action: "click" });
      expect(log, `click on ${name}`).toEqual([name]);
    }
  });

  it("the slop does not reach into a neighbour's visible text", async () => {
    const log: string[] = [];
    const view = await mount(
      h(
        "div",
        { className: "flex flex-col w-[40ch]" },
        h("span", null, "above"),
        h(
          Button,
          {
            variant: "quiet",
            size: "small",
            "aria-label": "Close",
            onPress: () => log.push("press"),
          },
          "x",
        ),
        h("span", null, "below"),
      ),
      { painted: true, tailwind: { theme: componentThemeCss() } },
    );
    const at = place(view.getByText("x"));
    for (const row of [at.row - 1, at.row + 1]) {
      await view.user.pointer({ row, column: at.column, action: "click" });
    }
    expect(log).toEqual([]);
    await view.user.pointer({ ...at, action: "click" });
    expect(log).toEqual(["press"]);
  });

  it("a collection row keeps its one-row height and hit slop does not change the layout", async () => {
    await mount(
      h(
        ListBox,
        { "aria-label": "Fruit" },
        h(ListBoxItem, { id: "a" }, "Apple"),
        h(ListBoxItem, { id: "b" }, "Banana"),
      ),
      { painted: true, tailwind: { theme: componentThemeCss() } },
    );
    expect(boxes("option").map((row) => row.height)).toEqual([1, 1]);
  });

  it("a menu item is one row like a list row, and the pointer still reaches it from the rows around its text", async () => {
    const log: string[] = [];
    const view = await mount(
      h(
        "div",
        { className: "flex flex-col w-[40ch]" },
        h(
          Menu,
          { "aria-label": "Edit", onAction: (key) => log.push(String(key)) },
          h(MenuItem, { id: "cut" }, "Cut"),
          h(MenuItem, { id: "copy" }, "Copy"),
        ),
      ),
      { painted: true, tailwind: { theme: componentThemeCss() } },
    );
    expect(boxes("menuitem").map((row) => row.height)).toEqual([1, 1]);
    const at = place(view.getByText("Cut"));
    await view.user.pointer({ ...at, action: "click" });
    expect(log).toEqual(["cut"]);
  });

  it("a disclosure trigger presses from every row of its medium box", async () => {
    const view = await mount(
      around(
        h(
          Disclosure,
          null,
          h(Button, { slot: "trigger" }, "Details"),
          h(DisclosurePanel, null, "Body"),
        ),
      ),
      { painted: true, tailwind: { theme: componentThemeCss() } },
    );
    const box = boxOf("button");
    expect(box.height).toBeGreaterThanOrEqual(3);
    for (const row of [box.row, box.row + box.height - 1]) {
      await view.user.pointer({ row, column: box.column, action: "click" });
      expect(view.frame().includes("Body"), `click at row ${row}`).toBe(true);
      await view.user.pointer({ row: box.row, column: box.column, action: "click" });
    }
  });

  it("a click past the target does not press", async () => {
    const log: string[] = [];
    const view = await mount(
      around(
        h(
          Button,
          {
            variant: "quiet",
            size: "small",
            "aria-label": "Close",
            onPress: () => log.push("press"),
          },
          "x",
        ),
      ),
    );
    const at = place(view.getByText("x"));
    await view.user.pointer({ row: at.row + 4, column: at.column, action: "click" });
    expect(log).toEqual([]);
  });
});
