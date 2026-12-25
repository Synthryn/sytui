import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Breadcrumb } from "../../src/components/breadcrumbs/breadcrumb.ts";
import { Breadcrumbs } from "../../src/components/breadcrumbs/breadcrumbs.ts";
import { Button } from "../../src/components/button/button.ts";
import { Checkbox } from "../../src/components/checkbox/checkbox.ts";
import { Disclosure } from "../../src/components/disclosure/disclosure.ts";
import { Group } from "../../src/components/group/group.ts";
import { DisclosurePanel } from "../../src/components/disclosure/disclosure-panel.ts";
import { Keyboard } from "../../src/components/keyboard/keyboard.ts";
import { Radio } from "../../src/components/radio-group/radio.ts";
import { RadioGroup } from "../../src/components/radio-group/radio-group.ts";
import { Switch } from "../../src/components/switch/switch.ts";
import { Tag } from "../../src/components/tag-group/tag.ts";
import { TagGroup } from "../../src/components/tag-group/tag-group.ts";
import { TagList } from "../../src/components/tag-group/tag-list.ts";
import { ToggleButton } from "../../src/components/toggle-button/toggle-button.ts";
import { ToggleButtonGroup } from "../../src/components/toggle-button-group/toggle-button-group.ts";
import { componentThemeCss } from "../../src/components/shared/tokens.ts";
import { latestFocusHost, type DirectInstance } from "../../src/react/index.ts";
import { boxOf, boxes } from "./layout-support.ts";
import { mount, unmountAll } from "./support.ts";

const OPTIONS = {
  columns: 60,
  rows: 20,
  painted: true,
  tailwind: { theme: componentThemeCss() },
} as const;

function attrs(role: string): Record<string, unknown> {
  let found: Record<string, unknown> = {};
  const walk = (instance: DirectInstance): void => {
    if (instance.props.role === role) found = { ...instance.props };
    instance.children.forEach(walk);
  };
  for (const root of latestFocusHost()?.roots() ?? []) walk(root);
  return found;
}

describe("Button pending", () => {
  afterEach(unmountAll);

  it("spins a glyph in the padding, keeps label and width and busies the button", async () => {
    const calm = await mount(h(Button, null, "Saving"), OPTIONS);
    const idle = boxOf("button");
    await calm.unmount();
    const log: string[] = [];
    const view = await mount(
      h(Button, { isPending: true, onPress: () => log.push("press") }, "Saving"),
      OPTIONS,
    );
    expect(boxOf("button").width).toBe(idle.width);
    expect(boxOf("button").height).toBe(idle.height);
    expect(view.frame()).toContain("◜");
    expect(view.frame()).toContain("Saving");
    expect(attrs("button")["aria-busy"]).toBe("true");
    await view.user.press(view.getByRole("button"));
    expect(log).toEqual([]);
  });
});

describe("Button hover contrast", () => {
  afterEach(unmountAll);

  it("keeps the text colour of every filled variant while hovered", async () => {
    for (const variant of ["primary", "secondary", "destructive"] as const) {
      const view = await mount(h(Button, { variant }, "Delete"), OPTIONS);
      const before = view.cell("Delete");
      await view.user.hover(view.getByText("Delete"));
      const after = view.cell("Delete");
      expect(after.foreground, variant).toEqual(before.foreground);
      expect(after.dim, variant).toBe(false);
      await view.unmount();
    }
  });
});

describe("Selection marks", () => {
  afterEach(unmountAll);

  it("draws a check mark in a filled box, a dash for mixed, nothing when off", async () => {
    const on = await mount(h(Checkbox, { defaultSelected: true }, "Agree"), OPTIONS);
    expect(on.frame()).toContain("✓");
    expect(on.cell("✓").background).not.toBeNull();
    await on.unmount();
    const mixed = await mount(h(Checkbox, { isIndeterminate: true }, "Agree"), OPTIONS);
    expect(mixed.frame()).toContain("─");
    await mixed.unmount();
    const off = await mount(h(Checkbox, null, "Agree"), OPTIONS);
    expect(off.frame()).not.toContain("✓");
  });

  it("paints a selected box differently from an unselected one", async () => {
    const off = await mount(h(Checkbox, null, "Agree"), OPTIONS);
    const offBox = off.cellAt(boxOf("checkbox").row, boxOf("checkbox").column + 1).background;
    await off.unmount();
    const on = await mount(h(Checkbox, { defaultSelected: true }, "Agree"), OPTIONS);
    expect(on.cell("✓").background).not.toEqual(offBox);
  });

  it("draws a disc with a dot for the selected radio", async () => {
    const view = await mount(
      h(
        RadioGroup,
        { "aria-label": "p", defaultValue: "a" },
        h(Radio, { value: "a" }, "A"),
        h(Radio, { value: "b" }, "B"),
      ),
      OPTIONS,
    );
    expect(view.frame().match(/●/gu)?.length).toBe(1);
    expect(boxes("radio")).toHaveLength(2);
  });

  it("draws a switch as a track with a thumb that moves to the end when on", async () => {
    const off = await mount(h(Switch, null, "Wifi"), OPTIONS);
    const track = off.cellAt(boxOf("switch").row, boxOf("switch").column + 1);
    expect(track.background).not.toBeNull();
    await off.unmount();
    const on = await mount(h(Switch, { defaultSelected: true }, "Wifi"), OPTIONS);
    const row = boxOf("switch").row;
    const left = on.cellAt(row, boxOf("switch").column + 1).background;
    const right = on.cellAt(row, boxOf("switch").column + 4).background;
    expect(left).not.toEqual(right);
  });
});

