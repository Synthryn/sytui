import { createElement as h, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Checkbox } from "../../src/components/checkbox/index.ts";
import { CheckboxGroup } from "../../src/components/checkbox-group/index.ts";
import doc from "../../../../showcase/src/docs/checkbox-group/checkbox-group.doc.tsx";
import { FieldError } from "../../src/components/field-error/index.ts";
import { Label } from "../../src/components/label/index.ts";
import { Separator } from "../../src/components/separator/index.ts";
import { Text } from "../../src/components/text/index.ts";
import { getFocused } from "../../src/direct-focus.ts";
import { defineLeafCells } from "./matrix.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

/** Adjacent texts of a row paint as one span, so a label is found by substring. */
const at = (view: Mounted, text: string) => view.getByText(text, { exact: false });
const checked = (view: Mounted, name: string) =>
  view.accessibility().nodes.find((node) => node.role === "checkbox" && node.name === name)?.state
    .checked;

const boxes = () => [
  h(Checkbox, { key: "a", id: "a", value: "a" }, "Alpha"),
  h(Checkbox, { key: "b", id: "b", value: "b" }, "Beta"),
  h(Checkbox, { key: "c", id: "c", value: "c" }, "Gamma"),
];

function Controlled() {
  const [value, setValue] = useState<string[]>([]);
  return h(CheckboxGroup, { "aria-label": "Cycle", value, onChange: setValue }, ...boxes());
}

