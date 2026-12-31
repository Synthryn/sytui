import { createElement as h, type ReactElement } from "react";
import type { Key, Selection } from "react-stately";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { Checkbox } from "../../src/components/checkbox/index.ts";
import { GridList, GridListItem } from "../../src/components/grid-list/index.ts";
import { componentThemeCss } from "../../src/components/shared/tokens.ts";
import { I18nProvider } from "../../src/components/shared/i18n.ts";
import {
  focusAfter,
  focusedText,
  FRUIT,
  mountList,
  rootProps,
  selectedNames,
} from "./list-support.ts";
import doc from "../../../../showcase/src/docs/grid-list/grid-list.doc.tsx";
import itemDoc from "../../../../showcase/src/docs/grid-list/grid-list-item.doc.tsx";
import { checkDoc } from "./check-doc.ts";
import { defineLeafCells } from "./matrix.ts";
import { cellOf, keysOf } from "./grid-support.ts";
import { mount, unmountAll } from "./support.ts";

const docPath = (name: string): string =>
  new URL(`../../../../showcase/src/docs/grid-list/${name}.doc.tsx`, import.meta.url).pathname;

const rows = (): ReactElement[] =>
  FRUIT.map((name) =>
    h(
      GridListItem,
      { id: name.toLowerCase(), key: name, textValue: name },
      h("text", null, name),
      h(Button, { "aria-label": `Open ${name}` }, `Open${name[0]}`),
      h(Button, { "aria-label": `Drop ${name}` }, `Drop${name[0]}`),
    ),
  );

