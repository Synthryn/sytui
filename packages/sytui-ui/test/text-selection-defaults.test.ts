import { describe, expect, it } from "vitest";
import { renderComponent } from "@sytui/testing";
import { View } from "@sytui/jsx";
import { Button, FormField, Text } from "../src/index.ts";
import { applyPartStyle, scopedElement } from "../src/component-utils.ts";

describe("painted text selection intent", () => {
  it.each([
    "button-default",
    "field-default",
    "field-explicit-true",
    "field-explicit-false",
    "field-disabled-default",
    "field-disabled-explicit-true",
    "field-disabled-explicit-false",
    "plain-default",
    "plain-false",
    "generic-default",
    "explicit-true",
    "explicit-false",
    "styled-default",
    "disabled-default",
  ] as const)("preserves selection and release activation contracts: %s", async (variant) => {
    let calls = 0;
    const explicit =
      variant === "explicit-true" ||
      variant === "field-explicit-true" ||
      variant === "field-disabled-explicit-true"
        ? true
        : variant === "explicit-false" ||
            variant === "plain-false" ||
            variant === "field-explicit-false" ||
            variant === "field-disabled-explicit-false"
          ? false
          : undefined;
    const source = Text({
      text: "Copy",
      ...(explicit === undefined ? {} : { selectable: explicit }),
    });
    const label =
      variant === "styled-default"
        ? scopedElement(applyPartStyle(source, { className: "bold" }), 15, "labels", "copy", 0)
        : source;
    const disabled =
      variant === "disabled-default" ||
      variant === "field-disabled-default" ||
      variant === "field-disabled-explicit-true" ||
      variant === "field-disabled-explicit-false";
    const root = variant.startsWith("field-")
      ? FormField({
          id: "field",
          label: "Field",
          disabled,
          bindings: [{ commandId: "activate", title: "Activate" }],
          children: label,
        })
      : variant === "plain-default" || variant === "plain-false"
        ? label
        : variant === "generic-default"
          ? View({ bindings: [{ commandId: "activate", title: "Activate" }], children: label })
          : Button({ label: "Copy", commandId: "activate", disabled, children: label });
    const renderer = renderComponent(root, {
      viewport: { columns: 40, rows: 8 },
      actions: {
        activate: () => {
          calls += 1;
        },
      },
    });
    try {
      const points = (): {
        first: { column: number; row: number };
        last: { column: number; row: number };
      } => {
        expect(renderer.native.acknowledgement.accepted).toBe(true);
        const spans = renderer.native.applied.nativeFrame?.spans.filter(
          (span) => span.text.length > 0 && [...span.text].every((glyph) => "Copy".includes(glyph)),
        );
        const first = spans?.[0];
        const last = spans?.at(-1);
        if (first === undefined || last === undefined)
          throw new Error("painted copy label missing");
        return {
          first: { column: first.column, row: first.row },
          last: { column: last.column + last.width - 1, row: last.row },
        };
      };
      for (const phase of ["press", "move", "release"] as const) {
        const range = points();
        const result = await renderer.dispatchPointer({
          ...(phase === "press" ? range.first : range.last),
          action: phase,
          button: "primary",
        });
        expect(result.ok).toBe(true);
        expect(renderer.output.textSelection?.hasSelection).toBe(
          explicit === true || variant === "plain-default",
        );
      }
      expect(renderer.output.textSelection?.selectedText).toBe(
        explicit === true || variant === "plain-default" ? "Copy" : "",
      );
      expect(calls).toBe(
        disabled || variant === "plain-default" || variant === "plain-false" ? 0 : 1,
      );
    } finally {
      expect(renderer.dispose()).toMatchObject({ ok: true });
    }
  });
});
