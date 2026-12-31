import { createElement as h, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Radio, RadioGroup } from "../../src/components/radio-group/index.ts";
import radioDoc from "../../../../showcase/src/docs/radio-group/radio.doc.tsx";
import groupDoc from "../../../../showcase/src/docs/radio-group/radio-group.doc.tsx";
import { FieldError } from "../../src/components/field-error/index.ts";
import { Text } from "../../src/components/text/index.ts";
import { Label } from "../../src/components/label/index.ts";
import { getFocused } from "../../src/direct-focus.ts";
import { defineLeafCells } from "./matrix.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";
import { PixelRouteContext } from "../../src/components/shared/route.ts";
import { mountedInstances } from "./media-support.ts";

/** Adjacent texts of a row paint as one span, so a label is found by substring. */
const at = (view: Mounted, text: string) => view.getByText(text, { exact: false });
const radios = (view: Mounted) =>
  view.accessibility().nodes.filter((node) => node.role === "radio");
const checkedNames = (view: Mounted) =>
  radios(view)
    .filter((node) => node.state.checked === true)
    .map((node) => node.name);

const choices = () => [
  h(Radio, { key: "a", id: "a", value: "a" }, "Alpha"),
  h(Radio, { key: "b", id: "b", value: "b" }, "Beta"),
  h(Radio, { key: "c", id: "c", value: "c" }, "Gamma"),
];

const withLead = (group: ReturnType<typeof h>) =>
  h(
    "view",
    { className: "flex-col" },
    h("view", { id: "lead", focusable: true }, h("text", null, "Lead")),
    group,
    h("view", { id: "tail", focusable: true }, h("text", null, "Tail")),
  );

function Controlled() {
  const [value, setValue] = useState<string | null>(null);
  return h(RadioGroup, { "aria-label": "Cycle", value, onChange: setValue }, ...choices());
}

const groupFile = new URL(
  "../../../../showcase/src/docs/radio-group/radio-group.doc.tsx",
  import.meta.url,
).pathname;
const radioFile = new URL(
  "../../../../showcase/src/docs/radio-group/radio.doc.tsx",
  import.meta.url,
).pathname;

