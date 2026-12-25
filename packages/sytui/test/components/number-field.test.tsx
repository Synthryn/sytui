import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_CLOCK } from "../support/fake-clock.ts";
import { FieldError } from "../../src/components/field-error/field-error.ts";
import { Group } from "../../src/components/group/group.ts";
import { Label } from "../../src/components/label/label.ts";
import { Text } from "../../src/components/text/text.ts";
import { Button } from "../../src/components/button/button.ts";
import { Input } from "../../src/components/text-field/input.ts";
import { NumberField, type NumberFieldProps } from "../../src/components/number-field/index.ts";
import doc from "../../../../showcase/src/docs/number-field/number-field.doc.tsx";
import { getFocused } from "../../src/direct-focus.ts";
import { defineLeafCells } from "./matrix.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const field = (props: NumberFieldProps = {}, steppers = true): ReactElement =>
  h(
    NumberField,
    { "aria-label": "Amount", ...props },
    h(
      Group,
      null,
      steppers ? h(Button, { slot: "decrement" }) : null,
      h(Input),
      steppers ? h(Button, { slot: "increment" }) : null,
    ),
  );

const spin = (view: Mounted) => {
  const node = view.accessibility().nodes.find((entry) => entry.role === "spinbutton");
  if (node === undefined) throw new Error("no spinbutton");
  return node;
};

async function focused(props: NumberFieldProps = {}, steppers = true): Promise<Mounted> {
  const view = await mount(field(props, steppers), { columns: 40, rows: 4 });
  await view.user.keyboard("{Tab}");
  expect(getFocused()?.kind).toBe("input");
  return view;
}