describe("CheckboxGroup", () => {
  defineLeafCells({
    doc,
    docFile: new URL(
      "../../../../showcase/src/docs/checkbox-group/checkbox-group.doc.tsx",
      import.meta.url,
    ).pathname,
    element: h(CheckboxGroup, { "aria-label": "Letters" }, h(Checkbox, { value: "a" }, "Alpha")),
    text: "Alpha",
    themeLabel: "Alpha",
    token: "foreground",
    long: h(CheckboxGroup, { "aria-label": "Long" }, h(Checkbox, { value: "a" }, "x".repeat(1000))),
  });

  afterEach(unmountAll);

  it("publishes a group named by its Label and parents its checkboxes under it", async () => {
    const view = await mount(h(CheckboxGroup, null, h(Label, null, "Letters"), ...boxes()));
    view.getByRole("group", { name: "Letters" });
    const nodes = view.accessibility().nodes;
    const group = nodes.find((node) => node.role === "group");
    const members = nodes.filter((node) => node.role === "checkbox");
    expect(members).toHaveLength(3);
    expect(members.every((node) => node.parentId === group?.id)).toBe(true);
  });

  it("accepts a bare Text beside the named description slot", async () => {
    const view = await mount(
      h(CheckboxGroup, { "aria-label": "Letters" }, h(Text, null, "Plain note")),
    );
    expect(view.getByText("Plain note")).toMatchObject({ text: "Plain note" });
  });

  it("names the group by aria-label and describes it by its description Text", async () => {
    const view = await mount(
      h(
        CheckboxGroup,
        { "aria-label": "Letters" },
        h(Text, { slot: "description" }, "Pick any"),
        ...boxes(),
      ),
    );
    const group = view.accessibility().nodes.find((node) => node.role === "group");
    expect(group?.name).toBe("Letters");
    expect(group?.description).toBe("Pick any");
  });

  it("collects the values of the toggled checkboxes through onChange", async () => {
    const seen: string[][] = [];
    const view = await mount(
      h(
        CheckboxGroup,
        { "aria-label": "Letters", onChange: (value) => seen.push(value) },
        ...boxes(),
      ),
    );
    await view.user.press(at(view, "Alpha"));
    await view.user.press(at(view, "Gamma"));
    await view.user.press(at(view, "Alpha"));
    expect(seen).toEqual([["a"], ["a", "c"], ["c"]]);
    expect(checked(view, "Alpha")).toBe(false);
    expect(checked(view, "Gamma")).toBe(true);
  });

  it("starts from defaultValue and follows a controlled value", async () => {
    const view = await mount(
      h(CheckboxGroup, { "aria-label": "Letters", defaultValue: ["b"] }, ...boxes()),
    );
    expect(checked(view, "Beta")).toBe(true);
    expect(checked(view, "Alpha")).toBe(false);
    await view.rerender(
      h(CheckboxGroup, { "aria-label": "Letters", value: ["a", "c"] }, ...boxes()),
    );
    expect(checked(view, "Alpha")).toBe(true);
    expect(checked(view, "Beta")).toBe(false);
    await view.user.press(at(view, "Beta"));
    expect(checked(view, "Beta")).toBe(false);
  });

  it("puts a Tab stop on each checkbox and toggles the focused one with Space", async () => {
    const seen: string[][] = [];
    const view = await mount(
      h(
        CheckboxGroup,
        { "aria-label": "Letters", onChange: (value) => seen.push(value) },
        ...boxes(),
      ),
    );
    expect(getFocused()?.id).toBe("a");
    await view.user.keyboard("{Tab}{Tab}");
    expect(getFocused()?.id).toBe("b");
    await view.user.keyboard("{Space}");
    expect(seen).toEqual([["b"]]);
    await view.user.keyboard("{Tab}");
    expect(getFocused()?.id).toBe("c");
  });

  it("pressing the Label focuses the first checkbox", async () => {
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        h("view", { id: "lead", focusable: true }, h("text", null, "Lead")),
        h(CheckboxGroup, null, h(Label, null, "Letters"), ...boxes()),
      ),
    );
    expect(getFocused()?.id).toBe("lead");
    await view.user.press(view.getByText("Letters"));
    expect(getFocused()?.id).toBe("a");
  });

  it("disabled: every checkbox is skipped and published disabled", async () => {
    const seen: string[][] = [];
    const view = await mount(
      h(
        CheckboxGroup,
        { "aria-label": "Letters", isDisabled: true, onChange: (value) => seen.push(value) },
        ...boxes(),
      ),
    );
    await view.user.press(at(view, "Alpha"));
    expect(seen).toEqual([]);
    const nodes = view.accessibility().nodes;
    expect(
      nodes.filter((node) => node.role === "checkbox").every((node) => node.state.disabled),
    ).toBe(true);
    expect(nodes.find((node) => node.role === "group")?.state.disabled).toBe(true);
  });

  it("read only: checkboxes keep focus but never change", async () => {
    const seen: string[][] = [];
    const view = await mount(
      h(
        CheckboxGroup,
        {
          "aria-label": "Letters",
          isReadOnly: true,
          defaultValue: ["a"],
          onChange: (value) => seen.push(value),
        },
        ...boxes(),
      ),
    );
    expect(getFocused()?.id).toBe("a");
    await view.user.keyboard("{Space}");
    await view.user.press(at(view, "Beta"));
    expect(seen).toEqual([]);
    expect(checked(view, "Alpha")).toBe(true);
  });

  it("invalid: the group and its checkboxes report it and FieldError renders", async () => {
    const log: string[] = [];
    const view = await mount(
      h(
        CheckboxGroup,
        {
          "aria-label": "Letters",
          isInvalid: true,
          className: (values) => (log.push(`${values.isInvalid}`), "flex-col"),
        },
        h(
          Checkbox,
          { value: "a", className: (values) => (log.push(`box:${values.isInvalid}`), "") },
          "Alpha",
        ),
        h(FieldError, null, "Pick one"),
      ),
    );
    expect(log).toContain("true");
    expect(log).toContain("box:true");
    view.getByText("Pick one");
  });

  it("a checkbox without a value throws inside a group", async () => {
    await expect(
      mount(h(CheckboxGroup, { "aria-label": "Letters" }, h(Checkbox, null, "Alpha"))),
    ).rejects.toThrow(/needs a value/u);
  });

  it("reports focus-within to className", async () => {
    const log: string[] = [];
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        h("view", { focusable: true }, h("text", null, "Lead")),
        h(
          CheckboxGroup,
          {
            "aria-label": "Letters",
            className: (values) => (log.push(`${values.isFocusWithin}`), "flex-col"),
          },
          ...boxes(),
        ),
      ),
    );
    expect(log.at(-1)).toBe("false");
    await view.user.keyboard("{Tab}{Tab}");
    expect(log.at(-1)).toBe("true");
  });

  it("takes className and children as functions of the render values", async () => {
    const view = await mount(
      h(CheckboxGroup, {
        "aria-label": "Letters",
        isRequired: true,
        className: (values) => `flex-col ${values.isRequired}`,
        children: (values) => h("text", null, `required-${values.isRequired}`),
      }),
    );
    expect(view.getByText("required-true")).toMatchObject({ text: "required-true" });
  });

  it("ends rapid toggling on the right values", async () => {
    const view = await mount(h(CheckboxGroup, { "aria-label": "Letters" }, ...boxes()));
    for (let index = 0; index < 100; index += 1) await view.user.keyboard("{Space}");
    expect(checked(view, "Alpha")).toBe(false);
    await view.user.keyboard("{Space}");
    expect(checked(view, "Alpha")).toBe(true);
  });

  it("mounts and unmounts 100 times with a controlled parent", async () => {
    const alternate = [null, h(Controlled)];
    const view = await mount(h("view", null, h(Controlled)));
    for (let index = 0; index < 100; index += 1) {
      await view.rerender(h("view", null, alternate[index % 2]));
    }
    await view.rerender(h("view", null, h(Controlled)));
    expect(view.getByRole("group", { name: "Cycle" })).toMatchObject({
      role: "group",
      name: "Cycle",
    });
  });

  it("is as wide as its widest item, so a separator inside it does not span the screen", async () => {
    const view = await mount(
      h(
        "view",
        { className: "flex flex-col" },
        h(
          CheckboxGroup,
          { "aria-label": "Toppings" },
          h(Checkbox, { value: "a" }, "Ham"),
          h(Separator, null),
          h(Checkbox, { value: "b" }, "Pineapple"),
        ),
      ),
      { columns: 40, rows: 6 },
    );
    const lines = view.frame().split("\n");
    const widest = lines.find((line) => line.includes("Pineapple"));
    const rule = lines.find((line) => line.includes("\u2500"));
    expect(rule?.trimEnd().length).toBe(widest?.trimEnd().length);
  });
});
