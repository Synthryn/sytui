import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Label } from "../../src/components/index.ts";
import { Input, TextField } from "../../src/components/text-field/index.ts";
import { SearchField } from "../../src/components/search-field/index.ts";
import { TextArea } from "../../src/components/text-area/index.ts";
import { mount, unmountAll } from "./support.ts";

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
