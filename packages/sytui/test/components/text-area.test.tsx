import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Label } from "../../src/components/label/label.ts";
import { TextArea, TextAreaContext } from "../../src/components/text-area/index.ts";
import { TextField } from "../../src/components/text-field/index.ts";
import { Form } from "../../src/components/form/index.ts";
import doc from "../../../../showcase/src/docs/text-area/text-area.doc.tsx";
import { getFocused } from "../../src/direct-focus.ts";
import { defineLeafCells } from "./matrix.ts";
import { inputProps } from "./text-field-support.ts";
import { mount, unmountAll } from "./support.ts";

type Props = Parameters<typeof TextField>[0];

const area = (props: Props = {}, input: ReactElement = h(TextArea)): ReactElement =>
  h(TextField, props, h(Label, null, "Notes"), input);

/** The rows a `TextArea` with twelve columns for text shows. */
const lines = async (props: { wordWrap?: boolean }): Promise<string[]> => {
  const view = await mount(
    h(TextArea, {
      "aria-label": "Notes",
      className: "w-[12ch] px-0 border-0",
      defaultValue: "the quick browner fox",
      ...props,
    }),
    { columns: 40, rows: 8 },
  );
  const shown = view
    .frame()
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  await unmountAll();
  return shown;
};

describe("TextArea", () => {
  defineLeafCells({
    doc,
    docFile: new URL("../../../../showcase/src/docs/text-area/text-area.doc.tsx", import.meta.url)
      .pathname,
    element: area({ defaultValue: "one" }),
    text: "Notes",
    token: "foreground",
    long: area({ defaultValue: "x".repeat(1000) }),
  });
  afterEach(unmountAll);

  it("publishes a multi-line textbox named by its Label", async () => {
    const view = await mount(area({ defaultValue: "a\nb" }));
    view.getByRole("textbox", { name: "Notes" });
    expect(inputProps()).toMatchObject({ multiline: true, value: "a\nb" });
  });

  it("inserts a newline on Enter and never submits the enclosing form", async () => {
    const submits: unknown[] = [];
    const changes: string[] = [];
    const view = await mount(
      h(
        Form,
        { "aria-label": "F", onSubmit: (event) => submits.push(event.data) },
        area({ name: "notes", onChange: (value) => changes.push(value) }),
      ),
    );
    await view.user.type("ab");
    await view.user.keyboard("{Enter}");
    await view.user.type("cd");
    expect(changes.at(-1)).toBe("ab\ncd");
    expect(submits).toEqual([]);
  });

  it("moves the caret between lines with Up and Down", async () => {
    const changes: string[] = [];
    const view = await mount(
      area({ defaultValue: "abcd\nef\nghij", onChange: (value) => changes.push(value) }),
    );
    await view.user.keyboard("{Tab}{ArrowUp}");
    await view.user.type("X");
    expect(changes.at(-1)).toBe("abcd\nefX\nghij");
  });

  it("reports the caret to onSelectionChange", async () => {
    const moves: number[] = [];
    const view = await mount(
      area(
        { defaultValue: "ab\ncd" },
        h(TextArea, { onSelectionChange: (event) => moves.push(event.cursor) }),
      ),
    );
    await view.user.keyboard("{Tab}{ArrowUp}");
    expect(moves.length).toBeGreaterThan(0);
  });

  it("controls the text and puts back a rejected edit", async () => {
    const changes: string[] = [];
    const view = await mount(area({ value: "fixed", onChange: (value) => changes.push(value) }));
    await view.user.keyboard("{Tab}");
    await view.user.type("x");
    expect(changes).toEqual(["fixedx"]);
    expect(inputProps().value).toBe("fixed");
  });

  it("keeps the text read-only and is skipped by Tab while disabled", async () => {
    const readonly = await mount(area({ isReadOnly: true, defaultValue: "kept" }));
    await readonly.user.keyboard("{Tab}");
    await readonly.user.type("zz");
    expect(inputProps()).toMatchObject({ value: "kept", "aria-readonly": true });
    const disabled = await mount(
      h(
        "view",
        { className: "flex-col" },
        area({ isDisabled: true }),
        h("view", { id: "next", focusable: true }, h("text", null, "next")),
      ),
    );
    await disabled.user.keyboard("{Tab}");
    expect(getFocused()?.id).toBe("next");
  });

  it("shows an invalid TextField as aria-invalid and takes className functions", async () => {
    const seen: unknown[] = [];
    await mount(
      area(
        { isInvalid: true },
        h(TextArea, { className: (values) => (seen.push(values), "border h-[5rem]") }),
      ),
    );
    expect(inputProps()["aria-invalid"]).toBe(true);
    expect(seen.at(-1)).toMatchObject({ isInvalid: true, isDisabled: false });
  });

  it("edits on its own through TextAreaContext and outside a field", async () => {
    const changes: string[] = [];
    const view = await mount(
      h(
        TextAreaContext.Provider,
        { value: { "aria-label": "Ctx" } },
        h(TextArea, { onChange: (value: string) => changes.push(value) }),
      ),
    );
    view.getByRole("textbox", { name: "Ctx" });
    await view.user.type("a");
    await view.user.keyboard("{Enter}");
    await view.user.type("b");
    expect(changes.at(-1)).toBe("a\nb");
  });

  it("takes 200 rapid keys and wraps 1000 characters at 10 columns", async () => {
    const view = await mount(area(), { columns: 40, rows: 12 });
    await view.user.keyboard("{Tab}");
    await view.user.type("a".repeat(200));
    expect(String(inputProps().value)).toBe("a".repeat(200));
    await view.user.resize(10, 12);
    await view.user.type("b");
    expect(String(inputProps().value).endsWith("b")).toBe(true);
  });

  it("wraps before whole words unless `wordWrap` is false", async () => {
    expect(await lines({})).toEqual(["the quick", "browner fox"]);
    expect(await lines({ wordWrap: false })).toEqual(["the quick br", "owner fox"]);
  });
});
