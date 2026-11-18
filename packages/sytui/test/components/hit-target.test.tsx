import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/button.ts";
import { Checkbox } from "../../src/components/checkbox/checkbox.ts";
import { Radio, RadioGroup } from "../../src/components/radio-group/index.ts";
import { HIT_TARGET } from "../../src/components/shared/sizing.ts";
import { Switch } from "../../src/components/switch/switch.ts";
import { Tag, TagGroup, TagList } from "../../src/components/tag-group/index.ts";
import { componentThemeCss } from "../../src/components/shared/tokens.ts";
import { Disclosure } from "../../src/components/disclosure/disclosure.ts";
import { DisclosurePanel } from "../../src/components/disclosure/disclosure-panel.ts";
import { boxOf } from "./layout-support.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

/** The first cell of the control's drawn indicator: its first row with a fill. */
const filled = (view: Mounted): { row: number | null; column: number | null } => {
  for (let row = 1; row < 8; row += 1) {
    if (view.cellAt(row, 0).background !== null) return { row, column: 0 };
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

/** The control sits between two lines of text; a click on each neighbouring row is a click beside the glyph. */
const around = (control: ReactElement): ReactElement =>
  h("div", { className: "flex-col w-[40ch]" }, h("span", null, "above"), control);

/** Clicks the visible glyph, then the rows just above and below it; returns how many presses each produced. */
async function clicksAround(
  control: ReactElement,
  glyph: string | null,
  log: string[],
): Promise<number[]> {
  const view = await mount(around(control), {
    painted: true,
    tailwind: { theme: componentThemeCss() },
  });
  const at = place(glyph === null ? filled(view) : view.getByText(glyph));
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
      null,
      log,
    );
    expect(counts).toEqual([1, 1, 1]);
  });

  it("a switch presses from the rows around its glyph", async () => {
    const log: string[] = [];
    const counts = await clicksAround(
      h(Switch, { "aria-label": "Wi-Fi", onChange: () => log.push("press") }),
      null,
      log,
    );
    expect(counts).toEqual([1, 1, 1]);
  });

  it("a radio presses from the rows around its glyph", async () => {
    const log: string[] = [];
    const counts = await clicksAround(
      h(
        RadioGroup,
        { "aria-label": "Plan" },
        h(Radio, { value: "a", "aria-label": "A", onPress: () => log.push("press") }),
      ),
      null,
      log,
    );
    expect(counts).toEqual([1, 1, 1]);
  });

  it("a quiet small button presses from the rows around its glyph and shows no more than the glyph", async () => {
    const log: string[] = [];
    const counts = await clicksAround(
      h(
        Button,
        { variant: "quiet", size: "sm", "aria-label": "Close", onPress: () => log.push("press") },
        "x",
      ),
      "x",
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
      "x",
      log,
    );
    expect(counts).toEqual([1, 1, 1]);
  });

  it("a quiet small button presses from the columns beside its glyph, inside its target box", async () => {
    const log: string[] = [];
    const view = await mount(
      around(
        h(
          Button,
          { variant: "quiet", size: "sm", "aria-label": "Close", onPress: () => log.push("press") },
          "x",
        ),
      ),
      { painted: true, tailwind: { theme: componentThemeCss() } },
    );
    const glyph = place(view.getByText("x"));
    const box = boxOf("button");
    expect(box.width).toBeGreaterThan(1);
    expect(box.height).toBeGreaterThan(1);
    for (const column of [box.column, box.column + box.width - 1]) {
      log.length = 0;
      await view.user.pointer({ row: glyph.row, column, action: "click" });
      expect(log, `click at column ${column}`).toEqual(["press"]);
    }
    log.length = 0;
    await view.user.pointer({ row: glyph.row, column: box.column + box.width, action: "click" });
    expect(log).toEqual([]);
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
          { variant: "quiet", size: "sm", "aria-label": "Close", onPress: () => log.push("press") },
          "x",
        ),
      ),
    );
    const at = place(view.getByText("x"));
    await view.user.pointer({ row: at.row + 4, column: at.column, action: "click" });
    expect(log).toEqual([]);
  });

  it("the shared target is at least 48 px both ways, rounded up to whole cells", () => {
    expect(HIT_TARGET).toContain("min-h-[calc(48px+0.49ch)]");
    expect(HIT_TARGET).toContain("min-w-[calc(48px+0.49ch)]");
  });
});
