import { CalendarDate, Time, type DateValue } from "@internationalized/date";
import { createElement as h, useContext, useState, type ReactElement, type ReactNode } from "react";
import type { Key, TimeValue } from "react-stately";
import { afterEach, describe, expect, it } from "vitest";
import * as C from "../../src/components/index.ts";
import { FormStateContext } from "../../src/components/form/index.ts";
import { mount, unmountAll } from "./support.ts";

function noop(): void {}

let resetForm: () => void = noop;
function Grab(): null {
  const form = useContext(FormStateContext);
  resetForm = () => form?.reset();
  return null;
}

/** A controlled field in a form, its value set from outside and what it asks for kept. */
interface Case {
  readonly first: unknown;
  readonly asked: unknown[];
  readonly app: () => ReactElement;
  readonly change: () => void;
}

function controlled<V>(
  first: V,
  later: V,
  field: (value: V, onChange: (next: V) => void) => ReactNode,
): () => Case {
  return () => {
    const asked: unknown[] = [];
    let change: () => void = noop;
    function App(): ReactElement {
      const [value, setValue] = useState(first);
      change = () => setValue(() => later);
      const onChange = (next: V): void => {
        asked.push(next);
        setValue(() => next);
      };
      return h(C.Form, { "aria-label": "F" }, field(value, onChange), h(Grab));
    }
    return { first, asked, app: () => h(App), change: () => change() };
  };
}

const list = h(
  C.Popover,
  null,
  h(
    C.ListBox,
    null,
    h(C.ListBoxItem, { id: "a" }, "Apple"),
    h(C.ListBoxItem, { id: "b" }, "Berry"),
  ),
);
const day = new CalendarDate(2026, 1, 5);
const later = new CalendarDate(2027, 2, 6);
const radios = [
  h(C.Radio, { value: "a", key: "a" }, "a"),
  h(C.Radio, { value: "b", key: "b" }, "b"),
];
const boxes = [
  h(C.Checkbox, { value: "a", key: "a" }, "a"),
  h(C.Checkbox, { value: "b", key: "b" }, "b"),
];
const range = [
  h(C.DateInput, { slot: "start", key: "start" }),
  h(C.DateInput, { slot: "end", key: "end" }),
];
const named = { "aria-label": "f" };

const CASES: Readonly<Record<string, () => Case>> = {
  Checkbox: controlled<boolean>(false, true, (isSelected, onChange) =>
    h(C.Checkbox, { ...named, isSelected, onChange }, "c"),
  ),
  Switch: controlled<boolean>(true, false, (isSelected, onChange) =>
    h(C.Switch, { ...named, isSelected, onChange }, "s"),
  ),
  RadioGroup: controlled<string | null>("a", "b", (value, onChange) =>
    h(C.RadioGroup, { ...named, value, onChange }, ...radios),
  ),
  CheckboxGroup: controlled<string[]>(["a"], ["b"], (value, onChange) =>
    h(C.CheckboxGroup, { ...named, value, onChange }, ...boxes),
  ),
  TextField: controlled<string>("one", "two", (value, onChange) =>
    h(C.TextField, { ...named, value, onChange }, h(C.Input)),
  ),
  SearchField: controlled<string>("one", "two", (value, onChange) =>
    h(C.SearchField, { ...named, value, onChange }, h(C.Input)),
  ),
  NumberField: controlled<number>(3, 7, (value, onChange) =>
    h(C.NumberField, { ...named, value, onChange }, h(C.Input)),
  ),
  Select: controlled<Key | null>("a", "b", (selectedKey, onSelectionChange) =>
    h(
      C.Select,
      { ...named, selectedKey, onSelectionChange },
      h(C.Button, null, h(C.SelectValue)),
      list,
    ),
  ),
  ComboBox: controlled<Key | null>("a", "b", (selectedKey, onSelectionChange) =>
    h(C.ComboBox, { ...named, selectedKey, onSelectionChange }, h(C.Input), list),
  ),
  DateField: controlled<DateValue | null>(day, later, (value, onChange) =>
    h(C.DateField, { ...named, value, onChange }, h(C.DateInput)),
  ),
  TimeField: controlled<TimeValue | null>(new Time(9, 30), new Time(10, 45), (value, onChange) =>
    h(C.TimeField, { ...named, value, onChange }, h(C.DateInput)),
  ),
  DatePicker: controlled<DateValue | null>(day, later, (value, onChange) =>
    h(C.DatePicker, { ...named, value, onChange }, h(C.Group, null, h(C.DateInput))),
  ),
  DateRangePicker: controlled<{ start: DateValue; end: DateValue } | null>(
    { start: day, end: day },
    { start: later, end: later },
    (value, onChange) =>
      h(C.DateRangePicker, { ...named, value, onChange }, h(C.Group, null, ...range)),
  ),
  TokenField: controlled<readonly string[]>(["a"], ["a", "b"], (value, onChange) =>
    h(C.TokenField, { ...named, value, onChange }, h(C.TokenInput)),
  ),
};

let addBox: () => void = noop;

function LateBoxes(props: { asked: string[][] }): ReactElement {
  const [value, setValue] = useState<readonly string[]>([]);
  const [names, setNames] = useState(["Alpha", "Beta"]);
  addBox = () => setNames(["Alpha", "Beta", "Gamma"]);
  const onChange = (next: string[]): void => {
    props.asked.push(next);
    setValue(next);
  };
  return h(
    C.Form,
    { "aria-label": "F" },
    h(
      C.CheckboxGroup,
      { "aria-label": "G", value, onChange },
      ...names.map((name) => h(C.Checkbox, { value: name, key: name }, name)),
    ),
    h(Grab),
  );
}

describe("a form reset of a controlled field", () => {
  afterEach(unmountAll);

  it.each(Object.entries(CASES))("%s asks for its first value, once", async (_name, make) => {
    const scene = make();
    const view = await mount(scene.app());
    scene.change();
    await view.user.advanceTime(20);
    scene.asked.length = 0;
    resetForm();
    await view.user.advanceTime(20);
    expect(scene.asked).toEqual([scene.first]);
  });

  it("resets a group once, also with a box that mounted after the group", async () => {
    const asked: string[][] = [];
    const view = await mount(h(LateBoxes, { asked }));
    await view.user.press(view.getByText("Alpha"));
    addBox();
    await view.user.advanceTime(20);
    await view.user.press(view.getByText("Gamma"));
    asked.length = 0;
    resetForm();
    await view.user.advanceTime(20);
    expect(asked).toEqual([[]]);
  });
});
