import { FIELD_STACK } from "../../src/components/shared/spacing.ts";
import { createElement as h, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { FieldError } from "../../src/components/field-error/field-error.ts";
import { Label } from "../../src/components/label/label.ts";
import { TextArea } from "../../src/components/text-area/text-area.ts";
import { Text } from "../../src/components/text/text.ts";
import {
  Input,
  InputContext,
  TextField,
  TextFieldContext,
} from "../../src/components/text-field/index.ts";
import doc from "../../../../showcase/src/docs/text-field/text-field.doc.tsx";
import { getFocused } from "../../src/direct-focus.ts";
import { DIRECT_INPUT_MAX_BYTES } from "../../src/direct-input.ts";
import { defineLeafCells } from "./matrix.ts";
import { inputProps } from "./text-field-support.ts";
import { mount, unmountAll } from "./support.ts";

type Props = Parameters<typeof TextField>[0];

const needsAt = (value: string): string | null => (value.includes("@") ? null : "Needs an @");

const field = (props: Props = {}, ...rest: ReactElement[]): ReactElement =>
  h(TextField, props, h(Label, null, "Name"), h(Input), ...rest);

const withError = (props: Props): ReactElement => field(props, h(FieldError));

function Owner(): ReactElement {
  const [value, setValue] = useState("");
  return field({ value, onChange: setValue });
}

describe("TextField", () => {
  defineLeafCells({
    doc,
    docFile: new URL("../../../../showcase/src/docs/text-field/text-field.doc.tsx", import.meta.url)
      .pathname,
    element: field({ defaultValue: "abc" }),
    text: "Name",
    token: "foreground",
    long: field({ defaultValue: "x".repeat(1000) }),
  });
  afterEach(unmountAll);

  it("publishes a textbox named by its Label, described by its description, with its value", async () => {
    const view = await mount(
      field({ defaultValue: "hello" }, h(Text, { slot: "description" }, "Your full name")),
    );
    view.getByRole("textbox", { name: "Name" });
    const node = view.accessibility().nodes.find((entry) => entry.role === "textbox");
    expect(node).toMatchObject({ name: "Name", description: "Your full name", value: "hello" });
  });

  it("is named by aria-label without a Label, else by the placeholder", async () => {
    const named = await mount(
      h(TextField, { "aria-label": "Query" }, h(Input, { placeholder: "ignored" })),
    );
    expect(named.getByRole("textbox", { name: "Query" })).toMatchObject({
      role: "textbox",
      name: "Query",
    });
    const placeholder = await mount(h(TextField, null, h(Input, { placeholder: "Search" })));
    expect(placeholder.getByRole("textbox", { name: "Search" })).toMatchObject({
      role: "textbox",
      name: "Search",
    });
  });

  it("edits uncontrolled text from defaultValue and reports each change", async () => {
    const changes: string[] = [];
    const view = await mount(
      field({ defaultValue: "ab", onChange: (value) => changes.push(value) }),
    );
    await view.user.keyboard("{Tab}");
    await view.user.type("cd");
    await view.user.keyboard("{Backspace}");
    expect(changes).toEqual(["abc", "abcd", "abc"]);
    expect(inputProps().value).toBe("abc");
    expect(view.accessibility().nodes.find((n) => n.role === "textbox")?.value).toBe("abc");
  });

  it("controls the text from value and puts back an edit the parent rejects", async () => {
    const changes: string[] = [];
    const view = await mount(field({ value: "fixed", onChange: (value) => changes.push(value) }));
    await view.user.keyboard("{Tab}");
    await view.user.type("x");
    expect(changes).toEqual(["fixedx"]);
    expect(inputProps().value).toBe("fixed");
  });

  it("follows a parent that owns the state", async () => {
    const view = await mount(h(Owner));
    await view.user.type("abc");
    expect(inputProps().value).toBe("abc");
  });

  it("takes 200 rapid keys in one go without losing one", async () => {
    const changes: string[] = [];
    const view = await mount(field({ onChange: (value) => changes.push(value) }));
    await view.user.keyboard("{Tab}");
    await view.user.type("a".repeat(200));
    expect(inputProps().value).toBe("a".repeat(200));
    // Keys read in one burst may arrive as one change; the last change carries all of them.
    expect(changes.at(-1)).toBe("a".repeat(200));
  });

  it("scrolls text wider than the input to keep the caret in view, as a web input does", async () => {
    const view = await mount(h("div", { className: "w-[20ch]" }, h(Input)));
    await view.user.keyboard("{Tab}");
    await view.user.type("start of a long query that ends here");
    expect(view.frame()).toContain("ends here");
    expect(view.frame()).not.toContain("start of");
    await view.user.keyboard("{Home}");
    expect(view.frame()).toContain("start of");
    expect(view.frame()).not.toContain("ends here");
  });

  it("keeps the beginning of text too long for an input and stays up", async () => {
    const view = await mount(field());
    await view.user.keyboard("{Tab}");
    await view.user.type("x".repeat(DIRECT_INPUT_MAX_BYTES + 4000));
    expect(inputProps().value).toBe("x".repeat(DIRECT_INPUT_MAX_BYTES));
    // A full field takes nothing more, and a selection can still be replaced.
    await view.user.type("y");
    expect(inputProps().value).toBe("x".repeat(DIRECT_INPUT_MAX_BYTES));
    view.getByText("Name");
  }, 20_000);

  it("counts what an input holds in bytes, so wide text fills it sooner", async () => {
    const view = await mount(field());
    await view.user.keyboard("{Tab}");
    // One of these is three bytes of UTF-8.
    await view.user.type("\u754c".repeat(6000));
    expect(inputProps().value).toBe("\u754c".repeat(Math.floor(DIRECT_INPUT_MAX_BYTES / 3)));
  });

  it("focuses the input when its Label is pressed", async () => {
    const view = await mount(field());
    await view.user.press(view.getByText("Name"));
    expect(getFocused()?.kind).toBe("input");
  });

  it("does not edit while read-only, but stays focusable and publishes aria-readonly", async () => {
    const changes: string[] = [];
    const view = await mount(
      field({ isReadOnly: true, defaultValue: "kept", onChange: (value) => changes.push(value) }),
    );
    await view.user.keyboard("{Tab}");
    expect(getFocused()?.kind).toBe("input");
    await view.user.type("zz");
    await view.user.keyboard("{Backspace}");
    expect(changes).toEqual([]);
    expect(inputProps().value).toBe("kept");
    expect(inputProps()["aria-readonly"]).toBe(true);
  });

  it("is skipped by Tab, ignores typing and publishes disabled", async () => {
    const changes: string[] = [];
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        field({ isDisabled: true, onChange: (value) => changes.push(value) }),
        h("view", { id: "next", focusable: true }, h("text", null, "next")),
      ),
    );
    await view.user.keyboard("{Tab}");
    expect(getFocused()?.id).toBe("next");
    await view.user.type("zz");
    expect(changes).toEqual([]);
    expect(view.accessibility().nodes.find((n) => n.role === "textbox")?.state).toMatchObject({
      disabled: true,
    });
  });

  it("publishes aria-required and aria-invalid and exposes them as render props", async () => {
    const seen: unknown[] = [];
    const view = await mount(
      field({
        isRequired: true,
        isInvalid: true,
        className: (values) => (seen.push(values), "flex-col"),
      }),
    );
    expect(inputProps()).toMatchObject({
      "aria-required": true,
      "aria-invalid": true,
      isInvalid: true,
    });
    expect(seen.at(-1)).toMatchObject({
      isRequired: true,
      isInvalid: true,
      isEmpty: true,
      isDisabled: false,
      isReadOnly: false,
    });
    await view.unmount();
  });

  it("publishes invalid, read-only and required state on the textbox through the contract", async () => {
    const view = await mount(field({ isRequired: true, isInvalid: true, isReadOnly: true }));
    view.getByRole("textbox", { invalid: true, readOnly: true, required: true });
    await view.unmount();
    const plain = await mount(field());
    plain.getByRole("textbox", { invalid: false, readOnly: false, required: false });
    expect(() => plain.getByRole("textbox", { required: true })).toThrow(/not found/u);
    await plain.unmount();
  });

  it("reports focus-visible after a key and a plain focus after a pointer press", async () => {
    const log: string[] = [];
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        h(
          TextField,
          null,
          h(Label, null, "Name"),
          h(Input, {
            className: (values) => (
              log.push(`${values.isFocused}/${values.isFocusVisible}`),
              "border"
            ),
          }),
        ),
        h("view", { id: "next", focusable: true }, h("text", null, "next")),
      ),
    );
    await view.user.keyboard("{Tab}");
    expect(log.at(-1)).toBe("false/false");
    await view.user.keyboard("{Tab}");
    expect(log.at(-1)).toBe("true/true");
    await view.user.press(view.getByText("next"));
    expect(log.at(-1)).toBe("false/false");
    await view.user.press(view.getByRole("textbox"));
    expect(log.at(-1)).toBe("true/false");
  });

  it("gives className, style and children functions the render values and replaces the defaults", async () => {
    const seen: unknown[] = [];
    const view = await mount(
      h(TextField, {
        defaultValue: "",
        className: (values) => (seen.push(values), "flex-col"),
        style: ({ isEmpty }) => ({ opacity: Number(isEmpty) }),
        children: ({ isEmpty }) => h("text", null, `empty:${String(isEmpty)}`),
      }),
    );
    view.getByText("empty:true");
    expect(seen[0]).toMatchObject({ isEmpty: true, defaultClassName: FIELD_STACK });
  });

  it("lets TextFieldContext and InputContext supply props and a slot opts out", async () => {
    const view = await mount(
      h(
        TextFieldContext.Provider,
        { value: { defaultValue: "from context", "aria-label": "Context" } },
        h(TextField, null, h(Input)),
      ),
    );
    view.getByRole("textbox", { name: "Context" });
    expect(inputProps().value).toBe("from context");
    const input = await mount(
      h(
        InputContext.Provider,
        { value: { placeholder: "From input context" } },
        h(Input, { slot: null }),
      ),
    );
    expect(input.queryByRole("textbox", { name: "From input context" })).toBeNull();
  });

  describe("validation", () => {
    it("holds an error back until the field is left (native), then announces and describes it", async () => {
      const view = await mount(
        h(
          "view",
          { className: "flex-col" },
          withError({ validate: needsAt }),
          h("view", { id: "next", focusable: true }, h("text", null, "next")),
        ),
      );
      await view.user.type("abc");
      expect(view.queryByRole("status")).toBeNull();
      await view.user.keyboard("{Tab}");
      view.getByRole("status", { name: "Needs an @" });
      const input = view.accessibility().nodes.find((n) => n.role === "textbox");
      expect(input?.description).toBe("Needs an @");
      expect(inputProps()["aria-invalid"]).toBe(true);
    });

    it("commits the pending error on Enter and clears it when the value becomes valid", async () => {
      const view = await mount(withError({ validate: needsAt }));
      await view.user.keyboard("{Tab}");
      await view.user.type("abc");
      await view.user.keyboard("{Enter}");
      view.getByRole("status", { name: "Needs an @" });
      await view.user.type("@");
      await view.user.keyboard("{Enter}");
      expect(view.queryByRole("status")).toBeNull();
    });

    it("shows the error as the value changes with validationBehavior=aria", async () => {
      const view = await mount(withError({ validate: needsAt, validationBehavior: "aria" }));
      await view.user.keyboard("{Tab}");
      await view.user.type("a");
      view.getByRole("status", { name: "Needs an @" });
      await view.user.type("@");
      expect(view.queryByRole("status")).toBeNull();
    });

    it("shows isInvalid at once, and every message of a validate that returns several", async () => {
      const invalid = await mount(withError({ isInvalid: true }));
      expect(inputProps()["aria-invalid"]).toBe(true);
      await invalid.unmount();
      const many = await mount(
        withError({ validate: () => ["Too short", "No digit"], validationBehavior: "aria" }),
      );
      many.getByRole("status", { name: "Too short No digit" });
    });

    it("does not report an error for a required empty field until a form submits it", async () => {
      const view = await mount(withError({ isRequired: true }));
      await view.user.keyboard("{Tab}{Tab}");
      expect(view.queryByRole("status")).toBeNull();
      expect(inputProps()["aria-required"]).toBe(true);
    });
  });

  it("gives Enter to the caller's onKeyDown and leaves the text unchanged outside a form", async () => {
    const keys: string[] = [];
    const view = await mount(
      field({ defaultValue: "kept", onKeyDown: (event) => keys.push(event.key) }),
    );
    await view.user.keyboard("{Tab}{Enter}");
    expect(keys).toContain("Enter");
    expect(inputProps().value).toBe("kept");
  });

  it("lets a key the caller's onKeyDown ignores reach an ancestor handler", async () => {
    const seen: string[] = [];
    const view = await mount(
      h(
        "view",
        { onKeyDown: (event: { key: string }) => seen.push(event.key) },
        field({ onKeyDown: () => undefined }),
      ),
    );
    await view.user.keyboard("{Tab}{Escape}");
    expect(seen).toContain("Escape");
  });

  it("lets Escape reach an ancestor past a TextArea with its own onKeyDown", async () => {
    const seen: string[] = [];
    const view = await mount(
      h(
        "view",
        { onKeyDown: (event: { key: string }) => seen.push(event.key) },
        h(TextField, null, h(Label, null, "Notes"), h(TextArea, { onKeyDown: () => undefined })),
      ),
    );
    await view.user.keyboard("{Tab}{Escape}");
    expect(seen).toContain("Escape");
  });

  it("types into a 1000-character value at 10 columns without throwing", async () => {
    const view = await mount(field({ defaultValue: "y".repeat(1000) }), { columns: 40 });
    await view.user.resize(10, 24);
    await view.user.keyboard("{Tab}");
    await view.user.type("z");
    expect(String(inputProps().value).endsWith("z")).toBe(true);
  });
});