describe("RadioGroup", () => {
  defineLeafCells({
    doc: groupDoc,
    docFile: groupFile,
    element: h(RadioGroup, { "aria-label": "Letters" }, h(Radio, { value: "a" }, "Alpha")),
    text: "Alpha",
    themeLabel: "Alpha",
    token: "foreground",
    long: h(RadioGroup, { "aria-label": "Long" }, h(Radio, { value: "a" }, "x".repeat(1000))),
  });

  afterEach(unmountAll);

  it("publishes a radiogroup named by its Label with its radios under it", async () => {
    const view = await mount(h(RadioGroup, null, h(Label, null, "Letters"), ...choices()));
    view.getByRole("radiogroup", { name: "Letters" });
    const nodes = view.accessibility().nodes;
    const group = nodes.find((node) => node.role === "radiogroup");
    expect(radios(view)).toHaveLength(3);
    expect(radios(view).every((node) => node.parentId === group?.id)).toBe(true);
    view.getByRole("radio", { name: "Alpha" });
  });

  it("selects on click and reports the value", async () => {
    const seen: string[] = [];
    const view = await mount(
      h(
        RadioGroup,
        { "aria-label": "Letters", onChange: (value) => seen.push(value) },
        ...choices(),
      ),
    );
    await view.user.press(at(view, "Beta"));
    expect(seen).toEqual(["b"]);
    expect(checkedNames(view)).toEqual(["Beta"]);
    await view.user.press(at(view, "Gamma"));
    expect(checkedNames(view)).toEqual(["Gamma"]);
  });

  it("starts from defaultValue and follows a controlled value", async () => {
    const view = await mount(
      h(RadioGroup, { "aria-label": "Letters", defaultValue: "b" }, ...choices()),
    );
    expect(checkedNames(view)).toEqual(["Beta"]);
    await view.rerender(h(RadioGroup, { "aria-label": "Letters", value: "c" }, ...choices()));
    expect(checkedNames(view)).toEqual(["Gamma"]);
    await view.user.press(at(view, "Alpha"));
    expect(checkedNames(view)).toEqual(["Gamma"]);
  });

  it("Space selects the focused radio and Enter does not", async () => {
    const seen: string[] = [];
    const view = await mount(
      withLead(
        h(
          RadioGroup,
          { "aria-label": "Letters", onChange: (value) => seen.push(value) },
          ...choices(),
        ),
      ),
    );
    await view.user.keyboard("{Tab}{Tab}");
    expect(getFocused()?.id).toBe("a");
    await view.user.keyboard("{Enter}");
    expect(seen).toEqual([]);
    await view.user.keyboard("{Space}");
    expect(seen).toEqual(["a"]);
  });

  it("is one Tab stop: first radio when none is selected, the selected one otherwise", async () => {
    const view = await mount(withLead(h(RadioGroup, { "aria-label": "Letters" }, ...choices())));
    await view.user.keyboard("{Tab}{Tab}");
    expect(getFocused()?.id).toBe("a");
    await view.user.keyboard("{Tab}");
    expect(getFocused()?.id).toBe("tail");
    await view.user.keyboard("{Tab}");
    expect(getFocused()?.id).toBe("lead");

    const selected = await mount(
      withLead(h(RadioGroup, { "aria-label": "Letters", defaultValue: "b" }, ...choices())),
    );
    await selected.user.keyboard("{Tab}{Tab}");
    expect(getFocused()?.id).toBe("b");
    await selected.user.keyboard("{Tab}");
    expect(getFocused()?.id).toBe("tail");
  });

  it("Shift+Tab enters at the selected radio too", async () => {
    const view = await mount(
      withLead(h(RadioGroup, { "aria-label": "Letters", defaultValue: "b" }, ...choices())),
    );
    await view.user.keyboard("{Tab}{Tab}{Tab}");
    expect(getFocused()?.id).toBe("tail");
    await view.user.keyboard("\u001b[Z");
    expect(getFocused()?.id).toBe("b");
  });

  it("arrow keys move focus and selection, wrapping at both ends", async () => {
    const seen: string[] = [];
    const view = await mount(
      withLead(
        h(
          RadioGroup,
          { "aria-label": "Letters", defaultValue: "a", onChange: (value) => seen.push(value) },
          ...choices(),
        ),
      ),
    );
    await view.user.keyboard("{Tab}{Tab}");
    await view.user.keyboard("{ArrowDown}");
    expect(getFocused()?.id).toBe("b");
    expect(checkedNames(view)).toEqual(["Beta"]);
    await view.user.keyboard("{ArrowRight}");
    expect(getFocused()?.id).toBe("c");
    await view.user.keyboard("{ArrowDown}");
    expect(getFocused()?.id).toBe("a");
    expect(checkedNames(view)).toEqual(["Alpha"]);
    await view.user.keyboard("{ArrowUp}");
    expect(getFocused()?.id).toBe("c");
    await view.user.keyboard("{ArrowLeft}");
    expect(getFocused()?.id).toBe("b");
    expect(seen).toEqual(["b", "c", "a", "c", "b"]);
  });

  it("arrow keys skip disabled radios", async () => {
    const view = await mount(
      withLead(
        h(
          RadioGroup,
          { "aria-label": "Letters", defaultValue: "a" },
          h(Radio, { id: "a", value: "a" }, "Alpha"),
          h(Radio, { id: "b", value: "b", isDisabled: true }, "Beta"),
          h(Radio, { id: "c", value: "c" }, "Gamma"),
        ),
      ),
    );
    await view.user.keyboard("{Tab}{Tab}");
    await view.user.keyboard("{ArrowDown}");
    expect(getFocused()?.id).toBe("c");
    expect(checkedNames(view)).toEqual(["Gamma"]);
  });

  it("keeps the tab stop on the radio focused last when nothing is selected", async () => {
    const view = await mount(
      withLead(h(RadioGroup, { "aria-label": "Letters", isReadOnly: true }, ...choices())),
    );
    await view.user.keyboard("{Tab}{Tab}");
    await view.user.keyboard("{ArrowDown}");
    expect(getFocused()?.id).toBe("b");
    await view.user.keyboard("{Tab}");
    expect(getFocused()?.id).toBe("tail");
    await view.user.keyboard("\u001b[Z");
    expect(getFocused()?.id).toBe("b");
  });

  it("lays out per orientation and publishes it to className", async () => {
    const log: string[] = [];
    const view = await mount(
      h(
        RadioGroup,
        {
          "aria-label": "Size",
          orientation: "horizontal",
          className: (values) => (log.push(values.orientation), String(values.defaultClassName)),
        },
        ...choices(),
      ),
    );
    expect(log.at(-1)).toBe("horizontal");
    view.getByRole("radiogroup", { name: "Size", orientation: "horizontal" });
    expect(view.frame()).toMatch(/Alpha.*Beta/u);
  });

  it.each([
    ["horizontal", "translate-y-0"],
    ["vertical", "-translate-y-[5px]"],
  ] as const)("shifts the label of a %s group by %s on pixels", async (orientation, shift) => {
    await mount(
      h(
        PixelRouteContext.Provider,
        { value: true },
        h(RadioGroup, { orientation }, h(Label, { id: "label" }, "Plan"), ...choices()),
      ),
    );
    const label = mountedInstances().find((instance) => instance.props["id"] === "label");
    // The last class of a kind wins.
    expect(
      String(label?.props["className"])
        .match(/-?translate-y-\S+/gu)
        ?.at(-1),
    ).toBe(shift);
  });

  it("pressing the Label focuses a radio of the group", async () => {
    const view = await mount(
      withLead(h(RadioGroup, null, h(Label, null, "Letters"), ...choices())),
    );
    await view.user.press(view.getByText("Letters"));
    expect(getFocused()?.id).toBe("a");
  });

  it("disabled: nothing selects and the radios are published disabled", async () => {
    const seen: string[] = [];
    const view = await mount(
      h(
        RadioGroup,
        { "aria-label": "Letters", isDisabled: true, onChange: (value) => seen.push(value) },
        ...choices(),
      ),
    );
    await view.user.press(at(view, "Beta"));
    expect(seen).toEqual([]);
    expect(radios(view).every((node) => node.state.disabled)).toBe(true);
    expect(
      view.accessibility().nodes.find((node) => node.role === "radiogroup")?.state.disabled,
    ).toBe(true);
  });

  it("read only: radios take focus but the selection never changes", async () => {
    const seen: string[] = [];
    const view = await mount(
      withLead(
        h(
          RadioGroup,
          {
            "aria-label": "Letters",
            isReadOnly: true,
            defaultValue: "a",
            onChange: (value) => seen.push(value),
          },
          ...choices(),
        ),
      ),
    );
    await view.user.keyboard("{Tab}");
    await view.user.keyboard("{ArrowDown}");
    await view.user.keyboard("{Space}");
    await view.user.press(at(view, "Gamma"));
    expect(seen).toEqual([]);
    expect(checkedNames(view)).toEqual(["Alpha"]);
  });

  it("invalid: group and radios report it and FieldError renders", async () => {
    const log: string[] = [];
    const view = await mount(
      h(
        RadioGroup,
        {
          "aria-label": "Letters",
          isInvalid: true,
          isRequired: true,
          className: (values) => (log.push(`${values.isInvalid}/${values.isRequired}`), "flex-col"),
        },
        h(
          Radio,
          {
            value: "a",
            className: (values) => (log.push(`radio:${values.isInvalid}/${values.isRequired}`), ""),
          },
          "Alpha",
        ),
        h(FieldError, null, "Choose one"),
      ),
    );
    expect(log).toContain("true/true");
    expect(log).toContain("radio:true/true");
    view.getByText("Choose one");
    const group = view.accessibility().nodes.find((node) => node.role === "radiogroup");
    expect(group?.state).toMatchObject({ invalid: true, required: true });
  });

  it("accepts a bare Text beside the named description slot", async () => {
    const view = await mount(
      h(RadioGroup, { "aria-label": "Letters" }, h(Text, null, "Plain note"), ...choices()),
    );
    expect(view.getByText("Plain note")).toMatchObject({ text: "Plain note" });
  });

  it("a Radio outside a RadioGroup throws", async () => {
    await expect(mount(h(Radio, { value: "a" }, "Alpha"))).rejects.toThrow(/inside a RadioGroup/u);
  });

  it("reports focus-within to className", async () => {
    const log: string[] = [];
    const view = await mount(
      withLead(
        h(
          RadioGroup,
          {
            "aria-label": "Letters",
            className: (values) => (log.push(`${values.isFocusWithin}`), "flex-col"),
          },
          ...choices(),
        ),
      ),
    );
    expect(log.at(-1)).toBe("false");
    await view.user.keyboard("{Tab}{Tab}");
    expect(log.at(-1)).toBe("true");
  });

  it("takes className and children as functions of the render values", async () => {
    const view = await mount(
      h(RadioGroup, {
        "aria-label": "Letters",
        children: (values) => h("text", null, `vertical-${values.orientation === "vertical"}`),
      }),
    );
    expect(view.getByText("vertical-true")).toMatchObject({ text: "vertical-true" });
  });

  it("ends 100 rapid arrow presses on the right radio", async () => {
    const view = await mount(
      withLead(h(RadioGroup, { "aria-label": "Letters", defaultValue: "a" }, ...choices())),
    );
    await view.user.keyboard("{Tab}{Tab}");
    for (let index = 0; index < 100; index += 1) await view.user.keyboard("{ArrowDown}");
    // 100 steps over 3 radios from the first land on the second.
    expect(getFocused()?.id).toBe("b");
    expect(checkedNames(view)).toEqual(["Beta"]);
  });

  it("mounts and unmounts 100 times with a controlled parent", async () => {
    const alternate = [null, h(Controlled)];
    const view = await mount(h("view", null, h(Controlled)));
    for (let index = 0; index < 100; index += 1) {
      await view.rerender(h("view", null, alternate[index % 2]));
    }
    await view.rerender(h("view", null, h(Controlled)));
    expect(view.getByRole("radiogroup", { name: "Cycle" })).toMatchObject({
      role: "radiogroup",
      name: "Cycle",
    });
  });
});

