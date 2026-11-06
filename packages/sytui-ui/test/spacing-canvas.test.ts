import { describe, expect, it } from "vitest";

import { View, type UIElement } from "@sytui/jsx";
import { Button, Text } from "../src/index.ts";
import { renderNative, requireRender, type NativeRendered } from "./helpers.ts";

function render(element: UIElement, columns = 20, rows = 5): NativeRendered {
  return requireRender(
    renderNative(element, {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns, rows },
    }),
  );
}

/** Position of the first cell span holding the first character of `text`. */
function at(rendered: NativeRendered, text: string): { row: number; column: number } {
  const span = rendered.cellFrame.spans.find((candidate) => candidate.text === text[0]);
  if (span === undefined) throw new Error(`no span with ${text}`);
  return { row: span.row, column: span.startColumn };
}

describe("padding utilities and style props", () => {
  it.each([
    ["p-1", { row: 1, column: 1 }],
    ["px-2", { row: 0, column: 2 }],
    ["py-1", { row: 1, column: 0 }],
    ["pl-3", { row: 0, column: 3 }],
    ["pt-2", { row: 2, column: 0 }],
    ["px-2 py-1", { row: 1, column: 2 }],
  ])("%s offsets the child", (className, expected) => {
    const rendered = render(View({ className, children: Text({ text: "ab" }) }));
    expect(at(rendered, "ab")).toEqual(expected);
  });

  it("applies paddingLeft and paddingRight style props", () => {
    const rendered = render(
      View({
        style: { layout: { paddingLeft: 3, paddingRight: 2 } },
        children: Text({ text: "ab" }),
      }),
    );
    expect(at(rendered, "ab")).toEqual({ row: 0, column: 3 });
  });
});

describe("Button label", () => {
  it("pads and centres the label inside its filled pill", () => {
    const rendered = render(
      Button({
        label: "Go",
        variant: "primary",
        className: "w-12",
        children: Text({ text: "Go" }),
      }),
      20,
      3,
    );
    // Border (1) + padding (2) leaves 6 cells; a centred 2-cell label starts at column 1+2+2.
    expect(at(rendered, "Go").column).toBe(5);
  });

  it("keeps a minimum horizontal padding when the pill hugs its label", () => {
    const rendered = render(
      View({
        className: "row",
        children: Button({
          label: "Go",
          variant: "primary",
          className: "w-auto",
          children: Text({ text: "Go" }),
        }),
      }),
      20,
      3,
    );
    expect(at(rendered, "Go").column).toBeGreaterThanOrEqual(2);
  });
});
