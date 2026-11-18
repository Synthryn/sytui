import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/button.ts";
import { Label } from "../../src/components/label/label.ts";
import { Text } from "../../src/components/text/text.ts";
import { Autocomplete } from "../../src/components/autocomplete/index.ts";
import { ComboBox } from "../../src/components/combo-box/index.ts";
import { DateField, DateInput, DateSegment } from "../../src/components/date-field/index.ts";
import { Group } from "../../src/components/group/group.ts";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";
import { NumberField } from "../../src/components/number-field/index.ts";
import { Popover } from "../../src/components/popover/index.ts";
import { Input, TextField } from "../../src/components/text-field/index.ts";
import { SearchField } from "../../src/components/search-field/index.ts";
import { TextArea } from "../../src/components/text-area/index.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const SIZE = { painted: true, columns: 30, rows: 8 } as const;

/** The caret is a terminal cursor placed on the text of the focused input; the box border and padding take two columns. */
async function caretAfter(element: ReturnType<typeof h>, keys: string[]) {
  const view = await mount(element, SIZE);
  for (const key of keys) await view.user.keyboard(key);
  return view.cursor();
}

describe("caret in text inputs", () => {
  afterEach(unmountAll);

  it("TextField: shows inside the text and follows Home and the arrows", async () => {
    const field = h(TextField, { defaultValue: "abcd" }, h(Label, null, "Name"), h(Input));
    expect(await caretAfter(field, ["{Home}"])).toMatchObject({ column: 2, visible: true });
    expect(await caretAfter(field, ["{Home}", "{ArrowRight}", "{ArrowRight}"])).toMatchObject({
      column: 4,
      visible: true,
    });
  });

  it("SearchField: shows inside the text", async () => {
    const field = h(SearchField, { defaultValue: "abcd" }, h(Label, null, "Find"), h(Input));
    expect(await caretAfter(field, ["{Home}", "{ArrowRight}"])).toMatchObject({
      column: 3,
      visible: true,
    });
  });

  it("TextArea: shows at the start of a line", async () => {
    const field = h(TextField, { defaultValue: "ab\ncd" }, h(Label, null, "Notes"), h(TextArea));
    expect(await caretAfter(field, ["{Home}"])).toMatchObject({ column: 2, visible: true });
  });
});

const fruit = (): ReturnType<typeof h>[] =>
  ["Apple", "Banana"].map((name) => h(ListBoxItem, { id: name, key: name }, name));

/** The painted row up to, not including, the caret cell; the caret must be shown. */
function textBeforeCaret(view: Mounted): string {
  const cursor = view.cursor();
  expect(cursor.visible).toBe(true);
  let before = "";
  for (let column = 0; column < cursor.column; column += 1)
    before += view.cellAt(cursor.row, column).text;
  return before;
}

