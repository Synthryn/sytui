import { FORM_STACK } from "../../src/components/shared/spacing.ts";
import { createElement as h, useContext, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/button.ts";
import { FieldError } from "../../src/components/field-error/field-error.ts";
import { Label } from "../../src/components/label/label.ts";
import { Text } from "../../src/components/text/text.ts";
import { Form, FormContext, FormStateContext } from "../../src/components/form/index.ts";
import { Input, TextField } from "../../src/components/text-field/index.ts";
import { TextArea } from "../../src/components/text-area/index.ts";
import doc from "../../../../showcase/src/docs/form/form.doc.tsx";
import { getFocused } from "../../src/direct-focus.ts";
import { defineLeafCells } from "./matrix.ts";
import { inputProps } from "./text-field-support.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

type FormProps = Parameters<typeof Form>[0];
type FieldProps = Parameters<typeof TextField>[0];

const labelled = (label: string, props: FieldProps = {}): ReactElement =>
  h(
    TextField,
    { name: label.toLowerCase(), ...props },
    h(Label, null, label),
    h(Input),
    h(FieldError),
  );

const needsAt = (value: string): string | null => (value.includes("@") ? null : "Needs an @");

const optional = (shown: boolean, element: ReactElement): ReactElement =>
  shown ? element : h("text", null, "gone");

const form = (props: FormProps, ...fields: ReactElement[]): ReactElement =>
  h(Form, { "aria-label": "Form", ...props }, ...fields);

function Controls(): ReactElement {
  const state = useContext(FormStateContext);
  return h(
    "view",
    null,
    h(
      "view",
      { id: "do-submit", focusable: true, onPress: () => state?.submit() },
      h("text", null, "Submit"),
    ),
    h(
      "view",
      { id: "do-reset", focusable: true, onPress: () => state?.reset() },
      h("text", null, "Reset"),
    ),
  );
}

const tabTo = async (view: Mounted, id: string): Promise<void> => {
  for (let step = 0; step < 6 && getFocused()?.id !== id; step += 1)
    await view.user.keyboard("{Tab}");
};

const nameForm = (shown: boolean): ReactElement => form({}, optional(shown, labelled("Name")));

describe("Form", () => {
  defineLeafCells({
    doc,
    docFile: new URL("../../../../showcase/src/docs/form/form.doc.tsx", import.meta.url).pathname,
    element: form({}, h(Text, null, "member")),
    text: "member",
    token: "foreground",
    long: form({}, h(Text, null, "x".repeat(1000))),
  });
  afterEach(unmountAll);

  it("the page demo shows one required marker on its label", async () => {
    const view = await mount(h(doc.Demo));
    expect(view.queryByText("User *", { exact: true })).not.toBeNull();
    expect(view.queryByText("User * *")).toBeNull();
  });

  it("publishes a named form that parents its fields", async () => {
    const view = await mount(form({ "aria-label": "Sign in" }, labelled("User")));
    view.getByRole("form", { name: "Sign in" });
    const nodes = view.accessibility().nodes;
    const formNode = nodes.find((node) => node.role === "form");
    expect(nodes.find((node) => node.role === "textbox")?.parentId).toBe(formNode?.id);
  });

  it("takes no name from its content without a label", async () => {
    const view = await mount(h(Form, null, h("div", null, "member words"), labelled("User")));
    const names = view
      .accessibility()
      .nodes.filter((node) => node.role === "form")
      .map((node) => node.name);
    // The role stands in for the missing name.
    expect(names).toEqual(["form"]);
  });

  it("submits the named values when Enter is pressed in a TextField", async () => {
    const submitted: unknown[] = [];
    const view = await mount(
      form(
        { onSubmit: (event) => submitted.push(event) },
        labelled("User"),
        labelled("Mail", { defaultValue: "a@b" }),
      ),
    );
    await view.user.type("kitty");
    await view.user.keyboard("{Enter}");
    expect(submitted).toEqual([{ type: "submit", data: { user: "kitty", mail: "a@b" } }]);
  });

  it("leaves fields without a name out of the data and ignores Enter that a handler took", async () => {
    const submitted: unknown[] = [];
    const view = await mount(
      form(
        { onSubmit: (event) => submitted.push(event.data) },
        h(
          TextField,
          { defaultValue: "anon", onKeyDown: (event) => event.preventDefault() },
          h(Input, { "aria-label": "A" }),
        ),
      ),
    );
    await view.user.keyboard("{Tab}{Enter}");
    expect(submitted).toEqual([]);
    const second = await mount(
      form(
        { onSubmit: (event) => submitted.push(event.data) },
        h(TextField, { defaultValue: "anon" }, h(Input, { "aria-label": "A" })),
      ),
    );
    await second.user.keyboard("{Tab}{Enter}");
    expect(submitted).toEqual([{}]);
  });

  it("does not submit from a TextArea", async () => {
    const submitted: unknown[] = [];
    const view = await mount(
      form(
        { onSubmit: () => submitted.push(1) },
        h(TextField, { name: "bio" }, h(Label, null, "Bio"), h(TextArea)),
      ),
    );
    await view.user.type("a");
    await view.user.keyboard("{Enter}");
    expect(submitted).toEqual([]);
  });

  it("blocks an invalid submit (native), shows the errors, calls onInvalid and focuses the first invalid field", async () => {
    const submitted: unknown[] = [];
    const invalid: unknown[] = [];
    const view = await mount(
      form(
        { onSubmit: () => submitted.push(1), onInvalid: (event) => invalid.push(event) },
        labelled("First", { defaultValue: "ok" }),
        labelled("Second", { isRequired: true }),
        labelled("Third", { validate: () => "Nope" }),
      ),
    );
    await view.user.keyboard("{Tab}{Enter}");
    expect(submitted).toEqual([]);
    expect(invalid).toEqual([
      {
        type: "invalid",
        fields: [
          { name: "second", validationErrors: ["Please fill out this field."] },
          { name: "third", validationErrors: ["Nope"] },
        ],
      },
    ]);
    view.getByRole("status", { name: "Please fill out this field." });
    view.getByRole("status", { name: "Nope" });
    expect(getFocused()?.kind).toBe("input");
    expect(inputProps(1)["aria-invalid"]).toBe(true);
    await view.user.type("filled");
    expect(inputProps(1).value).toBe("filled");
  });

  it("submits once every field is valid and clears the errors as the values become valid", async () => {
    const submitted: unknown[] = [];
    const view = await mount(
      form(
        { onSubmit: (event) => submitted.push(event.data) },
        labelled("Name", { isRequired: true }),
      ),
    );
    await view.user.keyboard("{Tab}{Enter}");
    expect(submitted).toEqual([]);
    view.getByRole("status");
    await view.user.type("kit");
    await view.user.keyboard("{Enter}");
    expect(submitted).toEqual([{ name: "kit" }]);
    expect(view.queryByRole("status")).toBeNull();
  });

  it("shows errors live and never blocks the submit with validationBehavior=aria", async () => {
    const submitted: unknown[] = [];
    const view = await mount(
      form(
        { validationBehavior: "aria", onSubmit: (event) => submitted.push(event.data) },
        labelled("Mail", { validate: needsAt }),
      ),
    );
    await view.user.type("a");
    view.getByRole("status", { name: "Needs an @" });
    await view.user.keyboard("{Enter}");
    expect(submitted).toEqual([{ mail: "a" }]);
  });

  it("lets a field's own validationBehavior win over the form's", async () => {
    const submitted: unknown[] = [];
    const view = await mount(
      form(
        { validationBehavior: "aria", onSubmit: () => submitted.push(1) },
        labelled("Mail", { validationBehavior: "native", isRequired: true }),
      ),
    );
    await view.user.keyboard("{Tab}{Enter}");
    expect(submitted).toEqual([]);
  });

  it("shows server validationErrors by field name and clears them when the field is committed", async () => {
    const view = await mount(
      form(
        { validationErrors: { user: "Name taken" } },
        labelled("User", { defaultValue: "kitty" }),
      ),
    );
    view.getByRole("status", { name: "Name taken" });
    await view.user.keyboard("{Tab}");
    await view.user.type("2");
    await view.user.keyboard("{Enter}");
    expect(view.queryByRole("status")).toBeNull();
  });

  it("resets fields to their default values and calls onReset", async () => {
    const resets: unknown[] = [];
    const view = await mount(
      h(
        Form,
        { "aria-label": "F", onReset: (event) => resets.push(event) },
        labelled("Name", { defaultValue: "start" }),
        h(Controls),
      ),
    );
    await view.user.type("X");
    expect(inputProps().value).toBe("startX");
    await view.user.press(view.getByText("Reset"));
    expect(resets).toEqual([{ type: "reset" }]);
    expect(inputProps().value).toBe("start");
  });

  it("clears the shown validation on reset and leaves a controlled value to its owner", async () => {
    const view = await mount(
      h(
        Form,
        { "aria-label": "F" },
        labelled("Name", { isRequired: true }),
        labelled("Locked", { value: "owned", onChange: () => undefined }),
        h(Controls),
      ),
    );
    await view.user.press(view.getByText("Submit"));
    view.getByRole("status", { name: "Please fill out this field." });
    await view.user.type("ab");
    // Keyboard: the error line disappears on blur, which would move a pointer target mid-click.
    await tabTo(view, "do-reset");
    await view.user.keyboard("{Enter}");
    expect(view.queryByRole("status")).toBeNull();
    expect(inputProps(0).value).toBe("");
    expect(inputProps(1).value).toBe("owned");
  });

  it("hides a blocked submit's errors on reset without touching the value", async () => {
    const view = await mount(
      h(Form, { "aria-label": "F" }, labelled("Name", { isRequired: true }), h(Controls)),
    );
    await view.user.press(view.getByText("Submit"));
    view.getByRole("status");
    await tabTo(view, "do-reset");
    view.getByRole("status");
    await view.user.keyboard("{Enter}");
    expect(view.queryByRole("status")).toBeNull();
    expect(inputProps().value).toBe("");
  });

  it("submits from a control outside any field through FormStateContext", async () => {
    const submitted: unknown[] = [];
    const view = await mount(
      h(
        Form,
        { "aria-label": "F", onSubmit: (event) => submitted.push(event.data) },
        labelled("Name", { defaultValue: "kit" }),
        h(Controls),
      ),
    );
    await view.user.press(view.getByText("Submit"));
    expect(submitted).toEqual([{ name: "kit" }]);
  });

  it("submits and resets through Button type=submit and type=reset, and ignores type=button", async () => {
    const log: unknown[] = [];
    const view = await mount(
      h(
        Form,
        {
          "aria-label": "F",
          onSubmit: (event) => log.push(event.data),
          onReset: () => log.push("reset"),
        },
        labelled("Name", { defaultValue: "kit" }),
        h(Button, { type: "submit", onPress: () => log.push("press") }, "Send"),
        h(Button, { type: "reset" }, "Clear"),
        h(Button, null, "Plain"),
      ),
    );
    await view.user.press(view.getByText("Plain"));
    expect(log).toEqual([]);
    await view.user.press(view.getByText("Send"));
    expect(log).toEqual(["press", { name: "kit" }]);
    await view.user.type("ten");
    await view.user.press(view.getByText("Clear"));
    expect(log.at(-1)).toBe("reset");
    expect(inputProps().value).toBe("kit");
  });

  it("registers and unregisters fields as they mount and unmount", async () => {
    const submitted: unknown[] = [];
    const twoFields = (showSecond: boolean): ReactElement =>
      form(
        { onSubmit: (event) => submitted.push(event.data) },
        labelled("One", { defaultValue: "1" }),
        optional(showSecond, labelled("Two", { defaultValue: "2" })),
      );
    const view = await mount(twoFields(true));
    await view.user.keyboard("{Tab}{Enter}");
    await view.rerender(twoFields(false));
    await view.user.keyboard("{Enter}");
    expect(submitted).toEqual([{ one: "1", two: "2" }, { one: "1" }]);
  });

  it("takes props from FormContext and className/children functions", async () => {
    const seen: unknown[] = [];
    const view = await mount(
      h(
        FormContext.Provider,
        { value: { "aria-label": "From context" } },
        h(Form, {
          className: (values) => (seen.push(values), "flex-col"),
          children: () => h(Text, null, "built"),
        }),
      ),
    );
    view.getByRole("form", { name: "From context" });
    view.getByText("built");
    expect(seen[0]).toMatchObject({ defaultClassName: FORM_STACK });
  });

  it("survives 100 field mount/unmount cycles and 200 rapid keys", async () => {
    const view = await mount(nameForm(true));
    for (let index = 0; index < 100; index += 1) await view.rerender(nameForm(index % 2 === 1));
    await view.rerender(nameForm(true));
    await view.user.type("a".repeat(200));
    expect(String(inputProps().value)).toBe("a".repeat(200));
  });
});
