import { describe, expect, it } from "vitest";
import { textOf } from "./helpers.ts";
import { nativeTextWrap } from "./native-wrap.ts";
import { resolveViewportElement, type UIElement } from "@sytui/jsx";
import {
  MAX_RICH_TEXT_BLOCKS,
  MAX_RICH_TEXT_BLOCK_ITEMS,
  RichTextBlocks,
  copyRichTextBlocks,
  createRichTextBlocksModel,
} from "../src/rich-text-blocks.ts";
import { MAX_RICH_TEXT_RUNS } from "../src/rich-text.ts";

function findByText(element: UIElement, text: string): UIElement | undefined {
  if (element.props.text === text) return element;
  for (const child of element.children) {
    const found = findByText(child, text);
    if (found !== undefined) return found;
  }
  return undefined;
}

describe("RichText block flow", () => {
  it("renders paragraphs, nested lists, and quoted content through inline spans", () => {
    const surface = RichTextBlocks({
      columns: 20,
      blocks: [
        { kind: "paragraph", text: "intro" },
        {
          kind: "list",
          ordered: true,
          items: [
            { text: "first" },
            {
              text: "second",
              blocks: [{ kind: "list", items: [{ text: "nested" }] }],
            },
          ],
        },
        { kind: "quote", text: "quoted" },
      ],
    });

    expect(textOf(surface)).toBe("intro1. first2. second- nested│ quoted");
    expect(surface.props.style).toMatchObject({
      layout: { direction: "column", width: { kind: "fraction" }, gap: 1 },
    });
    expect(surface.children[1]?.props.semantics).toMatchObject({ role: "list" });
    expect(surface.children[2]?.props.semantics).toMatchObject({ role: "region", name: "quote" });
  });

  it("keeps source ranges and copy independent of visual markers", () => {
    const model = createRichTextBlocksModel([
      { kind: "paragraph", spans: [{ text: "one", sourceRange: { start: 0, end: 3 } }] },
      {
        kind: "list",
        items: [{ spans: [{ text: "two", sourceRange: { start: 4, end: 7 } }] }],
      },
    ]);
    const surface = RichTextBlocks({
      columns: 40,
      blocks: [
        { kind: "paragraph", spans: [{ text: "one", sourceRange: { start: 0, end: 3 } }] },
        {
          kind: "list",
          items: [{ spans: [{ text: "two", sourceRange: { start: 4, end: 7 } }] }],
        },
      ],
      selection: { start: 0, end: 7 },
    });

    expect(model.spans.map((span) => [span.sourceStart, span.sourceEnd])).toEqual([
      [0, 3],
      [4, 7],
    ]);
    expect(copyRichTextBlocks(model, { start: 0, end: 7 })).toBe("one\ntwo");
    expect(findByText(surface, "two")?.props).toMatchObject({
      sourceStart: 4,
      sourceEnd: 7,
      selected: true,
      selectable: true,
    });
  });

  it("wraps grapheme widths within paragraph, list, and quote content", () => {
    const surface = resolveViewportElement(
      RichTextBlocks({
        columns: 4,
        blocks: [
          { kind: "paragraph", spans: [{ text: "a界😀b" }] },
          { kind: "list", ordered: true, items: [{ text: "ab" }] },
          { kind: "quote", text: "abc" },
        ],
      }),
      { viewport: { columns: 4, rows: 8 }, textWrap: nativeTextWrap },
    );

    expect(textOf(surface)).toBe("a界😀b1. ab│ abc");
    const paragraph = surface.children[0];
    const listItemBody = surface.children[1]?.children[0]?.children[1];
    const quoteContent = surface.children[2]?.children[0]?.children[1];
    expect(paragraph?.children.map(textOf)).toEqual(["a界", "😀b"]);
    expect(listItemBody?.children[0]?.children.map(textOf)).toEqual(["a", "b"]);
    expect(quoteContent?.children.map(textOf)).toEqual(["ab", "c"]);
  });

  it("supports replaceable parts, no-color markers, and responsive resolution", () => {
    const responsive = RichTextBlocks({
      noColor: true,
      partStyles: {
        marker: { className: "bold" },
        paragraph: { className: "fg-accent" },
      },
      blocks: [
        { kind: "paragraph", text: "body" },
        { kind: "list", items: [{ text: "item" }] },
      ],
    });
    const surface = resolveViewportElement(responsive, {
      viewport: { columns: 20, rows: 8 },
      textWrap: nativeTextWrap,
    });
    const marker = findByText(surface, "- ");
    expect(marker?.props.className).toBe("bold");
    expect(marker?.props.tone).toBeUndefined();
    expect(surface.children[0]?.props.className).toBe("fg-accent");
    expect(surface.props.style).toMatchObject({ conditions: ["narrow"] });
  });

  it("bounds tiny and pathological block input before projection", () => {
    const tiny = RichTextBlocks({ columns: 1, blocks: [{ kind: "list", items: [{ text: "x" }] }] });
    expect(tiny.props.style).toMatchObject({ layout: { overflowX: "clip" } });
    expect(() => {
      Reflect.apply(createRichTextBlocksModel, undefined, [[{ kind: "list", items: "bad" }]]);
    }).toThrow(/items must be an array/u);
    const emptyRuns = Array.from({ length: MAX_RICH_TEXT_RUNS + 1 }, () => ({ text: "" }));
    expect(() => createRichTextBlocksModel([{ kind: "paragraph", runs: emptyRuns }])).toThrow(
      /at most 512 runs/u,
    );
    expect(MAX_RICH_TEXT_BLOCKS).toBeGreaterThan(0);
    expect(MAX_RICH_TEXT_BLOCK_ITEMS).toBeGreaterThan(0);
  });
});
