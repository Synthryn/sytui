import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/button.ts";
import { Checkbox } from "../../src/components/checkbox/checkbox.ts";
import { CheckboxGroup } from "../../src/components/checkbox-group/index.ts";
import { ColorField } from "../../src/components/color-field/index.ts";
import { ComboBox } from "../../src/components/combo-box/index.ts";
import { DateField } from "../../src/components/date-field/index.ts";
import { DatePicker } from "../../src/components/date-picker/index.ts";
import { Radio, RadioGroup } from "../../src/components/radio-group/index.ts";
import { Select, SelectValue } from "../../src/components/select/index.ts";
import { Switch } from "../../src/components/switch/switch.ts";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";
import { Popover } from "../../src/components/popover/index.ts";
import { Group } from "../../src/components/group/group.ts";
import { Label } from "../../src/components/label/label.ts";
import { NumberField } from "../../src/components/number-field/index.ts";
import { SearchField } from "../../src/components/search-field/index.ts";
import { componentThemeCss } from "../../src/components/shared/tokens.ts";
import { Text } from "../../src/components/text/text.ts";
import { Input } from "../../src/components/text-field/input.ts";
import { TextField } from "../../src/components/text-field/text-field.ts";
import { input as dateInput } from "./picker-support.ts";
import { find } from "./centering-support.ts";
import { getFocused } from "../../src/direct-focus.ts";
import { latestFocusHost, type DirectInstance } from "../../src/react/index.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

interface States {
  isDisabled?: boolean;
  isReadOnly?: boolean;
  isRequired?: boolean;
  isInvalid?: boolean;
}

const VALUE = "hello";
const OPTIONS = {
  columns: 40,
  rows: 12,
  painted: true,
  tailwind: { theme: componentThemeCss() },
} as const;

/** The description is always there; the error message is what an app shows while the field is invalid. */
const hints = (states: States): ReactElement[] => [
  h(Text, { key: "d", slot: "description" }, "Hint"),
  ...(states.isInvalid === true ? [h(Text, { key: "e", slot: "errorMessage" }, "Bad value")] : []),
];

/** One field per surface kind: the input is the box, or a group around the input is. */
const FIELDS: readonly (readonly [string, (states: States) => ReactElement])[] = [
  [
    "TextField",
    (states) =>
      h(
        TextField,
        { defaultValue: VALUE, ...states },
        h(Label, null, "Name"),
        h(Input),
        ...hints(states),
      ),
  ],
  [
    "NumberField",
    (states) =>
      h(
        NumberField,
        { defaultValue: 42, ...states },
        h(Label, null, "Name"),
        h(Group, null, h(Input)),
        ...hints(states),
      ),
  ],
  [
    "SearchField",
    (states) =>
      h(
        SearchField,
        { defaultValue: VALUE, ...states },
        h(Label, null, "Name"),
        h(Group, null, h(Input), h(Button, null, "x")),
        ...hints(states),
      ),
  ],
];

function flagged(attribute: string): DirectInstance[] {
  const found: DirectInstance[] = [];
  const visit = (instance: DirectInstance): void => {
    if (instance.props[attribute] === "true") found.push(instance);
    for (const child of instance.children) visit(child);
  };
  for (const root of latestFocusHost()?.roots() ?? []) visit(root);
  return found;
}

const shown = (view: Mounted): string => (view.frame().includes("42") ? "42" : VALUE);

async function paint(
  build: (states: States) => ReactElement,
  states: States,
): Promise<{ background: unknown; foreground: unknown }> {
  const view = await mount(build(states), OPTIONS);
  const cell = view.cell(shown(view));
  await view.unmount();
  return { background: cell.background, foreground: cell.foreground };
}

