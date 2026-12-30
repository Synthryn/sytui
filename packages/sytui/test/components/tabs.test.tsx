import { createElement as h, useState, type ReactElement } from "react";
import type { Key } from "react-stately";
import { afterEach, describe, expect, it } from "vitest";
import { at } from "../../src/runtime/indexed.ts";
import { I18nProvider } from "../../src/components/shared/i18n.ts";
import { Tab, TabList, TabPanel, Tabs } from "../../src/components/tabs/index.ts";
import doc from "../../../../showcase/src/docs/tabs/tabs.doc.tsx";
import listDoc from "../../../../showcase/src/docs/tabs/tab-list.doc.tsx";
import tabDoc from "../../../../showcase/src/docs/tabs/tab.doc.tsx";
import panelDoc from "../../../../showcase/src/docs/tabs/tab-panel.doc.tsx";
import { checkDoc } from "./check-doc.ts";
import { find } from "./centering-support.ts";
import { focusAfter, mountList, selectedNames } from "./list-support.ts";
import { defineLeafCells } from "./matrix.ts";
import { unmountAll, type Mounted } from "./support.ts";

const docPath = (name: string): string =>
  new URL(`../../../../showcase/src/docs/tabs/${name}.doc.tsx`, import.meta.url).pathname;

const panels = (): ReactElement[] =>
  ["a", "b", "c"].map((id) => h(TabPanel, { id, key: id }, h("text", null, `Panel ${id}`)));

function tabsOf(props: object = {}, list: object = {}, tabs?: ReactElement[]): ReactElement {
  return h(
    Tabs,
    props,
    h(
      TabList,
      { "aria-label": "Letters", ...list },
      ...(tabs ?? [
        h(Tab, { id: "a", key: "a" }, "Alpha"),
        h(Tab, { id: "b", key: "b" }, "Beta"),
        h(Tab, { id: "c", key: "c" }, "Gamma"),
      ]),
    ),
    ...panels(),
  );
}

const items = (names: string[]): { id: string }[] => names.map((id) => ({ id }));

const shown = (view: Mounted): string[] =>
  ["a", "b", "c"].filter((id) => view.queryByText(`Panel ${id}`) !== null);

const render = (names: string[]): ReactElement =>
  h(
    Tabs,
    { defaultSelectedKey: "b" },
    h(TabList<{ id: string }>, {
      "aria-label": "Dynamic",
      items: items(names),
      children: (item) => h(Tab, { id: item.id }, item.id.toUpperCase()),
    }),
    h(TabPanel, null, h("text", null, "Body")),
  );