describe("GridList", () => {
  afterEach(unmountAll);
  defineLeafCells({
    doc,
    docFile: docPath("grid-list"),
    element: h(
      GridList,
      { "aria-label": "Fruit", defaultSelectedKeys: ["a"], selectionMode: "single" },
      h(GridListItem, { id: "a" }, "Alpha"),
    ),
    text: "Alpha",
    token: "accent",
    property: "background",
    long: h(GridList, { "aria-label": "L" }, h(GridListItem, { id: "a" }, "x".repeat(1000))),
  });

  it("documents GridListItem", async () => {
    expect((await checkDoc(itemDoc, docPath("grid-list-item"))).size).toBeGreaterThan(0);
  });

  it("publishes multiselectable only for multiple selection", async () => {
    const single = await mountList(
      h(GridList, { "aria-label": "Fruit", selectionMode: "single" }, ...rows()),
    );
    expect(single.queryByRole("grid", { name: "Fruit", multiselectable: true })).toBeNull();
    const multiple = await mountList(
      h(GridList, { "aria-label": "Fruit", selectionMode: "multiple" }, ...rows()),
    );
    multiple.getByRole("grid", { name: "Fruit", multiselectable: true });
  });

  it("publishes grid, rows and gridcells", async () => {
    const view = await mountList(h(GridList, { "aria-label": "Fruit" }, ...rows()));
    view.getByRole("grid", { name: "Fruit" });
    expect(view.accessibility().nodes.filter((node) => node.role === "row")).toHaveLength(5);
    expect(view.accessibility().nodes.filter((node) => node.role === "gridcell")).toHaveLength(5);
  });

  it("names a row and its cell by textValue, without the text of its buttons", async () => {
    const view = await mountList(h(GridList, { "aria-label": "Fruit" }, ...rows()));
    const namesOf = (role: string): (string | undefined)[] =>
      view
        .accessibility()
        .nodes.filter((node) => node.role === role)
        .map((node) => node.name);
    expect(namesOf("row")).toEqual(FRUIT);
    expect(namesOf("gridcell")).toEqual(FRUIT);
  });

  it("is one Tab stop; arrows move between rows; Left and Right walk the row's buttons", async () => {
    const view = await mountList(h(GridList, { "aria-label": "Fruit" }, ...rows()));
    expect(await focusAfter(view, "{Tab}{Tab}")).toContain("Apple");
    expect(await focusAfter(view, "{ArrowRight}")).toBe("[OpenA]");
    expect(await focusAfter(view, "{ArrowRight}")).toBe("[DropA]");
    expect(await focusAfter(view, "{ArrowRight}")).toBe("[DropA]");
    expect(await focusAfter(view, "{ArrowLeft}")).toBe("[OpenA]");
    expect(await focusAfter(view, "{ArrowLeft}")).toContain("Apple");
    expect(await focusAfter(view, "{ArrowLeft}")).toContain("Apple");
    expect(await focusAfter(view, "{ArrowDown}")).toContain("Banana");
    await view.user.keyboard("{ArrowRight}");
    expect(focusedText()).toBe("[OpenB]");
    expect(await focusAfter(view, "{ArrowDown}")).toContain("Cherry");
    expect(await focusAfter(view, "{Tab}")).toBe("after");
    expect(await focusAfter(view, "{Shift+Tab}")).toContain("Cherry");
  });

  it("mirrors Left and Right in a right-to-left locale", async () => {
    const view = await mountList(
      h(I18nProvider, { locale: "ar-EG" }, h(GridList, { "aria-label": "Fruit" }, ...rows())),
    );
    await view.user.keyboard("{Tab}{Tab}");
    expect(await focusAfter(view, "{ArrowLeft}")).toBe("[OpenA]");
    expect(await focusAfter(view, "{ArrowRight}")).toContain("Apple");
  });

  it("the selection checkbox selects the row and is off the Tab walk", async () => {
    const log: Selection[] = [];
    const view = await mountList(
      h(
        GridList,
        {
          "aria-label": "Fruit",
          selectionMode: "multiple",
          onSelectionChange: (keys) => log.push(keys),
        },
        ...FRUIT.map((name) =>
          h(
            GridListItem,
            { id: name, key: name, textValue: name, "aria-label": name },
            h(Checkbox, { slot: "selection" }),
            h("text", null, name),
          ),
        ),
      ),
    );
    await view.user.keyboard("{Tab}{Tab}");
    expect(await focusAfter(view, "{Tab}")).toBe("after");
    await view.user.keyboard("{Shift+Tab}{ArrowRight}");
    expect(focusedText()).toBe("[ ]");
    await view.user.keyboard("{Space}");
    expect(selectedNames(view, "row")).toEqual(["Apple"]);
    expect(log.map(keysOf)).toEqual([["Apple"]]);
    expect(rootProps("grid")["aria-multiselectable"]).toBe(true);
    await view.user.pointer(cellOf(view, "Cherry", "[ ]"));
    expect(selectedNames(view, "row")).toEqual(["Apple", "Cherry"]);
  });

  it("a press on a row selects it; a press on its button only presses the button", async () => {
    const pressed: string[] = [];
    const view = await mountList(
      h(
        GridList,
        { "aria-label": "Fruit", selectionMode: "single" },
        h(
          GridListItem,
          { id: "a", textValue: "Alpha" },
          h("text", null, "Alpha"),
          h(Button, { "aria-label": "Go", onPress: () => pressed.push("go") }, "Go"),
        ),
        h(GridListItem, { id: "b", textValue: "Beta" }, "Beta"),
      ),
    );
    await view.user.press(view.getByRole("button", { name: "Go" }));
    expect(pressed).toEqual(["go"]);
    expect(selectedNames(view, "row")).toEqual([]);
    expect(focusedText()).toBe("Go");
    await view.user.press(view.getByText("Beta"));
    expect(selectedNames(view, "row")).toEqual(["Beta"]);
    // The focused row follows the pointer: the next Tab round trip returns to it.
    expect(await focusAfter(view, "{ArrowUp}")).toContain("Alpha");
  });

  it("a click on a hover-styled button in a row presses the button", async () => {
    const pressed: string[] = [];
    const view = await mount(
      h(
        GridList,
        { "aria-label": "Fruit" },
        h(
          GridListItem,
          { id: "a", textValue: "Alpha" },
          h("text", null, "Alpha"),
          h(
            Button,
            {
              "aria-label": "Go",
              className: "bg-primary data-[hovered]:bg-primary/80",
              onPress: () => pressed.push("go"),
            },
            "Go",
          ),
        ),
      ),
      { tailwind: { theme: componentThemeCss() } },
    );
    await view.user.press(view.getByRole("button", { name: "Go" }));
    expect(pressed).toEqual(["go"]);
  });

  it("Enter and a press run onAction of the grid and of the row", async () => {
    const actions: Key[] = [];
    const own: string[] = [];
    const view = await mountList(
      h(
        GridList,
        { "aria-label": "Fruit", onAction: (key) => actions.push(key) },
        h(GridListItem, { id: "a", onAction: () => own.push("a") }, "Alpha"),
        h(GridListItem, { id: "b" }, "Beta"),
      ),
    );
    await view.user.keyboard("{Tab}{Tab}{Enter}{ArrowDown}{Enter}");
    expect(actions).toEqual(["a", "b"]);
    expect(own).toEqual(["a"]);
    await view.user.press(view.getByText("Beta"));
    expect(actions).toEqual(["a", "b", "b"]);
  });

  it("runs the action on a double click in replace mode, but not on a row's button", async () => {
    const actions: Key[] = [];
    const view = await mountList(
      h(
        GridList,
        {
          "aria-label": "Fruit",
          selectionMode: "single",
          selectionBehavior: "replace",
          onAction: (key) => actions.push(key),
        },
        ...rows(),
      ),
    );
    await view.user.press(view.getByText("Banana"));
    expect(actions).toEqual([]);
    await view.user.dblClick(view.getByRole("button", { name: "Open Cherry" }));
    expect(actions).toEqual([]);
    await view.user.dblClick(view.getByText("Banana"));
    expect(actions).toEqual(["banana"]);
  });

  it("renders renderEmptyState while empty", async () => {
    const view = await mountList(
      h(GridList, {
        "aria-label": "Nothing",
        renderEmptyState: () => "Nothing here",
        children: [],
      }),
    );
    expect(view.getByText("Nothing here")).toMatchObject({ text: "Nothing here" });
  });
});
