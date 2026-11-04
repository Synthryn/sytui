import { describe, expect, it } from "vitest";

import { CATALOGUE } from "../src/index.ts";
import { renderNative, requireRender } from "./helpers.ts";

/**
 * SYTUI-3049: every catalogue example keeps its displayed source, its metadata
 * props and its rendered result in agreement. Examples that intentionally paint
 * no text are listed with the reason; any other empty example is a defect.
 */
const INTENTIONALLY_TEXTLESS: Readonly<Record<string, string>> = {
  Canvas:
    "vector shapes paint as a graphics surface; the cell frame has no text without cellFallback",
  Icon: "the example sets no glyph or cellFallback, so only the accessible label names it",
  PromptCompletion: "no completions are supplied, so the list is empty by design",
  PromptHistory: "no history entries are supplied, so the list is empty by design",
  ScrollBarCorner: "a one-cell junction filler without text",
  Spacer: "a flexible gap without content",
};

const EXAMPLES = CATALOGUE.flatMap((entry) =>
  entry.examples.map((example) => ({
    name: entry.name,
    id: example.id,
    example,
    textless: Object.hasOwn(INTENTIONALLY_TEXTLESS, entry.name),
    /** Children render as the element body, so the source must close the element. */
    body: Object.hasOwn(example.props, "children") ? `</${entry.name}>` : "",
  })),
);

/** Whether the JSX source names the prop as an attribute, boolean shorthand or object key. */
function sourceNames(source: string, key: string): boolean {
  return new RegExp(`\\b${key}\\b`, "u").test(source);
}

describe.each(EXAMPLES)("$name/$id example", ({ example, textless, body }) => {
  it("names every metadata prop in its source, children as the element body", () => {
    const attributes = Object.keys(example.props).filter((key) => key !== "children");
    expect(attributes.filter((key) => !sourceNames(example.source, key))).toEqual([]);
    expect(example.source).toContain(body);
  });

  it("renders text unless it is a listed textless example", () => {
    const frame = requireRender(
      renderNative(example.render(), {
        baseRevision: null,
        revision: 1n,
        sessionGeneration: 1n,
        viewport: { columns: 80, rows: 24 },
      }),
    ).cellFrame;
    const painted = frame.spans.some((span) => span.text.trim() !== "");
    expect(painted).toBe(!textless);
  });
});

describe("textless example reasons", () => {
  it("name only components that have an example", () => {
    expect(
      Object.keys(INTENTIONALLY_TEXTLESS).filter(
        (name) => !CATALOGUE.some((entry) => entry.name === name),
      ),
    ).toEqual([]);
    expect(Object.values(INTENTIONALLY_TEXTLESS).every((reason) => reason.length > 10)).toBe(true);
  });
});
