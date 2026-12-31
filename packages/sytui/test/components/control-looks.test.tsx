import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { Checkbox } from "../../src/components/checkbox/index.ts";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";
import { Popover } from "../../src/components/popover/index.ts";
import { ProgressBar } from "../../src/components/progress-bar/index.ts";
import { Radio, RadioGroup } from "../../src/components/radio-group/index.ts";
import { Select, SelectValue } from "../../src/components/select/index.ts";
import { componentThemeCss } from "../../src/components/shared/tokens.ts";
import { Switch } from "../../src/components/switch/index.ts";
import { Input } from "../../src/components/text-field/index.ts";
import { ToggleButton } from "../../src/components/toggle-button/index.ts";
import { TokenField, TokenInput } from "../../src/components/token-field/index.ts";
import { getFocused } from "../../src/direct-focus.ts";
import type { DirectHandle } from "../../src/react/index.ts";
import type { TerminalCell } from "../../src/testing.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const OPTIONS = {
  columns: 60,
  rows: 12,
  painted: true,
  tailwind: { theme: componentThemeCss() },
} as const;
const SIXTEEN = { ...OPTIONS, styleEnvironment: { colorDepth: "ansi16" } } as const;
const PLAIN = {
  ...OPTIONS,
  styleEnvironment: { noColor: true, colorDepth: "monochrome" },
} as const;

const handles = new Map<string, DirectHandle>();
const keep = (id: string) => (handle: DirectHandle | null) => {
  if (handle !== null) handles.set(id, handle);
};
const rect = (id: string) => {
  const found = handles.get(id)?.getRect();
  if (!found) throw new Error(`${id} is not on the screen`);
  return found;
};

/** A button to start on, then the control under test. */
const after = (control: ReactElement): ReactElement =>
  h("div", { className: "flex flex-col items-start" }, h(Button, { size: "small" }, "Go"), control);

async function focusText(view: Mounted): Promise<void> {
  for (let press = 0; press < 3 && getFocused()?.kind !== "input"; press += 1)
    await view.user.keyboard("{Tab}");
  expect(getFocused()?.kind).toBe("input");
}

const fruit = h(Popover, null, h(ListBox, null, h(ListBoxItem, { id: "a" }, "Apple")));
const select = (props: object): ReactElement =>
  h(
    Select,
    { "aria-label": "Fruit", placeholder: "Pick", ...props },
    h(Button, null, h(SelectValue)),
    fruit,
  );

/** What marks focus on the first cell of a field: its edge on a tall field, its fill on a row. */
const MARK = {
  default: (cell: TerminalCell): unknown => cell.foreground,
  small: (cell: TerminalCell): unknown => cell.background,
} as const;

/** That mark on a focused field. */
async function focused(size: keyof typeof MARK, isReadOnly: boolean): Promise<unknown> {
  const view = await mount(
    after(h(Input, { size, isReadOnly, value: "Ada", "aria-label": "Name" })),
    OPTIONS,
  );
  await focusText(view);
  const mark = MARK[size](view.cellAt(1, 0));
  await view.unmount();
  return mark;
}

const tokenField = (value: readonly string[]): ReactElement =>
  after(
    h(
      TokenField,
      { "aria-label": "People", value, isInvalid: true },
      h(TokenInput, { size: "small", placeholder: "Add" }),
    ),
  );

const SIZES = ["small", "default", "large"] as const;
const widths = (): number[] => SIZES.map((id) => rect(id).width);

describe("a focused read-only field", () => {
  afterEach(unmountAll);

  it.each(["default", "small"] as const)(
    "is marked like an editable one at size %s",
    async (size) => {
      expect(await focused(size, true)).toEqual(await focused(size, false));
    },
  );
});

describe("a cell field", () => {
  afterEach(unmountAll);

  it.each(["isDisabled", "isInvalid"] as const)("keeps its whole fill when %s", async (flag) => {
    const view = await mount(
      h(Input, { [flag]: true, value: "Ada", "aria-label": "Name" }),
      OPTIONS,
    );
    const fills = [0, 1, 2].map((row) => view.cellAt(row, 2).background);
    expect(fills[1]).not.toBeNull();
    expect(fills).toEqual([fills[1], fills[1], fills[1]]);
  });

  it("draws its edge apart from the page in 16 colours", async () => {
    const view = await mount(h(Input, { "aria-label": "Name", value: "Ada" }), SIXTEEN);
    expect(view.cellAt(0, 2).text).not.toBe(" ");
    expect(view.cellAt(0, 2).foreground).not.toEqual(view.cellAt(1, 2).background);
  });
});

describe("a small Select's placeholder", () => {
  afterEach(unmountAll);

  it("is painted as the value of a focused Select is", async () => {
    const empty = await mount(after(select({ size: "small", isInvalid: true })), OPTIONS);
    await empty.user.keyboard("{Tab}{Tab}");
    const chosen = await mount(
      after(select({ size: "small", isInvalid: true, selectedKey: "a" })),
      OPTIONS,
    );
    await chosen.user.keyboard("{Tab}{Tab}");
    expect(empty.cell("Pick").foreground).toEqual(chosen.cell("Apple").foreground);
  });

  it("of a focused token field is painted as its text is", async () => {
    const view = await mount(tokenField([]), OPTIONS);
    await focusText(view);
    const placeholder = view.cell("Add").foreground;
    await view.user.keyboard("Bo");
    expect(view.cell("Bo").foreground).toEqual(placeholder);
  });
});

