import { createElement as h, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  ToggleButton,
  ToggleButtonContext,
  type ToggleButtonRenderProps,
} from "../../src/components/toggle-button/index.ts";
import { Provider, provide } from "../../src/components/shared/index.ts";
import doc from "../../../../showcase/src/docs/toggle-button/toggle-button.doc.tsx";
import { getFocused } from "../../src/direct-focus.ts";
import { defineLeafCells } from "./matrix.ts";
import { mount, unmountAll } from "./support.ts";

const stop = (id: string): ReactElement =>
  h("view", { key: id, id, focusable: true }, h("text", null, id));

const selectedNode = (view: Awaited<ReturnType<typeof mount>>, name: string) =>
  view.accessibility().nodes.find((node) => node.role === "button" && node.name === name);

function Controlled({ changes }: { changes: boolean[] }): ReactElement {
  const [on, setOn] = useState(false);
  return h(ToggleButton, {
    isSelected: on,
    onChange: (value) => {
      changes.push(value);
      setOn(changes.length > 1 ? value : false);
    },
    children: ({ isSelected }) => h("text", null, isSelected ? "on" : "off"),
  });
}

const flags = (values: ToggleButtonRenderProps) =>
  h(
    "text",
    null,
    Object.entries(values)
      .filter(
        ([name, set]) =>
          set && ["isHovered", "isPressed", "isFocused", "isFocusVisible"].includes(name),
      )
      .map(([name]) => name.slice(2).toLowerCase())
      .join("+") || "idle",
  );

describe("ToggleButton", () => {
  afterEach(unmountAll);
  defineLeafCells({
    doc,
    docFile: new URL(
      "../../../../showcase/src/docs/toggle-button/toggle-button.doc.tsx",
      import.meta.url,
    ).pathname,
    element: h(ToggleButton, { defaultSelected: true }, "Bold"),
    text: "Bold",
    token: "primary",
    property: "background",
    long: h(ToggleButton, null, "x".repeat(1000)),
  });

  it("toggles with Enter, Space and a click, and publishes the selected state", async () => {
    const changes: boolean[] = [];
    const view = await mount(h(ToggleButton, { onChange: (on) => changes.push(on) }, "Bold"));
    expect(selectedNode(view, "Bold")?.state).toMatchObject({ selected: false });
    await view.user.keyboard("{Enter}");
    expect(selectedNode(view, "Bold")?.state).toMatchObject({ selected: true });
    await view.user.keyboard(" ");
    await view.user.press(view.getByText("Bold"));
    expect(changes).toEqual([true, false, true]);
    view.getByRole("button", { name: "Bold" });
  });

  it("draws its label in brackets without colour, and keeps the selected state visible", async () => {
    const options = {
      styleEnvironment: { noColor: true, colorDepth: "monochrome" },
      painted: true,
    } as const;
    const off = await mount(h(ToggleButton, null, "Bold"), options);
    expect(off.frame()).toContain("[ Bold ]");
    const unselected = off.cell("Bold");
    const on = await mount(h(ToggleButton, { defaultSelected: true }, "Bold"), options);
    expect(on.frame()).toContain("[ Bold ]");
    expect(on.cell("Bold")).not.toEqual(unselected);
  });

  it("draws no brackets with colour", async () => {
    const view = await mount(h(ToggleButton, null, "Bold"));
    expect(view.frame()).not.toContain("[");
  });

  it("is controlled by isSelected and keeps the value until the parent changes it", async () => {
    const changes: boolean[] = [];
    const view = await mount(h(Controlled, { changes }));
    await view.user.keyboard("{Enter}");
    view.getByText("off");
    await view.user.keyboard("{Enter}");
    view.getByText("on");
    expect(changes).toEqual([true, true]);
  });

  it("reports hover, press and focus ring to className and children", async () => {
    const view = await mount(
      h("view", { className: "flex-col" }, stop("lead"), h(ToggleButton, { children: flags })),
    );
    await view.user.keyboard("{Tab}{Tab}");
    expect(view.getByText("focused+focusvisible")).toMatchObject({ text: "focused+focusvisible" });
    await view.user.keyboard("{Tab}");
    await view.user.hover(view.getByText("idle"));
    expect(view.getByText("hovered")).toMatchObject({ text: "hovered" });
    await view.user.pointer({ target: view.getByText("hovered"), action: "down" });
    expect(view.getByText("hovered+pressed+focused")).toMatchObject({
      text: "hovered+pressed+focused",
    });
    await view.user.pointer({ target: view.getByText("hovered+pressed+focused"), action: "up" });
  });

  it("disabled: no toggle, skipped by Tab, published disabled", async () => {
    const changes: boolean[] = [];
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        stop("lead"),
        h(ToggleButton, { isDisabled: true, onChange: (on) => changes.push(on) }, "Off"),
        stop("tail"),
      ),
    );
    await view.user.press(view.getByText("Off"));
    await view.user.keyboard("{Tab}{Tab}{Enter}");
    expect(getFocused()?.id).toBe("tail");
    expect(changes).toEqual([]);
    expect(selectedNode(view, "Off")?.state).toMatchObject({ disabled: true, selected: false });
  });

  it("takes className, style and children functions and slot context props", async () => {
    const seen: boolean[] = [];
    const view = await mount(
      h(
        Provider,
        { values: [provide(ToggleButtonContext, { slots: { bold: { defaultSelected: true } } })] },
        h(ToggleButton, {
          slot: "bold",
          className: (values) => (seen.push(values.isSelected), "bg-muted"),
          style: () => ({}),
          children: () => "Bold",
        }),
      ),
    );
    expect(seen.at(-1)).toBe(true);
    expect(selectedNode(view, "Bold")?.state).toMatchObject({ selected: true });
  });

  it("survives 200 rapid toggles with the right final state", async () => {
    const view = await mount(h(ToggleButton, null, "Bold"));
    for (let count = 0; count < 200; count += 1) await view.user.keyboard("{Enter}");
    expect(selectedNode(view, "Bold")?.state).toMatchObject({ selected: false });
  });
});
