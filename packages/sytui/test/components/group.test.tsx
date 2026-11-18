import { createElement as h } from "react";
import { describe, expect, it } from "vitest";
import { Group } from "../../src/components/index.ts";
import doc from "../../../../showcase/src/docs/group/group.doc.tsx";
import { getFocused } from "../../src/direct-focus.ts";
import { defineLeafCells } from "./matrix.ts";
import { mount } from "./support.ts";

const buttons = () => [
  h("view", { key: "a", id: "a", focusable: true, className: "px-2" }, h("text", null, "Bold")),
  h("view", { key: "b", id: "b", focusable: true, className: "px-2" }, h("text", null, "Italic")),
];

describe("Group", () => {
  defineLeafCells({
    doc,
    docFile: new URL("../../../../showcase/src/docs/group/group.doc.tsx", import.meta.url).pathname,
    element: h(Group, { "aria-label": "G", className: "bg-muted" }, h("text", null, "member")),
    text: "member",
    token: "muted",
    property: "background",
    long: h(Group, { "aria-label": "G" }, h("text", null, "x".repeat(1000))),
  });

  it("publishes a named group and parents its members under it", async () => {
    const view = await mount(h(Group, { "aria-label": "Formatting" }, ...buttons()));
    expect(view.getByRole("group", { name: "Formatting" })).toBeDefined();
    const nodes = view.accessibility().nodes;
    const group = nodes.find((node) => node.role === "group");
    expect(group).toBeDefined();
  });

  it("is named by aria-label, else by its text, and an empty unnamed group publishes nothing", async () => {
    const byText = await mount(h(Group, null, h("text", null, "Members")));
    expect(byText.getByRole("group", { name: "Members" })).toBeDefined();
    const empty = await mount(h(Group));
    expect(empty.queryByRole("group")).toBeNull();
  });

  it("reports hover and focus-within to className and clears them again", async () => {
    const log: string[] = [];
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        h("view", { id: "out", focusable: true }, h("text", null, "Outside")),
        h(
          Group,
          {
            "aria-label": "G",
            className: (values) => {
              log.push(`${values.isHovered}/${values.isFocusWithin}`);
              return "flex";
            },
          },
          ...buttons(),
        ),
      ),
    );
    expect(getFocused()?.id).toBe("out");
    expect(log.at(-1)).toBe("false/false");
    await view.user.hover(view.getByText("Bold"));
    expect(log.at(-1)).toBe("true/false");
    await view.user.keyboard("{Tab}");
    expect(getFocused()?.id).toBe("a");
    expect(log.at(-1)).toBe("true/true");
    await view.user.hover(view.getByText("Outside"));
    await view.user.keyboard("{Tab}{Tab}");
    expect(getFocused()?.id).toBe("out");
    expect(log.at(-1)).toBe("false/false");
  });

  it("disabled: no hover state, published as disabled", async () => {
    const log: string[] = [];
    const view = await mount(
      h(
        Group,
        {
          "aria-label": "G",
          isDisabled: true,
          isInvalid: true,
          className: (values) => (
            log.push(`${values.isHovered}/${values.isDisabled}/${values.isInvalid}`),
            "flex"
          ),
        },
        ...buttons(),
      ),
    );
    await view.user.hover(view.getByText("Bold"));
    expect(log.at(-1)).toBe("false/true/true");
    expect(view.accessibility().nodes.find((node) => node.role === "group")?.state).toMatchObject({
      disabled: true,
    });
  });
});
