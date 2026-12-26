import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { DirectHandle } from "../src/react/index.ts";
import { ListBox, ListBoxItem } from "../src/components/list-box/index.ts";
import { getFocused } from "../src/direct-focus.ts";
import { dataAttributesOf, focusedText, FRUIT, mountList } from "./components/list-support.ts";
import { mount, unmountAll } from "./components/support.ts";

const items = () =>
  FRUIT.map((name) => h(ListBoxItem, { id: name.toLowerCase(), key: name }, name));

describe("initial focus goes to the first tab stop", () => {
  afterEach(unmountAll);

  it("starts a list on its selected item", async () => {
    await mount(
      h(
        ListBox,
        { "aria-label": "Fruit", selectionMode: "single", defaultSelectedKeys: ["cherry"] },
        ...items(),
      ),
    );
    expect(focusedText()).toBe("Cherry");
  });

  it("skips an element excluded from the tab order", async () => {
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        h("view", { id: "a", focusable: true, excludeFromTabOrder: true }, h("text", null, "a")),
        h("view", { id: "b", focusable: true }, h("text", null, "b")),
        h("view", { id: "c", focusable: true }, h("text", null, "c")),
      ),
    );
    expect(getFocused()?.id).toBe("b");
    await view.user.keyboard("{Tab}{Tab}");
    expect(getFocused()?.id).toBe("c");
  });

  it("shows focus-visible when Tab enters a roving list from outside and while keys move in it", async () => {
    const view = await mountList(
      h(
        ListBox,
        { "aria-label": "Fruit", selectionMode: "single", defaultSelectedKeys: ["banana"] },
        ...items(),
      ),
    );
    expect(focusedText()).toBe("lead");
    await view.user.keyboard("{Tab}{Tab}");
    expect(focusedText()).toBe("Banana");
    expect(dataAttributesOf("listbox", "Banana")).toEqual(
      expect.arrayContaining(["data-focused", "data-focus-visible"]),
    );
    await view.user.keyboard("{ArrowDown}");
    expect(dataAttributesOf("listbox", "Cherry")).toEqual(
      expect.arrayContaining(["data-focused", "data-focus-visible"]),
    );
    expect(dataAttributesOf("listbox", "Banana")).not.toContain("data-focus-visible");
  });
});

describe("percentage maximum width", () => {
  afterEach(unmountAll);

  it.each([
    ["max-w-full", { className: "w-[320px] max-w-full" }],
    ["style maxWidth 100%", { className: "w-[320px]", style: { maxWidth: "100%" } }],
  ])("%s clamps a wide child to its container", async (_name, props) => {
    let handle: DirectHandle | null = null;
    await mount(
      h(
        "view",
        { className: "flex-col w-[160px]" },
        h("view", { ...props, ref: (next: DirectHandle | null) => (handle = next) }, "x"),
      ),
      { columns: 60, rows: 6 },
    );
    expect((handle as DirectHandle | null)?.getRect()?.width).toBe(20);
  });
});