describe("Tabs", () => {
  afterEach(unmountAll);
  defineLeafCells({
    doc,
    docFile: docPath("tabs"),
    element: tabsOf({ defaultSelectedKey: "a" }),
    text: "Alpha",
    token: "primary",
    property: "background",
    long: tabsOf({}, {}, [h(Tab, { id: "a", key: "a" }, "x".repeat(1000))]),
  });

  it("documents TabList, Tab and TabPanel", async () => {
    expect((await checkDoc(listDoc, docPath("tab-list"))).size).toBeGreaterThan(0);
    expect((await checkDoc(tabDoc, docPath("tab"))).size).toBeGreaterThan(0);
    expect((await checkDoc(panelDoc, docPath("tab-panel"))).size).toBeGreaterThan(0);
  });

  it("publishes a tablist, tabs with the selected one, and the panel named by its tab", async () => {
    const view = await mountList(tabsOf());
    view.getByRole("tablist", { name: "Letters" });
    view.getByRole("tablist", { name: "Letters", orientation: "horizontal" });
    expect(view.accessibility().nodes.filter((node) => node.role === "tab")).toHaveLength(3);
    expect(selectedNames(view, "tab")).toEqual(["Alpha"]);
    view.getByRole("tabpanel", { name: "Alpha" });
    expect(shown(view)).toEqual(["a"]);
  });

  it("selects the defaultSelectedKey", async () => {
    const view = await mountList(tabsOf({ defaultSelectedKey: "c" }));
    expect(selectedNames(view, "tab")).toEqual(["Gamma"]);
    expect(shown(view)).toEqual(["c"]);
  });

  it("defaults to the first enabled tab", async () => {
    const view = await mountList(tabsOf({ disabledKeys: ["a"] }));
    expect(selectedNames(view, "tab")).toEqual(["Beta"]);
    expect(shown(view)).toEqual(["b"]);
  });

  it("is one Tab stop at the selected tab; the arrows wrap and select (automatic)", async () => {
    const changes: Key[] = [];
    const view = await mountList(tabsOf({ onSelectionChange: (key: Key) => changes.push(key) }));
    expect(await focusAfter(view, "{Tab}{Tab}")).toBe("Alpha");
    expect(await focusAfter(view, "{ArrowRight}")).toBe("Beta");
    expect(selectedNames(view, "tab")).toEqual(["Beta"]);
    expect(shown(view)).toEqual(["b"]);
    expect(await focusAfter(view, "{End}")).toBe("Gamma");
    expect(shown(view)).toEqual(["c"]);
    expect(await focusAfter(view, "{ArrowRight}")).toBe("Alpha");
    expect(await focusAfter(view, "{ArrowLeft}")).toBe("Gamma");
    expect(await focusAfter(view, "{Home}")).toBe("Alpha");
    // The default selection reports itself first.
    expect(changes).toEqual(["a", "b", "c", "a", "c", "a"]);
    expect(await focusAfter(view, "{ArrowDown}")).toBe("Alpha");
    expect(await focusAfter(view, "{Tab}")).toBe("after");
  });

  it("returns to the selected tab with Shift+Tab", async () => {
    const view = await mountList(tabsOf());
    await view.user.keyboard("{Tab}{Tab}{ArrowRight}");
    await view.user.keyboard("{Tab}");
    expect(await focusAfter(view, "{Shift+Tab}")).toBe("Beta");
  });

  it("moves focus without selecting in manual activation; Enter and Space select", async () => {
    const view = await mountList(tabsOf({ keyboardActivation: "manual" }));
    expect(await focusAfter(view, "{Tab}{Tab}")).toBe("Alpha");
    expect(await focusAfter(view, "{ArrowRight}")).toBe("Beta");
    expect(selectedNames(view, "tab")).toEqual(["Alpha"]);
    expect(shown(view)).toEqual(["a"]);
    await view.user.keyboard("{Enter}");
    expect(selectedNames(view, "tab")).toEqual(["Beta"]);
    expect(shown(view)).toEqual(["b"]);
    expect(await focusAfter(view, "{ArrowRight}")).toBe("Gamma");
    expect(selectedNames(view, "tab")).toEqual(["Beta"]);
    await view.user.keyboard(" ");
    expect(selectedNames(view, "tab")).toEqual(["Gamma"]);
    expect(shown(view)).toEqual(["c"]);
  });

  it("selects with a press and keeps focus on the pressed tab", async () => {
    const view = await mountList(tabsOf());
    await view.user.press(view.getByRole("tab", { name: "Gamma" }));
    expect(selectedNames(view, "tab")).toEqual(["Gamma"]);
    expect(shown(view)).toEqual(["c"]);
    expect(await focusAfter(view, "{ArrowLeft}")).toBe("Beta");
  });

  it("walks a vertical list with Up and Down and stacks the tabs beside the panel", async () => {
    const view = await mountList(tabsOf({ orientation: "vertical" }));
    view.getByRole("tablist", { orientation: "vertical" });
    expect(await focusAfter(view, "{Tab}{Tab}")).toBe("Alpha");
    expect(await focusAfter(view, "{ArrowDown}")).toBe("Beta");
    expect(await focusAfter(view, "{ArrowRight}")).toBe("Beta");
    expect(await focusAfter(view, "{ArrowUp}")).toBe("Alpha");
    expect(await focusAfter(view, "{ArrowUp}")).toBe("Gamma");
  });

  it("mirrors Left and Right in a right-to-left locale", async () => {
    const view = await mountList(h(I18nProvider, { locale: "ar-EG" }, tabsOf()));
    expect(await focusAfter(view, "{Tab}{Tab}")).toBe("Alpha");
    expect(await focusAfter(view, "{ArrowLeft}")).toBe("Beta");
    expect(await focusAfter(view, "{ArrowRight}")).toBe("Alpha");
    expect(await focusAfter(view, "{ArrowRight}")).toBe("Gamma");
  });

  it("draws right-to-left tabs from the right, and selects the one drawn under a press", async () => {
    const view = await mountList(h(I18nProvider, { locale: "ar-EG" }, tabsOf()));
    expect(find(view, "Gamma").column).toBeLessThan(find(view, "Beta").column);
    expect(find(view, "Beta").column).toBeLessThan(find(view, "Alpha").column);
    await view.user.pointer(find(view, "Gamma"));
    expect(selectedNames(view, "tab")).toEqual(["Gamma"]);

    await view.rerender(h(I18nProvider, { locale: "en-US" }, tabsOf()));
    expect(find(view, "Alpha").column).toBeLessThan(find(view, "Beta").column);
    await view.user.pointer(find(view, "Beta"));
    expect(selectedNames(view, "tab")).toEqual(["Beta"]);
  });

  it("skips a disabled tab and cannot select it with a press", async () => {
    const view = await mountList(tabsOf({ disabledKeys: ["b"] }));
    expect(await focusAfter(view, "{Tab}{Tab}")).toBe("Alpha");
    expect(await focusAfter(view, "{ArrowRight}")).toBe("Gamma");
    await view.user.press(view.getByRole("tab", { name: "Beta" }));
    expect(selectedNames(view, "tab")).toEqual(["Gamma"]);
    expect(
      view
        .accessibility()
        .nodes.filter((node) => node.role === "tab")
        .find((node) => node.name === "Beta")?.state?.disabled,
    ).toBe(true);
  });

  it("disables every tab with isDisabled but keeps the selection", async () => {
    const view = await mountList(tabsOf({ isDisabled: true, defaultSelectedKey: "b" }));
    expect(selectedNames(view, "tab")).toEqual(["Beta"]);
    expect(shown(view)).toEqual(["b"]);
    expect(await focusAfter(view, "{Tab}{Tab}")).toBe("after");
    await view.user.press(view.getByRole("tab", { name: "Gamma" }));
    expect(selectedNames(view, "tab")).toEqual(["Beta"]);
  });

  it("is controlled by selectedKey", async () => {
    const seen: Key[] = [];
    function Controlled(): ReactElement {
      const [key, setKey] = useState<Key>("a");
      return h(
        "view",
        null,
        tabsOf({
          selectedKey: key,
          onSelectionChange: (next: Key) => {
            seen.push(next);
            setKey((before) => {
              const choices: [Key, Key] = [next, before];
              return at(choices, Number(next === "c"));
            });
          },
        }),
      );
    }
    const view = await mountList(h(Controlled));
    await view.user.keyboard("{Tab}{Tab}{ArrowRight}");
    expect(shown(view)).toEqual(["b"]);
    await view.user.keyboard("{ArrowRight}");
    // The parent refused "c": the selection did not move.
    expect(seen).toEqual(["b", "c"]);
    expect(selectedNames(view, "tab")).toEqual(["Beta"]);
    expect(shown(view)).toEqual(["b"]);
  });

  it("builds tabs from items and moves to a neighbour when the selected tab is removed", async () => {
    const view = await mountList(render(["a", "b", "c"]));
    expect(selectedNames(view, "tab")).toEqual(["B"]);
    await view.rerender(h("view", { className: "flex-col" }, render(["a", "c"])));
    expect(view.accessibility().nodes.filter((node) => node.role === "tab")).toHaveLength(2);
    expect(selectedNames(view, "tab")).toHaveLength(1);
    view.getByText("Body");
  });

  it("shows tabs whose keys end in half an emoji", async () => {
    const half = "smile \ud83d";
    const view = await mountList(
      h(
        Tabs,
        null,
        h(TabList, { "aria-label": "Cut" }, h(Tab, { id: half }, "Cut")),
        h(TabPanel, { id: half }, h("text", null, "Body")),
      ),
    );
    expect(selectedNames(view, "tab")).toEqual(["Cut"]);
    expect(view.queryByText("Body")).not.toBeNull();
  });

  it("shows a panel without an id for whichever tab is selected", async () => {
    const view = await mountList(
      h(
        Tabs,
        null,
        h(
          TabList,
          { "aria-label": "One" },
          h(Tab, { id: "a" }, "Alpha"),
          h(Tab, { id: "b" }, "Beta"),
        ),
        h(TabPanel, null, h("text", null, "Only panel")),
      ),
    );
    expect(view.getByText("Only panel")).toMatchObject({ text: "Only panel" });
    await view.user.keyboard("{Tab}{Tab}{ArrowRight}");
    expect(view.getByRole("tabpanel", { name: "Beta" })).toMatchObject({
      role: "tabpanel",
      name: "Beta",
    });
  });

  it("throws outside Tabs", async () => {
    await expect(mountList(h(TabList, null, h(Tab, { id: "a" }, "A")))).rejects.toThrow(
      /inside Tabs/u,
    );
  });
});
