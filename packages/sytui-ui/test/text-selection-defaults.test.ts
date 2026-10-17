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
        const spans = renderer.native.applied.nativeFrame?.spans.filter((span) =>
          /^[Copy]+$/u.test(span.text),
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

  it.each(["default", "true", "false"] as const)(
    "retains responsive text intent across viewport reprojection: %s",
    async (intent) => {
      let activations = 0;
      const renderer = renderComponent(
        View({
          bindings: [{ commandId: "activate", title: "Activate" }],
          children: Text({
            text: "Fallback",
            responsive: { narrowText: "Copy", wideText: "CopyWide" },
            ...(intent === "default" ? {} : { selectable: intent === "true" }),
          }),
        }),
        {
          viewport: { columns: 80, rows: 8 },
          actions: {
            activate: () => {
              activations += 1;
            },
          },
        },
      );
      try {
        for (const [index, columns] of [80, 20, 80].entries()) {
          const resized = await renderer.dispatchResize({ columns, rows: 8 });
          expect(resized.ok).toBe(true);
          const expectedText = columns < 40 ? "Copy" : "CopyWide";
          for (const action of ["press", "move", "release"] as const) {
            expect(renderer.native.acknowledgement.accepted).toBe(true);
            const spans = renderer.native.applied.nativeFrame?.spans.filter((span) =>
              /^[CopyWide]+$/u.test(span.text),
            );
            const first = spans?.[0];
            const last = spans?.at(-1);
            if (first === undefined || last === undefined)
              throw new Error("responsive painted label missing");
            expect(spans?.map((span) => span.text).join("")).toBe(expectedText);
            const result = await renderer.dispatchPointer({
              action,
              button: "primary",
              column: action === "press" ? first.column : last.column + last.width - 1,
              row: action === "press" ? first.row : last.row,
            });
            expect(result.ok).toBe(true);
            expect(renderer.output.textSelection?.hasSelection).toBe(intent === "true");
          }
          expect(renderer.textSelection.copy()).toBe(intent === "true" ? expectedText : "");
          expect(activations).toBe(index + 1);
        }
      } finally {
        expect(renderer.dispose()).toMatchObject({ ok: true });
      }
    },
  );
});