describe("control geometry", () => {
  afterEach(unmountAll);

  it("gives a ToggleButton of size icon the width of an icon Button", async () => {
    await mount(
      h(
        "div",
        { className: "flex flex-row items-start" },
        h(Button, { size: "icon", ref: keep("button") }, "+"),
        h(ToggleButton, { size: "icon", ref: keep("toggle") }, "+"),
      ),
      OPTIONS,
    );
    expect(rect("toggle").width).toBe(rect("button").width);
  });

  it.each([
    ["Switch", h(Switch, {}, "Wifi")],
    ["Radio", h(RadioGroup, { "aria-label": "Plan" }, h(Radio, { value: "a" }, "Pro"))],
  ])("keeps a %s mark one row tall beside a taller button", async (_name, control) => {
    const view = await mount(
      h("div", { className: "flex flex-row gap-1" }, control, h(Button, null, "Go")),
      OPTIONS,
    );
    const marked = [0, 1, 2].filter((row) => {
      const { background, text } = view.cellAt(row, 1);
      return `${String(background)}${text}` !== "null ";
    });
    expect(marked).toHaveLength(1);
  });

  it("keeps the width of a button that takes brackets without colour", async () => {
    const buttons = SIZES.map((size) => h(Button, { key: size, size, ref: keep(size) }, "Delete"));
    const row = h("div", { className: "flex flex-row items-start" }, buttons);
    const coloured = await mount(row, OPTIONS);
    const before = widths();
    await coloured.unmount();
    const view = await mount(row, PLAIN);
    expect(view.frame()).toContain("[ Delete ]");
    expect(widths()).toEqual(before);
  });
});

describe("states without colour", () => {
  afterEach(unmountAll);

  it("shows how far an empty progress bar goes", async () => {
    const view = await mount(h(ProgressBar, { value: 0, "aria-label": "Load" }), PLAIN);
    expect(view.frame()).toMatch(/─{10,}/u);
  });

  it.each([
    ["checkbox", h(Checkbox, { isInvalid: true }, "Terms")],
    [
      "radio",
      h(RadioGroup, { "aria-label": "Plan", isInvalid: true }, h(Radio, { value: "a" }, "Terms")),
    ],
  ])("marks an invalid %s", async (_name, control) => {
    const view = await mount(control, PLAIN);
    expect(view.frame()).toMatch(/Terms !/u);
  });
});

describe("an invalid cell field on a terminal whose background is not known", () => {
  afterEach(unmountAll);

  it.each([
    ["focused", focusText],
    ["hovered", (view: Mounted) => view.user.hover(view.getByRole("textbox"))],
  ] as const)("%s keeps the fill it has on a painted page", async (_state, reach) => {
    const fill = async (page: string): Promise<unknown> => {
      const view = await mount(
        h(
          "div",
          { className: page },
          h(Input, { isInvalid: true, defaultValue: "Ada", "aria-label": "Name" }),
        ),
        OPTIONS,
      );
      await reach(view);
      const { background } = view.cellAt(1, 2);
      await view.unmount();
      return background;
    };
    expect(await fill("flex flex-col")).toBe(await fill("flex flex-col bg-card"));
  });
});

describe("an invalid Select", () => {
  afterEach(unmountAll);

  const REACH = {
    "under the pointer": (view: Mounted) => view.user.hover(view.getByRole("combobox")),
    pressed: (view: Mounted) =>
      view.user.pointer({ target: view.getByRole("combobox"), action: "down" }),
  } as const;

  /** Where the error shows: the fill of a one-row trigger, the border of a tall one. */
  const ERROR = {
    default: (view: Mounted): unknown => view.cellAt(0, 3).foreground,
    small: (view: Mounted): unknown => view.cellAt(0, 3).background,
  } as const;

  it.each([
    ["default", "under the pointer"],
    ["default", "pressed"],
    ["small", "under the pointer"],
    ["small", "pressed"],
  ] as const)("of size %s keeps its error mark %s", async (size, state) => {
    const view = await mount(select({ size, isInvalid: true, selectedKey: "a" }), OPTIONS);
    const atRest = ERROR[size](view);
    await REACH[state](view);
    expect(ERROR[size](view)).toBe(atRest);
  });

  it("shows the focus over the error while pressed", async () => {
    const view = await mount(after(select({ isInvalid: true, selectedKey: "a" })), OPTIONS);
    await view.user.keyboard("{Tab}{Tab}");
    const ring = view.cellAt(1, 3).foreground;
    await view.user.pointer({ target: view.getByRole("combobox"), action: "down" });
    expect(view.cellAt(1, 3).foreground).toBe(ring);
  });
});
