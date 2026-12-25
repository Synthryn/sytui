import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Input } from "../../src/components/text-field/index.ts";
import doc from "../../../../showcase/src/docs/text-field/input.doc.tsx";
import { getFocused } from "../../src/direct-focus.ts";
import { defineLeafCells } from "./matrix.ts";
import { inputProps } from "./text-field-support.ts";
import { mount, unmountAll } from "./support.ts";

describe("Input", () => {
  defineLeafCells({
    doc,
    docFile: new URL("../../../../showcase/src/docs/text-field/input.doc.tsx", import.meta.url)
      .pathname,
    element: h(Input, { "aria-label": "Name", defaultValue: "Hello" }),
    text: "Hello",
    token: "secondary-foreground",
    long: h(Input, { "aria-label": "Name", defaultValue: "x".repeat(1000) }),
  });
  afterEach(unmountAll);

  it("edits on its own when used outside a field", async () => {
    const changes: string[] = [];
    const view = await mount(
      h(Input, { "aria-label": "Solo", onChange: (value: string) => changes.push(value) }),
    );
    await view.user.type("hi");
    expect(changes).toEqual(["h", "hi"]);
    view.getByRole("textbox", { name: "Solo" });
    view.getByText("hi");
  });

  it("reports hover to className and clears it", async () => {
    const log: boolean[] = [];
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        h(Input, {
          "aria-label": "Hov",
          defaultValue: "Hovered",
          className: (values) => (log.push(values.isHovered), "px-1"),
        }),
        h("text", null, "away"),
      ),
    );
    await view.user.hover(view.getByText("Hovered"));
    expect(log.at(-1)).toBe(true);
    await view.user.hover(view.getByText("away"));
    expect(log.at(-1)).toBe(false);
  });

  it("counts the padding of its box as hovered", async () => {
    const log: boolean[] = [];
    const view = await mount(
      h(Input, { "aria-label": "Boxed", onHoverChange: (hovered) => log.push(hovered) }),
      { columns: 20, rows: 5, painted: true },
    );
    await view.user.pointer({ column: 0, row: 0, action: "move" });
    expect(log).toEqual([true]);
  });

  it("is not hovered, focusable or editable while disabled", async () => {
    const log: boolean[] = [];
    const view = await mount(
      h(Input, {
        "aria-label": "Off",
        isDisabled: true,
        defaultValue: "locked",
        className: (values) => (log.push(values.isHovered), "px-1"),
      }),
    );
    await view.user.hover(view.getByText("locked"));
    await view.user.keyboard("{Tab}");
    expect(getFocused()?.kind).not.toBe("input");
    expect(log.some(Boolean)).toBe(false);
  });

  it("reports caret and selection moves to onSelectionChange", async () => {
    const moves: string[] = [];
    const view = await mount(
      h(Input, {
        "aria-label": "Sel",
        defaultValue: "abc",
        onSelectionChange: (event: { cursor: number }) => moves.push(String(event.cursor)),
      }),
    );
    await view.user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(moves.length).toBeGreaterThan(0);
  });

  it("keeps its text while read-only", async () => {
    const view = await mount(
      h(Input, { "aria-label": "Ro", isReadOnly: true, defaultValue: "same" }),
    );
    await view.user.type("x");
    expect(inputProps()).toMatchObject({ value: "same", readOnly: true, "aria-readonly": true });
  });
});
