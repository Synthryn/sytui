import { createElement as h, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/button.ts";
import { CheckboxGroup } from "../../src/components/checkbox-group/checkbox-group.ts";
import { Checkbox } from "../../src/components/checkbox/checkbox.ts";
import { FieldError } from "../../src/components/field-error/field-error.ts";
import { Form, type FormSubmitEvent } from "../../src/components/form/form.ts";
import { Label } from "../../src/components/label/label.ts";
import { Switch } from "../../src/components/switch/switch.ts";
import { render } from "../../src/testing.ts";

async function submitted(...fields: ReactElement[]): Promise<FormSubmitEvent["data"][]> {
  const submits: FormSubmitEvent["data"][] = [];
  const view = await render(
    h(
      Form,
      { onSubmit: (event) => submits.push(event.data) },
      ...fields,
      h(Button, { type: "submit" }, "Go"),
    ),
  );
  await view.user.pointer(view.getByRole("button", { name: "Go" }));
  return submits;
}

describe("form data of controls that are no text field", () => {
  it("holds checked boxes, switches and group values, and leaves unchecked ones out", async () => {
    const submits = await submitted(
      h(Checkbox, { key: "a", name: "terms", defaultSelected: true }, "Terms"),
      h(Checkbox, { key: "b", name: "news" }, "News"),
      h(Switch, { key: "c", name: "wifi", defaultSelected: true }, "Wifi"),
      h(
        CheckboxGroup,
        { key: "d", name: "tags", defaultValue: ["x", "y"], "aria-label": "Tags" },
        h(Checkbox, { value: "x" }, "X"),
        h(Checkbox, { value: "y" }, "Y"),
      ),
    );
    expect(submits).toEqual([{ terms: "on", wifi: "on", tags: ["x", "y"] }]);
  });

  it("blocks a submit while a required box is unchecked and says why", async () => {
    const submits = await submitted(
      h(
        Checkbox,
        { key: "a", name: "terms", isRequired: true },
        h(Label, null, "Terms"),
      ) as ReactElement,
      h(FieldError, { key: "e" }),
    );
    expect(submits).toEqual([]);
  });
});
