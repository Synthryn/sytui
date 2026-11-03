import { describe, expect, it } from "vitest";

import { View } from "@sytui/jsx";
import { Card, Text } from "../src/index.ts";
import { renderNative, requireRender, type NativeRendered } from "./helpers.ts";

function render(
  element: Parameters<typeof renderNative>[0],
  columns = 24,
  rows = 6,
): NativeRendered {
  return requireRender(
    renderNative(element, {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns, rows },
    }),
  );
}

/** Attributes of the style that paints the first letter of `text`. */
function attributesOf(rendered: NativeRendered, text: string): readonly string[] {
  expect(texts(rendered)).toContain(text);
  const span = rendered.cellFrame.spans.find((candidate) =>
    candidate.text.startsWith(text.slice(0, 1)),
  );
  expect(span, text).toBeDefined();
  const style = rendered.cellFrame.styles.find((candidate) => candidate.id === span?.styleId);
  return style?.attributes ?? [];
}

/** Every painted span's text, in paint order. */
function texts(rendered: NativeRendered): string {
  return rendered.cellFrame.spans.map((span) => span.text).join("");
}

describe("Text weight and italic", () => {
  it("paints bold and italic cells and keeps the tone's own emphasis", () => {
    expect(attributesOf(render(Text({ text: "Heavy", weight: "bold" })), "Heavy")).toContain(
      "bold",
    );
    expect(attributesOf(render(Text({ text: "Slanted", italic: true })), "Slanted")).toContain(
      "italic",
    );
    const muted = attributesOf(
      render(Text({ text: "Quiet", tone: "muted", weight: "bold", italic: true })),
      "Quiet",
    );
    expect(muted).toEqual(expect.arrayContaining(["dim", "bold", "italic"]));
    expect(attributesOf(render(Text({ text: "Plain" })), "Plain")).not.toContain("bold");
  });
});

describe("Text authored typography", () => {
  it("degrades semibold and heavier to bold cells and keeps lighter weights normal", () => {
    for (const weight of [600, "semibold", 700, 900, "black"] as const) {
      expect(
        attributesOf(render(Text({ text: "Heavy", weight })), "Heavy"),
        String(weight),
      ).toContain("bold");
    }
    for (const weight of [100, "thin", 400, "medium", 500] as const) {
      expect(
        attributesOf(render(Text({ text: "Light", weight })), "Light"),
        String(weight),
      ).not.toContain("bold");
    }
  });

  it("renders family and display size at 1x in cells without changing the text", () => {
    const plain = render(Text({ text: "Display" }));
    const display = render(Text({ text: "Display", family: "mono", size: "4xl", weight: 800 }));
    expect(texts(display)).toBe(texts(plain));
    expect(display.cellFrame.spans.map((span) => span.text)).toEqual(
      plain.cellFrame.spans.map((span) => span.text),
    );
  });

  it("rejects a weight outside the 100-900 scale", () => {
    // @ts-expect-error 450 is not on the 100-900 weight scale.
    expect(() => Text({ text: "Bad", weight: 450 })).toThrow(RangeError);
  });
});

describe("Card", () => {
  it("frames its content in a bordered surface on cells", () => {
    const rendered = render(
      View({ children: [Card({ label: "summary", children: Text({ text: "Done" }) })] }),
      16,
      5,
    );
    // A one-cell border surrounds the content; radius rounds its corners.
    const painted = texts(rendered);
    for (const glyph of ["╭", "╮", "╰", "╯", "│", "Done"]) expect(painted).toContain(glyph);
  });

  it("squares the corners when radius is none", () => {
    const rendered = render(
      View({ children: [Card({ radius: "none", children: Text({ text: "Done" }) })] }),
      16,
      5,
    );
    const painted = texts(rendered);
    for (const glyph of ["┌", "┐", "└", "┘"]) expect(painted).toContain(glyph);
    expect(painted).not.toContain("╭");
  });
});