describe("Radio", () => {
  defineLeafCells({
    doc: radioDoc,
    docFile: radioFile,
    element: h(
      RadioGroup,
      { "aria-label": "Letters" },
      h(
        Radio,
        { value: "a", className: (values) => `${values.defaultClassName} text-primary` },
        "Alpha",
      ),
    ),
    text: "Alpha",
    themeLabel: "Alpha",
    token: "primary",
  });

  afterEach(unmountAll);

  it("draws a selected glyph with an ASCII fallback", async () => {
    const view = await mount(
      h(
        RadioGroup,
        { "aria-label": "Letters", defaultValue: "a" },
        h(Radio, { value: "a", glyphs: "ascii" }, "Alpha"),
      ),
    );
    expect(view.frame()).toContain("(*)");
  });

  it("reports hover, focus-visible and selected to className", async () => {
    const log: string[] = [];
    const view = await mount(
      withLead(
        h(
          RadioGroup,
          { "aria-label": "Letters" },
          h(Radio, {
            value: "a",
            className: (values) => (
              log.push(`${values.isFocusVisible}/${values.isHovered}/${values.isSelected}`),
              ""
            ),
            children: "Alpha",
          }),
        ),
      ),
    );
    await view.user.keyboard("{Tab}{Tab}");
    expect(log.at(-1)).toBe("true/false/false");
    await view.user.keyboard("{Space}");
    expect(log.at(-1)).toBe("true/false/true");
    await view.user.hover(at(view, "Alpha"));
    expect(log.at(-1)).toBe("true/true/true");
  });

  it("takes children as a function of the render values and names itself with aria-label", async () => {
    const view = await mount(
      h(
        RadioGroup,
        { "aria-label": "Letters" },
        h(Radio, {
          value: "a",
          "aria-label": "Custom",
          children: (values) => h("text", null, `state-${values.isSelected}`),
        }),
      ),
    );
    expect(view.getByRole("radio", { name: "Custom" })).toMatchObject({
      role: "radio",
      name: "Custom",
    });
    await view.user.press(at(view, "state-false"));
    at(view, "state-true");
  });
});
