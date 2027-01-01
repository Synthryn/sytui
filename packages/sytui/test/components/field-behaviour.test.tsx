import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { Checkbox } from "../../src/components/checkbox/index.ts";
import { Form } from "../../src/components/form/index.ts";
import { Group } from "../../src/components/group/group.ts";
import { GridList, GridListItem } from "../../src/components/grid-list/index.ts";
import { NumberField } from "../../src/components/number-field/index.ts";
import { Spinner } from "../../src/components/spinner/index.ts";
import {
  Cell,
  Column,
  Row,
  Table,
  TableBody,
  TableHeader,
} from "../../src/components/table/index.ts";
import { Input, TextField } from "../../src/components/text-field/index.ts";
import { getFocused } from "../../src/direct-focus.ts";
import { mount, unmountAll } from "./support.ts";

const SIZE = { columns: 40, rows: 12 };

describe("fields and lists", () => {
  afterEach(unmountAll);

  it("moves on from a text field at the first Tab", async () => {
    const view = await mount(
      h(
        "view",
        { className: "flex flex-col" },
        h(Input, { id: "first", "aria-label": "first", autoFocus: true }),
        h(Input, { id: "second", "aria-label": "second" }),
      ),
      SIZE,
    );
    await view.user.keyboard("{Tab}");
    expect(getFocused()?.id).toBe("second");
  });

  it("stops typing and pasting at maxLength and tells the field", async () => {
    const onChange = vi.fn<(value: string) => void>();
    const onInputCut = vi.fn<(event: unknown) => void>();
    const view = await mount(
      h(Input, { "aria-label": "code", autoFocus: true, maxLength: 3, onChange, onInputCut }),
      SIZE,
    );
    await view.user.type("ab");
    await view.user.paste("cdef");
    expect(onChange.mock.calls.at(-1)?.[0]).toBe("abc");
    expect(onInputCut.mock.calls.at(-1)?.[0]).toMatchObject({ droppedBytes: 3, maxLength: 3 });
  });

  it("shows that a paste was cut at maxLength, and says nothing about typing past it", async () => {
    const view = await mount(h(Input, { "aria-label": "code", autoFocus: true, maxLength: 3 }), {
      columns: 80,
      rows: 12,
    });
    await view.user.type("abcdef");
    expect(view.frame()).not.toContain("Input cut");
    await view.user.keyboard("{Backspace}");
    await view.user.paste("xyz");
    await view.findByText(/Input cut: 2 bytes dropped, the limit is 3 characters/u);
    expect(view.frame()).toContain("abx");
  });

  it("names a table row by its row header cell", async () => {
    const view = await mount(
      h(
        Table,
        { "aria-label": "people" },
        h(TableHeader, null, h(Column, { id: "name" }, "Name"), h(Column, { id: "role" }, "Role")),
        h(TableBody, null, h(Row, { id: "ann" }, h(Cell, null, "Ann"), h(Cell, null, "Admin"))),
      ),
      SIZE,
    );
    expect(view.getAllByRole("row", { name: "Ann" })).toHaveLength(1);
  });

  it("puts no gap inside a label written as text and a number", async () => {
    const step = 3;
    const view = await mount(h(Button, null, "Step ", step, " of 4"), SIZE);
    expect(view.frame()).toContain("Step 3 of 4");
  });

  it("marks a required checkbox without changing its name", async () => {
    const view = await mount(h(Checkbox, { isRequired: true }, "Terms"), SIZE);
    view.getByRole("checkbox", { name: "Terms" });
    expect(view.frame()).toContain("Terms *");
  });

  it("draws only ASCII symbols under an ASCII style environment", async () => {
    const view = await mount(
      h(
        "view",
        { className: "flex flex-col" },
        h(Spinner, null),
        h(Checkbox, { isSelected: true, "aria-label": "on" }),
      ),
      { ...SIZE, styleEnvironment: { ascii: true } },
    );
    expect(view.frame()).toContain("[x]");
    expect(view.frame()).not.toMatch(/\P{ASCII}/u);
  });
});

describe("pointer", () => {
  afterEach(unmountAll);

  it("steps a focused number field under the wheel", async () => {
    const onChange = vi.fn<(value: number) => void>();
    const view = await mount(
      h(
        NumberField,
        { "aria-label": "count", defaultValue: 5, onChange },
        h(Input, { autoFocus: true }),
      ),
      SIZE,
    );
    await view.user.scroll(view.getByRole("spinbutton"), -1);
    expect(onChange.mock.calls.at(-1)?.[0]).toBe(6);
  });

  it("runs a grid row's action on a double click in replace mode", async () => {
    const onAction = vi.fn<(key: string | number) => void>();
    const view = await mount(
      h(
        GridList,
        { "aria-label": "files", selectionMode: "single", selectionBehavior: "replace", onAction },
        h(GridListItem, { id: "notes" }, "notes"),
      ),
      SIZE,
    );
    await view.user.dblClick(view.getByText("notes"));
    expect(onAction).toHaveBeenCalledWith("notes");
  });
});

const field = (name: string): ReactElement =>
  h(TextField, { key: name, "aria-label": name, name, isRequired: true }, h(Input, null));

const form = (names: readonly string[]): ReactElement =>
  h(Form, { "aria-label": "order" }, names.map(field));

describe("form", () => {
  afterEach(unmountAll);

  it("focuses the topmost invalid field, even one that mounted later", async () => {
    const view = await mount(form(["lower"]), SIZE);
    await view.rerender(form(["upper", "lower"]));
    await view.user.keyboard("{Tab}{Tab}{Enter}");
    await view.user.keyboard("typed");
    const typed = view.accessibility().nodes.filter((node) => node.value === "typed");
    expect(typed.map((node) => node.name)).toEqual(["upper"]);
  });
});

const amount = (value: number, className: string): ReactElement =>
  h(
    "view",
    { className },
    h(
      NumberField,
      { "aria-label": "Amount", defaultValue: value },
      h(Group, null, h(Button, { slot: "decrement" }), h(Input), h(Button, { slot: "increment" })),
    ),
  );

describe("the width of a NumberField", () => {
  afterEach(unmountAll);

  it("keeps both buttons in a narrow box", async () => {
    const view = await mount(amount(5, "flex flex-col w-[16ch]"), SIZE);
    expect(view.frame()).toContain("-");
    expect(view.frame()).toContain("+");
  });

  it("shows the whole value in a box as wide as its content", async () => {
    const view = await mount(amount(1_234_567, "flex flex-col w-fit"), SIZE);
    expect(view.frame()).toContain("1,234,567");
  });
});
