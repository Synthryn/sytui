import { createElement as h, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { ToggleButton } from "../../src/components/toggle-button/index.ts";
import { ToggleButtonGroup } from "../../src/components/toggle-button-group/index.ts";
import doc from "../../../../showcase/src/docs/toggle-button-group/toggle-button-group.doc.tsx";
import { getFocused } from "../../src/direct-focus.ts";
import { defineLeafCells } from "./matrix.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const buttons = (): ReactElement[] =>
  ["bold", "italic", "underline"].map((id) => h(ToggleButton, { key: id, id }, id));

const selected = (view: Mounted): string[] =>
  view
    .accessibility()
    .nodes.filter((node) => (node.state?.selected ?? false) || node.state?.checked === true)
    .map((node) => node.name ?? "");

function Controlled(): ReactElement {
  const [keys, setKeys] = useState<Set<string>>(new Set(["italic"]));
  return h(
    ToggleButtonGroup,
    { "aria-label": "Style", selectedKeys: keys, onSelectionChange: setKeys },
    ...buttons(),
  );
}

describe("ToggleButtonGroup", () => {
  afterEach(unmountAll);
  defineLeafCells({
    doc,
    docFile: new URL(
      "../../../../showcase/src/docs/toggle-button-group/toggle-button-group.doc.tsx",
      import.meta.url,
    ).pathname,
    element: h(
      ToggleButtonGroup,
      { "aria-label": "G", defaultSelectedKeys: ["a"] },
      h(ToggleButton, { id: "a" }, "Alpha"),
    ),
    text: "Alpha",
    token: "primary",
    property: "background",
    long: h(
      ToggleButtonGroup,
      { "aria-label": "G" },
      h(ToggleButton, { id: "a" }, "x".repeat(1000)),
    ),
  });

  it("publishes a named group that parents its buttons", async () => {
    const view = await mount(h(ToggleButtonGroup, { "aria-label": "Style" }, ...buttons()));
    view.getByRole("radiogroup", { name: "Style" });
    const nodes = view.accessibility().nodes;
    const group = nodes.find((node) => node.role === "radiogroup");
    expect(nodes.filter((node) => node.parentId === group?.id)).toHaveLength(3);
  });

  it("single selection: one button at a time, pressing the selected one clears it", async () => {
    const log: string[][] = [];
    const view = await mount(
      h(
        ToggleButtonGroup,
        { "aria-label": "Style", onSelectionChange: (keys) => log.push([...keys]) },
        ...buttons(),
      ),
    );
    await view.user.keyboard("{Enter}");
    expect(selected(view)).toEqual(["bold"]);
    await view.user.keyboard("{ArrowRight}{Enter}");
    expect(selected(view)).toEqual(["italic"]);
    await view.user.keyboard("{Enter}");
    expect(selected(view)).toEqual([]);
    expect(log).toEqual([["bold"], ["italic"], []]);
  });

  it("multiple selection accumulates and disallowEmptySelection keeps the last", async () => {
    const view = await mount(
      h(
        ToggleButtonGroup,
        {
          "aria-label": "Style",
          selectionMode: "multiple",
          disallowEmptySelection: true,
          defaultSelectedKeys: ["bold"],
        },
        ...buttons(),
      ),
    );
    await view.user.press(view.getByText("italic"));
    expect(selected(view)).toEqual(["bold", "italic"]);
    await view.user.press(view.getByText("bold"));
    await view.user.press(view.getByText("italic"));
    expect(selected(view)).toEqual(["italic"]);
  });

  it("paints B bold, I italic and U underlined, and the selection styles the sample text", async () => {
    const view = await mount(h(doc.Demo), { columns: 40, rows: 8, painted: true });
    expect(view.cell("B")).toMatchObject({ bold: true });
    expect(view.cell("I")).toMatchObject({ italic: true });
    expect(view.cell("U")).toMatchObject({ underline: true });
    expect(view.cell("Sample text")).toMatchObject({ bold: true, italic: false, underline: false });
    await view.user.press(view.getByRole("button", { name: "Underline" }));
    await view.user.press(view.getByRole("button", { name: "Bold" }));
    expect(view.cell("Sample text")).toMatchObject({ bold: false, underline: true });
  });

  it("is controlled by selectedKeys", async () => {
    const view = await mount(h(Controlled));
    expect(selected(view)).toEqual(["italic"]);
    await view.user.press(view.getByText("underline"));
    expect(selected(view)).toEqual(["underline"]);
  });

  it("is one Tab stop: arrows move, Tab leaves and returns to the checked radio", async () => {
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        h(ToggleButtonGroup, { "aria-label": "Style" }, ...buttons()),
        h("view", { id: "tail", focusable: true }, h("text", null, "tail")),
      ),
    );
    view.getByRole("radiogroup", { name: "Style" });
    await view.user.keyboard("{ArrowRight}{Enter}{ArrowRight}");
    expect(getFocused()?.id).toBe("underline");
    await view.user.keyboard("{Tab}");
    expect(getFocused()?.id).toBe("tail");
    await view.user.keyboard("\u001b[Z");
    expect(getFocused()?.id).toBe("italic");
  });

  it("multiple selection keeps the group and button roles, with the same keys", async () => {
    const view = await mount(
      h(ToggleButtonGroup, { "aria-label": "Style", selectionMode: "multiple" }, ...buttons()),
    );
    view.getByRole("group", { name: "Style" });
    view.getByRole("button", { name: "italic" });
    await view.user.keyboard("{ArrowRight}");
    expect(getFocused()?.id).toBe("italic");
  });

  it("disabled group: no toggles, no Tab stops, buttons published disabled", async () => {
    const view = await mount(
      h(
        ToggleButtonGroup,
        { "aria-label": "Style", isDisabled: true, defaultSelectedKeys: ["bold"] },
        ...buttons(),
      ),
    );
    await view.user.press(view.getByText("italic"));
    await view.user.keyboard("{Tab}{Enter}");
    expect(getFocused()).toBeNull();
    expect(selected(view)).toEqual(["bold"]);
    const nodes = view.accessibility().nodes;
    expect(
      nodes.filter((node) => node.role === "radio").every((node) => node.state?.disabled),
    ).toBe(true);
  });

  it("lays out by orientation and passes render props to className", async () => {
    const seen: string[] = [];
    const view = await mount(
      h(
        ToggleButtonGroup,
        {
          "aria-label": "Style",
          orientation: "vertical",
          className: (values) => (
            seen.push(`${values.orientation}/${values.isDisabled}`),
            "flex flex-col"
          ),
        },
        ...buttons(),
      ),
    );
    expect(seen.at(-1)).toBe("vertical/false");
    const rows = view
      .frame()
      .split("\n")
      .filter((line) => line.trim() !== "");
    expect(rows).toHaveLength(3);
  });

  it("needs an id on a button inside a group", async () => {
    await expect(
      mount(h(ToggleButtonGroup, { "aria-label": "G" }, h(ToggleButton, null, "No id"))),
    ).rejects.toThrow(/needs an `id`/u);
  });
});
