import { createElement as h, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { Checkbox } from "../../src/components/checkbox/index.ts";
import { FieldError } from "../../src/components/field-error/field-error.ts";
import { Form } from "../../src/components/form/index.ts";
import doc from "../../../../showcase/src/docs/checkbox/checkbox.doc.tsx";
import { getFocused } from "../../src/direct-focus.ts";
import { defineLeafCells } from "./matrix.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

/** Adjacent texts of a row paint as one span ("□ Accept"), so a label is found by substring. */
const at = (view: Mounted, text: string) => view.getByText(text, { exact: false });
const checkbox = (view: Mounted, name: string) =>
  view.accessibility().nodes.find((node) => node.role === "checkbox" && node.name === name);

function Controlled() {
  const [on, setOn] = useState(false);
  return h(Checkbox, { isSelected: on, onChange: setOn }, "Cycle");
}

describe("Checkbox", () => {
  defineLeafCells({
    doc,
    docFile: new URL("../../../../showcase/src/docs/checkbox/checkbox.doc.tsx", import.meta.url)
      .pathname,
    element: h(
      Checkbox,
      { className: (values) => `${values.defaultClassName} text-primary` },
      "Accept",
    ),
    text: "Accept",
    themeLabel: "Accept",
    token: "primary",
    long: h(Checkbox, null, "x".repeat(1000)),
  });

  afterEach(unmountAll);

  it("publishes a checkbox named by its label text, never by the glyph", async () => {
    const view = await mount(h(Checkbox, null, "Accept"));
    view.getByRole("checkbox", { name: "Accept" });
    expect(checkbox(view, "Accept")?.state).toMatchObject({ checked: false, disabled: false });
  });

  it("publishes indeterminate, read-only and required state through the contract", async () => {
    const view = await mount(
      h(Checkbox, { isIndeterminate: true, isReadOnly: true, isRequired: true }, "All"),
    );
    expect(checkbox(view, "All")?.state).toMatchObject({
      checked: "mixed",
      readOnly: true,
      required: true,
    });
    view.getByRole("checkbox", { name: "All", checked: "mixed", required: true });
    expect(() => view.getByRole("checkbox", { name: "All", checked: true })).toThrow(/not found/u);
    view.getByRole("checkbox", { name: "All", invalid: false });
  });

  it("toggles on Space and on click, and Enter does nothing", async () => {
    const changes: boolean[] = [];
    const view = await mount(h(Checkbox, { onChange: (on) => changes.push(on) }, "Accept"));
    await view.user.keyboard("{Tab}");
    await view.user.keyboard("{Enter}");
    expect(changes).toEqual([]);
    await view.user.keyboard("{Space}");
    expect(changes).toEqual([true]);
    expect(checkbox(view, "Accept")?.state.checked).toBe(true);
    await view.user.press(at(view, "Accept"));
    expect(changes).toEqual([true, false]);
    expect(checkbox(view, "Accept")?.state.checked).toBe(false);
  });

  it("is controlled by isSelected and asks for changes through onChange", async () => {
    const changes: boolean[] = [];
    const view = await mount(
      h(Checkbox, { isSelected: true, onChange: (on) => changes.push(on) }, "Accept"),
    );
    await view.user.press(at(view, "Accept"));
    expect(changes).toEqual([false]);
    expect(checkbox(view, "Accept")?.state.checked).toBe(true);
    await view.rerender(h(Checkbox, { isSelected: false }, "Accept"));
    expect(checkbox(view, "Accept")?.state.checked).toBe(false);
  });

  it("starts from defaultSelected and keeps its own state", async () => {
    const view = await mount(h(Checkbox, { defaultSelected: true }, "Accept"));
    expect(checkbox(view, "Accept")?.state.checked).toBe(true);
    await view.user.press(at(view, "Accept"));
    expect(checkbox(view, "Accept")?.state.checked).toBe(false);
  });

  it("shows the mixed glyph while indeterminate and toggles the selection under it", async () => {
    const seen: string[] = [];
    const view = await mount(
      h(
        Checkbox,
        {
          isIndeterminate: true,
          glyphs: "ascii",
          className: (values) => (seen.push(`${values.isIndeterminate}/${values.isSelected}`), ""),
        },
        "All",
      ),
    );
    expect(view.frame()).toContain("[-]");
    await view.user.press(at(view, "All"));
    expect(seen.at(-1)).toBe("true/true");
    expect(view.frame()).toContain("[-]");
  });

  it("reaches Tab and shows focus-visible for the keyboard only", async () => {
    const log: string[] = [];
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        h("view", { focusable: true }, h("text", null, "Lead")),
        h(Checkbox, {
          className: (values) => (log.push(`${values.isFocused}/${values.isFocusVisible}`), ""),
          children: "Accept",
        }),
      ),
    );
    await view.user.keyboard("{Tab}{Tab}");
    expect(log.at(-1)).toBe("true/true");
    await view.user.keyboard("{Tab}");
    expect(log.at(-1)).toBe("false/false");
    await view.user.press(at(view, "Accept"));
    expect(log.at(-1)).toBe("true/false");
  });

  it("reports hover and pressed state", async () => {
    const log: string[] = [];
    const view = await mount(
      h(Checkbox, {
        className: (values) => (log.push(`${values.isHovered}/${values.isPressed}`), ""),
        children: "Accept",
      }),
    );
    await view.user.hover(at(view, "Accept"));
    expect(log.at(-1)).toBe("true/false");
  });

  it("disabled: skipped by Tab, ignores presses, published disabled", async () => {
    const changes: boolean[] = [];
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        h(Checkbox, { isDisabled: true, onChange: (on) => changes.push(on) }, "Off"),
        h(Checkbox, { id: "on" }, "On"),
      ),
    );
    await view.user.keyboard("{Tab}");
    expect(getFocused()?.id).toBe("on");
    await view.user.press(at(view, "Off"));
    expect(changes).toEqual([]);
    expect(checkbox(view, "Off")?.state).toMatchObject({ disabled: true, checked: false });
  });

  it("read only: focusable but never changes", async () => {
    const changes: boolean[] = [];
    const view = await mount(
      h(
        Checkbox,
        { id: "ro", isReadOnly: true, defaultSelected: true, onChange: (on) => changes.push(on) },
        "Fixed",
      ),
    );
    await view.user.keyboard("{Tab}");
    expect(getFocused()?.id).toBe("ro");
    await view.user.keyboard("{Space}");
    await view.user.press(at(view, "Fixed"));
    expect(changes).toEqual([]);
    expect(checkbox(view, "Fixed")?.state.checked).toBe(true);
  });

  it("passes invalid and required to the render props", async () => {
    const seen: string[] = [];
    await mount(
      h(Checkbox, {
        isInvalid: true,
        isRequired: true,
        className: (values) => (seen.push(`${values.isInvalid}/${values.isRequired}`), ""),
        children: "Terms",
      }),
    );
    expect(seen.at(-1)).toBe("true/true");
  });

  it("takes className, style and children as functions of the render values", async () => {
    const view = await mount(
      h(Checkbox, {
        defaultSelected: true,
        className: (values) => `text-primary ${values.isSelected}`,
        style: () => ({}),
        "aria-label": "Custom",
        children: (values) => h("text", null, `state-${values.isSelected}`),
      }),
    );
    at(view, "state-true");
    expect(view.getByRole("checkbox", { name: "Custom" })).toMatchObject({
      role: "checkbox",
      name: "Custom",
    });
    await view.user.press(at(view, "state-true"));
    at(view, "state-false");
  });

  it("keeps its label next to an explicit aria-label", async () => {
    const view = await mount(h(Checkbox, { "aria-label": "Named" }, "Visible"));
    at(view, "Visible");
    expect(view.getByRole("checkbox", { name: "Named" })).toMatchObject({
      role: "checkbox",
      name: "Named",
    });
  });

  it("ends 200 rapid Space presses on the right state without leaking focus", async () => {
    const changes: boolean[] = [];
    const view = await mount(h(Checkbox, { onChange: (on) => changes.push(on) }, "Rapid"));
    // Back-to-back spaces would reach the terminal as one text chunk, so send them one by one.
    for (let index = 0; index < 200; index += 1) await view.user.keyboard("{Space}");
    expect(changes).toHaveLength(200);
    expect(checkbox(view, "Rapid")?.state.checked).toBe(false);
  });

  it("mounts and unmounts 100 times with a controlled parent", async () => {
    const alternate = [null, h(Controlled)];
    const view = await mount(h("view", null, h(Controlled)));
    for (let index = 0; index < 100; index += 1) {
      await view.rerender(h("view", null, alternate[index % 2]));
    }
    await view.rerender(h("view", null, h(Controlled)));
    expect(checkbox(view, "Cycle")).toMatchObject({ name: "Cycle", state: { checked: false } });
  });
});

describe("a Checkbox on its own in a Form", () => {
  afterEach(unmountAll);

  const terms = (errors?: Record<string, string>) =>
    h(
      Form,
      errors === undefined ? null : { validationErrors: errors },
      h(Checkbox, { name: "terms", isRequired: true }, "Terms", h(FieldError)),
      h(Button, { type: "submit" }, "Send"),
    );

  it("says why it blocks the submit, under the box and outside its name", async () => {
    const view = await mount(terms(), { columns: 60, rows: 8 });
    await view.user.press(view.getByRole("button", { name: "Send" }));
    const lines = view.frame().split("\n");
    expect(lines.findIndex((line) => line.includes("Please fill out this field."))).toBe(
      lines.findIndex((line) => line.includes("Terms")) + 1,
    );
    view.getByRole("checkbox", { name: "Terms" });
  });

  it("shows the server's error for its name", async () => {
    const view = await mount(terms({ terms: "Accept them first." }), { columns: 60, rows: 8 });
    expect(view.frame()).toContain("Accept them first.");
  });
});