describe("NumberField", () => {
  afterEach(async () => {
    vi.useRealTimers();
    await unmountAll();
  });

  defineLeafCells({
    doc,
    docFile: new URL(
      "../../../../showcase/src/docs/number-field/number-field.doc.tsx",
      import.meta.url,
    ).pathname,
    element: field({ defaultValue: 42 }),
    text: "42",
    token: "secondary-foreground",
    long: field({ defaultValue: 123456789012345 }),
  });

  it("is a spinbutton named by its Label, described by its description, showing the formatted value", async () => {
    const view = await mount(
      h(
        NumberField,
        { defaultValue: 1234.5 },
        h(Label, null, "Price"),
        h(Group, { "aria-label": "Price input" }, h(Input)),
        h(Text, { slot: "description" }, "In euros"),
      ),
    );
    view.getByRole("spinbutton", { name: "Price" });
    expect(spin(view)).toMatchObject({ value: "1,234.5", description: "In euros" });
  });

  it("keeps the typed text as Stately's inputValue and commits on Enter", async () => {
    const changes: number[] = [];
    const view = await focused({ onChange: (value) => changes.push(value) }, false);
    await view.user.type("12.");
    expect(spin(view).value).toBe("12.");
    expect(changes).toEqual([]);
    await view.user.type("50");
    expect(spin(view).value).toBe("12.50");
    await view.user.keyboard("{Enter}");
    expect(changes).toEqual([12.5]);
    expect(spin(view).value).toBe("12.5");
  });

  it("commits on blur and refuses characters the locale cannot start a number with", async () => {
    const changes: number[] = [];
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        field({ onChange: (value) => changes.push(value) }, false),
        h("view", { focusable: true }, h("text", null, "next")),
      ),
    );
    expect(getFocused()?.kind).toBe("input");
    await view.user.type("a");
    expect(spin(view).value).toBe("");
    await view.user.type("7");
    await view.user.type("b");
    expect(spin(view).value).toBe("7");
    await view.user.keyboard("{Tab}");
    expect(getFocused()?.kind).not.toBe("input");
    expect(changes).toEqual([7]);
  });

  it("snaps to min, max and step on commit", async () => {
    const changes: number[] = [];
    const view = await focused(
      { minValue: 0, maxValue: 10, step: 5, onChange: (value) => changes.push(value) },
      false,
    );
    await view.user.type("99");
    await view.user.keyboard("{Enter}");
    expect(changes).toEqual([10]);
    expect(spin(view).value).toBe("10");
  });

  it("steps with ArrowUp/Down, ten steps with PageUp/Down, and jumps with Home/End", async () => {
    const changes: number[] = [];
    const view = await focused(
      { defaultValue: 50, minValue: 0, maxValue: 100, step: 2, onChange: (v) => changes.push(v) },
      false,
    );
    await view.user.keyboard("{ArrowUp}");
    expect(spin(view).value).toBe("52");
    await view.user.keyboard("{ArrowDown}");
    expect(spin(view).value).toBe("50");
    await view.user.keyboard("{PageUp}");
    expect(spin(view).value).toBe("70");
    await view.user.keyboard("{PageDown}{PageDown}{PageDown}{PageDown}");
    expect(spin(view).value).toBe("0");
    await view.user.keyboard("{End}");
    expect(spin(view).value).toBe("100");
    await view.user.keyboard("{ArrowUp}");
    expect(spin(view).value).toBe("100");
    await view.user.keyboard("{Home}");
    expect(spin(view).value).toBe("0");
    expect(changes.at(-1)).toBe(0);
  });

  it("pages without losing digits of a large or a finely stepped number", async () => {
    const changes: number[] = [];
    const onChange = (value: number): void => {
      changes.push(value);
    };
    const large = await focused({ defaultValue: 1234567890123, onChange }, false);
    await large.user.keyboard("{PageUp}");
    expect(changes.at(-1)).toBe(1234567890133);
    await large.unmount();
    const fine = await focused({ defaultValue: 0.07, step: 0.01, onChange }, false);
    await fine.user.keyboard("{PageUp}");
    expect(changes.at(-1)).toBe(0.17);
    await fine.unmount();
    const noisy = await focused({ defaultValue: 0, step: 0.07, onChange }, false);
    await noisy.user.keyboard("{PageUp}");
    expect(changes.at(-1)).toBe(0.7);
  });

  it("starts from the minimum when empty and from typed text, not the last committed value", async () => {
    const view = await focused({ minValue: 3 }, false);
    await view.user.keyboard("{ArrowUp}");
    expect(spin(view).value).toBe("3");
    await view.user.type("0");
    await view.user.keyboard("{ArrowUp}");
    expect(spin(view).value).toBe("31");
  });

  describe.each([
    ["en-US", "1,234.5", "1,234.5"],
    ["de-DE", "1.234,5", "1.234,5"],
  ])("locale %s", (locale, shown, typed) => {
    it("formats the value and parses the typed text", async () => {
      const changes: number[] = [];
      const view = await focused({ locale, onChange: (value) => changes.push(value) }, false);
      await view.user.type(typed);
      await view.user.keyboard("{Enter}");
      expect(changes).toEqual([1234.5]);
      expect(spin(view).value).toBe(shown);
    });
  });

  it("de-DE reads the comma as the decimal separator", async () => {
    const changes: number[] = [];
    const view = await focused(
      { locale: "de-DE", onChange: (value) => changes.push(value) },
      false,
    );
    await view.user.type("2,5");
    await view.user.keyboard("{Enter}");
    expect(changes).toEqual([2.5]);
    expect(spin(view).value).toBe("2,5");
    await view.user.keyboard("{ArrowUp}");
    expect(spin(view).value).toBe("3");
  });

  it("pastes '1,234.5' in en-US as 1234.5", async () => {
    const changes: number[] = [];
    const view = await focused({ onChange: (value) => changes.push(value) }, false);
    await view.user.keyboard("\u001b[200~1,234.5\u001b[201~");
    expect(spin(view).value).toBe("1,234.5");
    await view.user.keyboard("{Enter}");
    expect(changes).toEqual([1234.5]);
  });

  it("pastes '1,234.5' in de-DE as the decimal 1,235", async () => {
    const changes: number[] = [];
    const view = await focused(
      { locale: "de-DE", onChange: (value) => changes.push(value) },
      false,
    );
    await view.user.keyboard("\u001b[200~1,234.5\u001b[201~");
    await view.user.keyboard("{Enter}");
    // The comma is the decimal separator and the point a group mark: 1,2345 rounds to 1,235.
    expect(changes).toEqual([1.235]);
    expect(spin(view).value).toBe("1,235");
  });

  it("formats currency and percent", async () => {
    const view = await mount(
      field({ defaultValue: 12.5, formatOptions: { style: "currency", currency: "USD" } }, false),
    );
    expect(spin(view).value).toBe("$12.50");
    const percent = await mount(
      field({ defaultValue: 0.25, formatOptions: { style: "percent" } }, false),
    );
    expect(spin(percent).value).toBe("25%");
    await percent.user.keyboard("{Tab}{ArrowUp}");
    expect(spin(percent).value).toBe("26%");
  });

  it("is controlled: the value prop wins and a rejected change is restored", async () => {
    const changes: number[] = [];
    const view = await focused({ value: 5, onChange: (value) => changes.push(value) }, false);
    await view.user.keyboard("{ArrowUp}");
    expect(changes).toEqual([6]);
    expect(spin(view).value).toBe("5");
    await view.rerender(field({ value: 8, onChange: (value) => changes.push(value) }, false));
    expect(spin(view).value).toBe("8");
  });

  it("steps from the press of Increase and Decrease and leaves focus on the input", async () => {
    const changes: number[] = [];
    const view = await focused(
      { defaultValue: 1, minValue: 0, maxValue: 2, onChange: (value) => changes.push(value) },
      true,
    );
    await view.user.press(view.getByText("+"));
    expect(spin(view).value).toBe("2");
    expect(getFocused()?.kind).toBe("input");
    // At the maximum the button is disabled.
    const nodes = view.accessibility().nodes.filter((node) => node.role === "button");
    expect(nodes.find((node) => node.name === "Increase")?.state.disabled).toBe(true);
    await view.user.press(view.getByText("-"));
    await view.user.press(view.getByText("-"));
    expect(spin(view).value).toBe("0");
    expect(changes).toEqual([2, 1, 0]);
  });

  it("keeps stepping while a step button is held and stops on release", async () => {
    const view = await focused({ defaultValue: 0 }, true);
    const button = view.getByText("+");
    vi.useFakeTimers(FAKE_CLOCK);
    await view.user.pointer({ target: button, action: "down" });
    await vi.advanceTimersByTimeAsync(900);
    await view.user.pointer({ target: button, action: "up" });
    const held = Number(spin(view).value);
    expect(held).toBeGreaterThan(2);
    await vi.advanceTimersByTimeAsync(300);
    expect(Number(spin(view).value)).toBe(held);
  });

  it("keeps the step buttons out of the Tab order", async () => {
    const view = await focused({ defaultValue: 1 });
    await view.user.keyboard("{Tab}");
    expect(getFocused()?.kind).not.toBe("view");
  });

  it("disabled: nothing edits and the field publishes disabled", async () => {
    const changes: number[] = [];
    const view = await mount(
      field({ defaultValue: 4, isDisabled: true, onChange: (value) => changes.push(value) }),
    );
    await view.user.keyboard("{Tab}{ArrowUp}");
    await view.user.press(view.getByText("+"));
    expect(changes).toEqual([]);
    expect(spin(view)).toMatchObject({ value: "4", state: { disabled: true } });
  });

  it("read only: shows the number and refuses typing and stepping", async () => {
    const changes: number[] = [];
    const view = await focused({
      defaultValue: 4,
      isReadOnly: true,
      onChange: (v) => changes.push(v),
    });
    await view.user.type("9");
    await view.user.keyboard("{ArrowUp}{Enter}");
    await view.user.press(view.getByText("+"));
    expect(spin(view).value).toBe("4");
    expect(changes).toEqual([]);
  });

  it("reports an invalid number through FieldError and data-invalid", async () => {
    const view = await mount(
      h(
        NumberField,
        {
          "aria-label": "Even",
          defaultValue: 4,
          validate: (value) => [null, "Must be even"][value % 2],
        },
        h(Group, null, h(Input)),
        h(FieldError),
      ),
    );
    expect(spin(view).description).toBeNull();
    expect(view.queryByText("Must be even")).toBeNull();
    await view.user.keyboard("{ArrowUp}");
    expect(view.queryByText("Must be even")).not.toBeNull();
    expect(spin(view).description).toBe("Must be even");
    await view.user.keyboard("{ArrowUp}");
    expect(view.queryByText("Must be even")).toBeNull();
    expect(spin(view).description).toBeNull();
  });

  it("themes: className, style and children accept render-prop functions", async () => {
    const seen: string[] = [];
    const view = await mount(
      h(NumberField, {
        "aria-label": "Amount",
        isRequired: true,
        className: (values) => (seen.push(`${values.isRequired}/${values.isFocusWithin}`), "flex"),
        style: () => ({}),
        children: () => h(Group, null, h(Input, { className: () => "text-foreground" })),
      }),
    );
    await view.user.keyboard("{Tab}");
    expect(seen).toContain("true/false");
    expect(seen.at(-1)).toBe("true/true");
  });

  it("survives rapid input, long content and a 10-column terminal", async () => {
    const view = await focused({ defaultValue: 0, maxValue: 1000 });
    await view.user.keyboard("{ArrowUp}".repeat(60));
    expect(spin(view).value).toBe("60");
    await view.user.type("9".repeat(40));
    await view.user.keyboard("{Enter}");
    expect(spin(view).value).toBe("1,000");
    await view.user.resize(10, 4);
    const widest = Math.max(
      ...view
        .frame()
        .split("\n")
        .map((line) => line.length),
    );
    expect(widest).toBeLessThanOrEqual(10);
  });
});