describe("Group focus", () => {
  afterEach(unmountAll);

  it("highlights the row only while focus is inside it", async () => {
    const view = await mount(
      h(
        "div",
        { className: "flex-col" },
        h(
          Group,
          { "aria-label": "t", className: "flex gap-1 data-[focus-within]:bg-muted" },
          h(Button, { variant: "quiet" }, "Bold"),
          h(Button, { variant: "quiet" }, "Italic"),
        ),
        h(Button, null, "Out"),
      ),
      OPTIONS,
    );
    const page = view.cellAt(10, 50).background;
    await view.user.press(view.getByText("Bold"));
    expect(view.cell("Italic").background).not.toEqual(page);
    await view.user.press(view.getByText("Out"));
    expect(view.cell("Italic").background).toEqual(page);
  });
});

describe("Disclosure header", () => {
  afterEach(unmountAll);

  it("fills the width and changes fill when expanded", async () => {
    const view = await mount(
      h(
        "div",
        { className: "flex-col w-[40ch]" },
        h(
          Disclosure,
          null,
          h(Button, { slot: "trigger" }, "Details"),
          h(DisclosurePanel, null, "Body"),
        ),
      ),
      OPTIONS,
    );
    const closed = view.cell("Details").background;
    expect(boxOf("button").width).toBe(40);
    await view.user.press(view.getByRole("button"));
    expect(view.cell("Details").background).not.toEqual(closed);
    expect(view.frame()).toContain("Body");
  });
});

describe("Tag chip, keycap, toggle, breadcrumbs", () => {
  afterEach(unmountAll);

  it("a tag is not drawn like a secondary button", async () => {
    const view = await mount(
      h(TagGroup, { "aria-label": "t" }, h(TagList, null, h(Tag, { id: "a" }, "Ada"))),
      OPTIONS,
    );
    const button = await mount(h(Button, { variant: "secondary" }, "Ada"), OPTIONS);
    expect(view.cell("Ada").background).not.toEqual(button.cell("Ada").background);
  });

  it("a removable tag shows its remove control on the chip, on the same row as its text", async () => {
    const view = await mount(
      h(
        TagGroup,
        { "aria-label": "t", onRemove: () => undefined },
        h(TagList, null, h(Tag, { id: "a" }, "Ada", h(Button, { slot: "remove" }, "×"))),
      ),
      OPTIONS,
    );
    const text = view.getByText("Ada");
    const remove = view.getByText("×");
    expect(remove.row).toBe(text.row);
    const line = String(
      view
        .frame()
        .split("\n")
        .find((row) => row.includes("Ada")),
    );
    expect(line.indexOf("×")).toBeGreaterThan(line.indexOf("Ada"));
    expect(view.cell("×").background).toEqual(view.cell("Ada").background);
  });

  it("a keycap sits in a filled box", async () => {
    const view = await mount(h(Keyboard, null, "Ctrl K"), OPTIONS);
    expect(view.cell("Ctrl K").background).not.toBeNull();
  });

  it("a toggle button is as tall as a button and shows selection", async () => {
    const view = await mount(
      h(
        "div",
        { className: "flex-col" },
        h(ToggleButton, null, "Bold"),
        h(Button, { variant: "secondary" }, "Cut"),
      ),
      OPTIONS,
    );
    const [toggle, button] = boxes("button");
    expect(toggle?.height).toBe(button?.height);
    const off = view.cell("Bold").background;
    await view.user.press(view.getByText("Bold"));
    expect(view.cell("Bold").background).not.toEqual(off);
    expect(view.cell("Bold").bold).toBe(true);
  });

  it("breadcrumbs separate with a chevron by default", async () => {
    const view = await mount(
      h(Breadcrumbs, null, h(Breadcrumb, { id: "a" }, "Home"), h(Breadcrumb, { id: "b" }, "Docs")),
      OPTIONS,
    );
    expect(view.frame()).toContain("Home ›");
  });

  it("only the pressed button of a toggle group keeps a fill", async () => {
    const view = await mount(
      h(
        ToggleButtonGroup,
        { "aria-label": "f" },
        h(ToggleButton, { id: "b" }, "Bold"),
        h(ToggleButton, { id: "i" }, "Italic"),
      ),
      OPTIONS,
    );
    const idle = view.cell("Italic").background;
    await view.user.press(view.getByText("Bold"));
    expect(view.cell("Italic").background).toEqual(idle);
    await view.user.hover(view.getByText("Italic"));
    expect(view.cell("Bold").background).not.toEqual(idle);
  });
});

describe("Selection marks off state", () => {
  afterEach(unmountAll);

  it("draws an unselected checkbox and radio as one rounded fill, with no outline", async () => {
    const checkbox = await mount(h(Checkbox, null, "Agree"), OPTIONS);
    const box = boxOf("checkbox");
    const left = checkbox.cellAt(box.row, box.column);
    const right = checkbox.cellAt(box.row, box.column + 2);
    // A three-cell mark on the cell route has a rounded end on each side, both in the fill colour.
    expect([left.text, right.text]).toEqual(["▐", "▌"]);
    expect(left.foreground).not.toBeNull();
    expect(right.foreground).toEqual(left.foreground);
    await checkbox.unmount();
    const radio = await mount(
      h(RadioGroup, { "aria-label": "p" }, h(Radio, { value: "a" }, "A")),
      OPTIONS,
    );
    const disc = boxOf("radio");
    const side = radio.cellAt(disc.row, disc.column);
    expect(side.text).toBe("▐");
    expect(side.foreground).toEqual(left.foreground);
  });
});