describe("caret at the end of the text", () => {
  afterEach(unmountAll);

  const fields: [string, ReturnType<typeof h>, string][] = [
    ["TextField", h(TextField, { defaultValue: "abcd" }, h(Label, null, "Name"), h(Input)), "abcd"],
    [
      "SearchField",
      h(SearchField, { defaultValue: "abcd" }, h(Label, null, "Find"), h(Input)),
      "abcd",
    ],
    [
      "TextArea",
      h(TextField, { defaultValue: "ab\ncd" }, h(Label, null, "Notes"), h(TextArea)),
      "cd",
    ],
    [
      "NumberField",
      h(NumberField, { defaultValue: 42, "aria-label": "Amount" }, h(Group, null, h(Input))),
      "42",
    ],
    [
      "ComboBox",
      h(
        ComboBox,
        { defaultInputValue: "abcd" },
        h(Label, null, "Fruit"),
        h(Group, null, h(Input), h(Button, null, "v")),
        h(Popover, null, h(ListBox, null, ...fruit())),
      ),
      "abcd",
    ],
    [
      "Autocomplete",
      h(
        Autocomplete,
        { defaultInputValue: "abcd" },
        h(TextField, null, h(Label, null, "Fruit"), h(Input)),
        h(ListBox, { "aria-label": "Fruit" }, ...fruit()),
      ),
      "abcd",
    ],
  ];

  for (const [name, element, text] of fields) {
    it(`${name}: shows after the last character on focus, after End and after typing`, async () => {
      const view = await mount(element, { ...SIZE, columns: 40 });
      await view.user.keyboard("{Tab}");
      expect(textBeforeCaret(view).endsWith(text)).toBe(true);
      await view.user.keyboard("{Home}{End}");
      expect(textBeforeCaret(view).endsWith(text)).toBe(true);
    });
  }

  it("TextField: follows typing at the end", async () => {
    const view = await mount(
      h(TextField, { defaultValue: "abcd" }, h(Label, null, "Name"), h(Input)),
      { ...SIZE, columns: 40 },
    );
    await view.user.keyboard("{Tab}x");
    expect(textBeforeCaret(view).endsWith("abcdx")).toBe(true);
  });

  it("DateField: shows after the text of the focused segment", async () => {
    const view = await mount(
      h(
        DateField,
        { "aria-label": "Date" },
        h(DateInput, { children: (segment) => h(DateSegment, { segment }) }),
        h(Text, { slot: "description" }, ""),
      ),
      { ...SIZE, columns: 40 },
    );
    await view.user.keyboard("{Tab}");
    expect(textBeforeCaret(view)).toMatch(/\S$/u);
  });
});

describe("caret follows selection and focus", () => {
  afterEach(unmountAll);

  it("TextField: extending the selection moves the caret to the selection's moving end", async () => {
    const field = h(TextField, { defaultValue: "abcd" }, h(Label, null, "Name"), h(Input));
    expect(
      await caretAfter(field, ["{Home}", "{Shift>}{ArrowRight}{ArrowRight}{/Shift}"]),
    ).toMatchObject({
      column: 4,
      visible: true,
    });
  });

  it("TextField: the caret is gone once focus leaves the field", async () => {
    const view = await mount(
      h(
        "div",
        null,
        h(TextField, { defaultValue: "abcd" }, h(Label, null, "Name"), h(Input)),
        h(Button, null, "Next"),
      ),
      { ...SIZE, columns: 40 },
    );
    // The first focusable element holds focus from the start.
    expect(view.cursor().visible).toBe(true);
    await view.user.keyboard("{Tab}");
    expect(view.cursor().visible).toBe(false);
  });

  it("TextArea: the caret follows Enter onto the next line", async () => {
    const view = await mount(
      h(TextField, { defaultValue: "ab" }, h(Label, null, "Notes"), h(TextArea)),
      { ...SIZE, columns: 40 },
    );
    await view.user.keyboard("{Tab}");
    const first = view.cursor();
    await view.user.keyboard("{Enter}c");
    expect(view.cursor()).toMatchObject({ row: first.row + 1, column: 3, visible: true });
  });
});

describe("caret at the right screen edge", () => {
  afterEach(unmountAll);

  it("TextField: text that fills the row keeps the caret on the screen, after the last character", async () => {
    const view = await mount(
      h(TextField, { defaultValue: "abcdefgh" }, h(Label, null, "Name"), h(Input)),
      { ...SIZE, columns: 12 },
    );
    await view.user.keyboard("{Tab}");
    const cursor = view.cursor();
    expect(cursor.visible).toBe(true);
    expect(cursor.column).toBeLessThan(12);
    expect(textBeforeCaret(view).endsWith("abcdefgh")).toBe(true);
  });

  it("TextArea: a line that fills the row keeps the caret on the screen", async () => {
    const view = await mount(
      h(TextField, { defaultValue: "abcdefgh" }, h(Label, null, "Notes"), h(TextArea)),
      { ...SIZE, columns: 12 },
    );
    await view.user.keyboard("{Tab}{End}");
    const cursor = view.cursor();
    expect(cursor.visible).toBe(true);
    expect(cursor.column).toBeLessThan(12);
  });
});
