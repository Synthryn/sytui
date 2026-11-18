import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/button.ts";
import { Label } from "../../src/components/label/label.ts";
import { SearchField, SearchFieldContext } from "../../src/components/search-field/index.ts";
import { Form } from "../../src/components/form/index.ts";
import { Input } from "../../src/components/text-field/index.ts";
import doc from "../../../../showcase/src/docs/search-field/search-field.doc.tsx";
import { getFocused } from "../../src/direct-focus.ts";
import { defineLeafCells } from "./matrix.ts";
import { inputProps } from "./text-field-support.ts";
import { mount, unmountAll } from "./support.ts";

type Props = Parameters<typeof SearchField>[0];

/** A field whose clear Button shows only while there is text (RAC: the app decides from `isEmpty`). */
const search = (props: Props = {}): ReactElement =>
  h(SearchField, {
    ...props,
    children: ({ isEmpty }) => [
      h(Label, { key: "label" }, "Search"),
      h(
        "view",
        { key: "row", className: "flex" },
        h(Input),
        isEmpty ? null : h(Button, { children: "✕" }),
      ),
    ],
  });

/** A lone Escape byte is held back by the key parser until nothing follows it. */
const escape = async (view: Awaited<ReturnType<typeof mount>>): Promise<void> => {
  await view.user.keyboard("{Escape}");
  await new Promise((resolve) => setTimeout(resolve, 150));
};

describe("SearchField", () => {
  defineLeafCells({
    doc,
    docFile: new URL(
      "../../../../showcase/src/docs/search-field/search-field.doc.tsx",
      import.meta.url,
    ).pathname,
    element: search({ defaultValue: "kitty" }),
    text: "Search",
    token: "foreground",
    long: search({ defaultValue: "x".repeat(1000) }),
  });
  afterEach(unmountAll);

  it("publishes a searchbox named by its Label, with its value", async () => {
    const view = await mount(search({ defaultValue: "kitty" }));
    expect(view.getByRole("searchbox", { name: "Search" })).toBeDefined();
    expect(view.accessibility().nodes.find((node) => node.role === "searchbox")?.value).toBe(
      "kitty",
    );
  });

  it("edits uncontrolled text and reports each change", async () => {
    const changes: string[] = [];
    const view = await mount(search({ onChange: (value) => changes.push(value) }));
    await view.user.type("ab");
    expect(changes).toEqual(["a", "ab"]);
  });

  it("clears with Escape, reports onClear and keeps focus; an empty field lets Escape travel on", async () => {
    const log: string[] = [];
    const view = await mount(
      h(
        "view",
        { onKeyDown: (event: { key: string }) => log.push(`outer:${event.key}`) },
        search({
          defaultValue: "kitty",
          onChange: (value) => log.push(`change:${value}`),
          onClear: () => log.push("clear"),
        }),
      ),
    );
    await view.user.keyboard("{Tab}");
    await escape(view);
    expect(log).toEqual(["change:", "clear"]);
    expect(inputProps().value).toBe("");
    expect(getFocused()?.kind).toBe("input");
    await escape(view);
    expect(log.at(-1)).toBe("outer:Escape");
  });

  it("calls onSubmit with the value on Enter", async () => {
    const submitted: string[] = [];
    const view = await mount(search({ onSubmit: (value) => submitted.push(value) }));
    await view.user.type("abc");
    await view.user.keyboard("{Enter}");
    expect(submitted).toEqual(["abc"]);
  });

  it("submits the enclosing form on Enter as well", async () => {
    const data: unknown[] = [];
    const view = await mount(
      h(
        Form,
        { "aria-label": "F", onSubmit: (event) => data.push(event.data) },
        search({ name: "q" }),
      ),
    );
    await view.user.type("cats");
    await view.user.keyboard("{Enter}");
    expect(data).toEqual([{ q: "cats" }]);
  });

  it("shows the clear button only while there is text and clears on press", async () => {
    const cleared: string[] = [];
    const view = await mount(
      search({
        defaultValue: "kitty",
        onClear: () => cleared.push("c"),
        onChange: (v) => cleared.push(v),
      }),
    );
    expect(view.getByRole("button", { name: "Clear search" })).toBeDefined();
    await view.user.press(view.getByText("✕"));
    expect(cleared).toEqual(["", "c"]);
    expect(view.queryByRole("button")).toBeNull();
    expect(getFocused()?.kind).toBe("input");
    await view.user.type("a");
    expect(view.getByRole("button", { name: "Clear search" })).toBeDefined();
  });

  it("keeps the clear button out of the Tab order and names it with aria-label", async () => {
    const view = await mount(
      h(
        SearchField,
        { defaultValue: "x", "aria-label": "Find" },
        h(Input),
        h(Button, { "aria-label": "Reset", children: "✕" }),
      ),
    );
    expect(view.getByRole("button", { name: "Reset" })).toBeDefined();
    await view.user.keyboard("{Tab}");
    expect(getFocused()?.kind).toBe("input");
  });

  it("does not clear or submit while disabled, and does not clear while read-only", async () => {
    const log: string[] = [];
    const disabled = await mount(
      search({
        isDisabled: true,
        defaultValue: "kitty",
        onSubmit: () => log.push("submit"),
        onClear: () => log.push("clear"),
      }),
    );
    await disabled.user.keyboard("{Tab}");
    await escape(disabled);
    await disabled.user.keyboard("{Enter}");
    await disabled.user.press(disabled.getByText("✕"));
    expect(log).toEqual([]);
    await disabled.unmount();
    const readonly = await mount(
      search({ isReadOnly: true, defaultValue: "kitty", onClear: () => log.push("clear") }),
    );
    await readonly.user.keyboard("{Tab}");
    await escape(readonly);
    await readonly.user.press(readonly.getByText("✕"));
    expect(log).toEqual([]);
    expect(inputProps().value).toBe("kitty");
  });

  it("controls the value from the parent", async () => {
    const changes: string[] = [];
    const view = await mount(search({ value: "fixed", onChange: (value) => changes.push(value) }));
    await view.user.keyboard("{Tab}");
    await escape(view);
    expect(changes).toEqual([""]);
    expect(inputProps().value).toBe("fixed");
  });

  it("gives className and children functions the render values", async () => {
    const seen: unknown[] = [];
    const view = await mount(
      h(SearchField, {
        "aria-label": "S",
        defaultValue: "",
        className: (values) => (seen.push(values), "flex-col"),
        children: ({ isEmpty }) => h(Input, { placeholder: `empty:${String(isEmpty)}` }),
      }),
    );
    expect(seen[0]).toMatchObject({ isEmpty: true, isDisabled: false, isInvalid: false });
    expect(view.getByRole("searchbox", { name: "S" })).toBeDefined();
  });

  it("takes props from SearchFieldContext and publishes invalid", async () => {
    const view = await mount(
      h(
        SearchFieldContext.Provider,
        { value: { "aria-label": "Ctx", isInvalid: true, isRequired: true } },
        h(SearchField, null, h(Input)),
      ),
    );
    expect(view.getByRole("searchbox", { name: "Ctx" })).toBeDefined();
    expect(inputProps()).toMatchObject({ "aria-invalid": true, "aria-required": true });
  });

  it("survives 200 rapid keys and a 10-column terminal", async () => {
    const view = await mount(search(), { columns: 40 });
    await view.user.type("a".repeat(200));
    await view.user.resize(10, 24);
    await escape(view);
    expect(inputProps().value).toBe("");
  });
});
