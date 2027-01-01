import { createContext, createElement as h, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  FieldContext,
  Provider,
  provide,
  useContextProps,
  useField,
  useLabel,
  useSlottedContext,
  type LabelResult,
  type SlottedContextValue,
  type UseFieldProps,
} from "../../src/components/shared/index.ts";
import { createSlotContext } from "../../src/components/shared/slots.ts";
import { Button } from "../../src/components/button/button.ts";
import { FieldError, FieldErrorContext } from "../../src/components/field-error/field-error.ts";
import { Label, LabelContext } from "../../src/components/label/label.ts";
import { Text, TextContext } from "../../src/components/text/text.ts";
import { getFocused } from "../../src/direct-focus.ts";
import { mount, unmountAll } from "./support.ts";

interface DemoFieldProps extends UseFieldProps {
  withLabel?: boolean;
  withDescription?: boolean;
  invalid?: boolean;
}

/** A text field assembled the way the real fields are: `useField` plus slot contexts. */
function DemoField({
  withLabel = true,
  withDescription = true,
  invalid = false,
  ...rest
}: DemoFieldProps): ReactElement {
  const { labelProps, fieldProps, descriptionProps, errorMessageProps, context } = useField(rest);
  return h(
    FieldContext.Provider,
    { value: context },
    h(
      Provider,
      {
        values: [
          provide(LabelContext, labelProps),
          provide(TextContext, {
            slots: { description: descriptionProps, errorMessage: errorMessageProps },
          }),
          provide(FieldErrorContext, { isInvalid: invalid, validationErrors: ["Too short"] }),
        ],
      },
      h(
        "view",
        { className: "flex-col" },
        withLabel ? h(Label, null, "Email") : null,
        h("input", { ...fieldProps, id: "control", value: "", onChange: () => undefined }),
        withDescription ? h(Text, { slot: "description" }, "We never share it") : null,
        h(FieldError),
      ),
    ),
  );
}

/** A valid field that turns invalid when its button is pressed. */
function TurnsInvalid(): ReactElement {
  const [invalid, setInvalid] = useState(false);
  return h(
    "div",
    null,
    h(DemoField, { invalid }),
    h(Button, { onPress: () => setInvalid(true) }, "check"),
  );
}

describe("useField", () => {
  afterEach(unmountAll);

  it("names the control from its Label and describes it from the description slot", async () => {
    const view = await mount(h(DemoField));
    view.getByRole("textbox", { name: "Email" });
    const nodes = view.accessibility().nodes;
    const input = nodes.find((node) => node.role === "textbox");
    expect(input?.description).toBe("We never share it");
  });

  it("references only the slots that are rendered", async () => {
    const view = await mount(
      h(DemoField, { withDescription: false, withLabel: false, "aria-label": "Address" }),
    );
    const input = view.accessibility().nodes.find((node) => node.role === "textbox");
    expect(input?.name).toBe("Address");
    expect(input?.description).toBeNull();
    expect(input?.relationships).toEqual([]);
  });

  it("prefers the rendered Label over aria-label for the name", async () => {
    const view = await mount(h(DemoField, { "aria-label": "Ignored" }));
    expect(view.getByRole("textbox", { name: "Email" })).toMatchObject({
      role: "textbox",
      name: "Email",
    });
  });

  it("describes the control by the error while the field is invalid, as a polite status", async () => {
    const view = await mount(h(TurnsInvalid));
    // Live text is announced by the frame in which it appears.
    await view.user.press(view.getByRole("button", { name: "check" }));
    const nodes = view.accessibility().nodes;
    const input = nodes.find((node) => node.role === "textbox");
    expect(input?.description).toBe("We never share it Too short");
    const status = nodes.find((node) => node.role === "status");
    expect(view.getByRole("status").text).toBe("Too short");
    expect(input?.relationships).toContain(status?.id);
    expect(view.accessibility().liveUpdates.some((update) => update.politeness === "polite")).toBe(
      true,
    );
  });

  it("renders no error while valid", async () => {
    const view = await mount(h(DemoField));
    expect(view.queryByText("Too short")).toBeNull();
    expect(view.queryByRole("status")).toBeNull();
  });

  it("focuses the control when the label is pressed", async () => {
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        h("view", { id: "other", focusable: true }, h("text", null, "other")),
        h(DemoField),
      ),
    );
    expect(getFocused()?.id).toBe("other");
    await view.user.press(view.getByText("Email"));
    expect(getFocused()?.id).toBe("control");
  });

  it("keeps the label out of the accessibility tree as a control (it is text, not a button)", async () => {
    const view = await mount(h(DemoField));
    expect(view.queryByRole("button")).toBeNull();
  });
});

describe("useLabel", () => {
  afterEach(unmountAll);

  it("returns aria-label for a plain label and joins ids for labelledby", async () => {
    let result: LabelResult | undefined;
    const Probe = (): ReactElement => {
      result = useLabel({ label: "Name", "aria-labelledby": "x" }, true);
      return h("text", null, "p");
    };
    await mount(h(Probe));
    expect(result?.fieldProps["aria-label"]).toBe("Name");
    expect(result?.fieldProps["aria-labelledby"]).toBe(`${String(result?.labelProps.id)} x`);
  });
});

describe("slot contexts", () => {
  afterEach(unmountAll);

  interface BoxProps {
    slot?: string | null;
    tag?: string;
  }
  const BoxContext = createSlotContext<BoxProps, unknown>();
  function Box(props: BoxProps): ReactElement {
    const [merged] = useContextProps(props, BoxContext);
    return h("text", null, merged.tag ?? "none");
  }

  it("picks the slot's props, and the component's own props win over the context", async () => {
    const view = await mount(
      h(
        BoxContext.Provider,
        { value: { slots: { a: { tag: "from-a" }, b: { tag: "from-b" } } } },
        h(
          "view",
          { className: "flex flex-col" },
          h(Box, { slot: "a" }),
          h(Box, { slot: "b", tag: "own" }),
        ),
      ),
    );
    expect(view.getByText("from-a")).toMatchObject({ text: "from-a" });
    expect(view.getByText("own")).toMatchObject({ text: "own" });
  });

  it("throws for an unknown slot and lists the valid names", async () => {
    await expect(
      mount(
        h(BoxContext.Provider, { value: { slots: { a: { tag: "x" } } } }, h(Box, { slot: "zzz" })),
      ),
    ).rejects.toThrow(/Invalid slot "zzz"\. Valid slot names are "a"\./u);
  });

  it("slot={null} opts out of the context; a plain value applies without slots", async () => {
    const view = await mount(
      h(
        BoxContext.Provider,
        { value: { tag: "plain" } },
        h("view", { className: "flex flex-col" }, h(Box, null), h(Box, { slot: null })),
      ),
    );
    expect(view.getByText("plain")).toMatchObject({ text: "plain" });
    expect(view.getByText("none")).toMatchObject({ text: "none" });
  });

  it("useSlottedContext reads a slot directly", async () => {
    const Context = createContext<SlottedContextValue<string>>({ slots: { s: "value" } });
    let read: string | null | undefined;
    const Probe = (): ReactElement => {
      read = useSlottedContext(Context, "s");
      return h("text", null, "p");
    };
    await mount(h(Probe));
    expect(read).toBe("value");
  });
});