describe.each(FIELDS)("%s states", (_name, build) => {
  afterEach(unmountAll);

  it("marks a required field's label with an asterisk, and only a required one", async () => {
    const plain = await mount(build({}), OPTIONS);
    expect(plain.frame()).toMatch(/^Name$/mu);
    expect(flagged("data-required")).toHaveLength(0);
    await plain.unmount();
    const required = await mount(build({ isRequired: true }), OPTIONS);
    expect(required.frame()).toMatch(/^Name \*$/mu);
    expect(flagged("data-required").length).toBeGreaterThan(0);
  });

  it("publishes data-disabled, data-readonly and data-invalid on the field surface", async () => {
    for (const [attribute, states] of [
      ["data-disabled", { isDisabled: true }],
      ["data-readonly", { isReadOnly: true }],
      ["data-invalid", { isInvalid: true }],
    ] as const) {
      const view = await mount(build(states), OPTIONS);
      expect(flagged(attribute).length, attribute).toBeGreaterThan(0);
      await view.unmount();
    }
    const idle = await mount(build({}), OPTIONS);
    for (const attribute of ["data-disabled", "data-readonly", "data-invalid"])
      expect(flagged(attribute), attribute).toHaveLength(0);
    await idle.unmount();
  });

  it("keeps the same fill in every state (a state fill would band the cell frame) and dims only a disabled field's text", async () => {
    const base = await paint(build, {});
    const readOnly = await paint(build, { isReadOnly: true });
    const disabled = await paint(build, { isDisabled: true });
    expect(readOnly.background).toEqual(base.background);
    expect(readOnly.foreground).toEqual(base.foreground);
    expect(disabled.foreground).not.toEqual(base.foreground);
    expect(disabled.background).toEqual(base.background);
  });

  it("shows the error message of an invalid field", async () => {
    const view = await mount(build({ isInvalid: true }), OPTIONS);
    expect(view.frame()).toMatch(/Bad value/u);
  });

  it("does not take focus while disabled", async () => {
    const view = await mount(build({ isDisabled: true }), OPTIONS);
    await view.user.keyboard("{Tab}");
    expect(getFocused()?.kind).not.toBe("input");
  });
});

const choices = h(Popover, null, h(ListBox, null, h(ListBoxItem, { id: "a" }, "Apple")));

/** Every other field that names itself with a `Label`: the marker follows `isRequired` on each. */
const LABELLED: readonly (readonly [string, (props: States) => ReactElement])[] = [
  ["ComboBox", (p) => h(ComboBox, p, h(Label, null, "Name"), h(Group, null, h(Input)), choices)],
  [
    "Select",
    (p) =>
      h(
        Select,
        p,
        h(Label, null, "Name"),
        h(Button, null, h(SelectValue), h("span", null, "v")),
        choices,
      ),
  ],
  ["DateField", (p) => h(DateField, p, h(Label, null, "Name"), dateInput())],
  [
    "DatePicker",
    (p) =>
      h(DatePicker, p, h(Label, null, "Name"), h(Group, null, dateInput(), h(Button, null, "v"))),
  ],
  ["ColorField", (p) => h(ColorField, p, h(Label, null, "Name"), h(Input))],
  [
    "CheckboxGroup",
    (p) => h(CheckboxGroup, p, h(Label, null, "Name"), h(Checkbox, { value: "a" }, "Apple")),
  ],
  [
    "RadioGroup",
    (p) => h(RadioGroup, p, h(Label, null, "Name"), h(Radio, { value: "a" }, "Apple")),
  ],
];

describe.each(LABELLED)("%s label", (_name, build) => {
  afterEach(unmountAll);

  it("ends in an asterisk only while required", async () => {
    const plain = await mount(build({}), OPTIONS);
    expect(plain.frame()).toMatch(/^Name$/mu);
    await plain.unmount();
    const required = await mount(build({ isRequired: true }), OPTIONS);
    expect(required.frame()).toMatch(/^Name \*$/mu);
  });
});

describe("pressable controls", () => {
  afterEach(unmountAll);

  const CONTROLS: readonly (readonly [
    string,
    (disabled: boolean, log: string[]) => ReactElement,
    string,
  ])[] = [
    [
      "Button",
      (isDisabled, log) => h(Button, { isDisabled, onPress: () => log.push("press") }, "Go"),
      "Go",
    ],
    [
      "Checkbox",
      (isDisabled, log) => h(Checkbox, { isDisabled, onChange: () => log.push("press") }, "Go"),
      "Go",
    ],
    [
      "Switch",
      (isDisabled, log) => h(Switch, { isDisabled, onChange: () => log.push("press") }, "Go"),
      "Go",
    ],
  ];

  it.each(CONTROLS)(
    "%s is dimmed, ignores presses and skips Tab while disabled",
    async (_name, build, label) => {
      const log: string[] = [];
      const live = await mount(build(false, log), OPTIONS);
      const liveText = live.cell(label);
      await live.unmount();
      const view = await mount(build(true, log), OPTIONS);
      expect(flagged("data-disabled").length).toBeGreaterThan(0);
      expect(view.cell(label).foreground).not.toEqual(liveText.foreground);
      await view.user.pointer({ ...find(view, label), action: "click" });
      await view.user.keyboard("{Tab}{Enter}");
      expect(log).toEqual([]);
      expect(getFocused()).toBeNull();
    },
  );
});
