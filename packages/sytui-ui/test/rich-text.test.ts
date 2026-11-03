import { renderNative, textOf } from "./helpers.ts";
import { describe, expect, it } from "vitest";

import {
  MAX_RICH_TEXT_LENGTH,
  MAX_RICH_TEXT_RUNS,
  RichText,
  type UIElement,
  type RichTextRun,
} from "../src/index.ts";
import {
  copyRichText,
  createRichTextModel,
  findRichTextMatches,
  MAX_RICH_TEXT_SEMANTIC_VALUE,
} from "../src/rich-text.ts";
import { wrapRichTextModel } from "../src/rich-text-block-model.ts";

function renderAt(element: UIElement) {
  const result = renderNative(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: { columns: 40, rows: 4 },
  });
  return result.value;
}

describe("RichText", () => {
  it("composes styled runs on the canonical document surface", () => {
    const runs: readonly RichTextRun[] = [
      { text: "status: ", className: "fg-muted" },
      { text: "ready", className: "fg-success bold" },
      { text: " · 42ms", tone: "accent" },
    ];
    const element = RichText({ label: "build status", runs });

    expect(textOf(element)).toBe("status: ready · 42ms");
    expect(element.props).toMatchObject({
      semantics: { role: "document", name: "build status", value: "status: ready · 42ms" },
      style: { layout: { direction: "row", overflow: "clip" } },
    });
    expect(element.children[1]?.props).toMatchObject({ className: "fg-success bold" });

    const rendered = renderAt(element);
    expect(rendered.scene.nodes.some((node) => node.semantics?.role === "document")).toBe(true);
    expect(rendered.cellFrame.columns).toBe(40);
  });

  it("rejects unbounded run collections before scene projection", () => {
    const tooManyRuns = Array.from({ length: MAX_RICH_TEXT_RUNS + 1 }, () => ({ text: "x" }));
    expect(() => RichText({ runs: tooManyRuns })).toThrow(/at most 512 runs/u);

    const tooMuchText = [{ text: "x".repeat(MAX_RICH_TEXT_LENGTH + 1) }];
    expect(() => RichText({ runs: tooMuchText })).toThrow(/UTF-16 code units/u);
  });

  it("keeps the accessible value bounded while preserving styled run text", () => {
    const element = RichText({
      label: "   ",
      runs: [{ text: "😀".repeat(MAX_RICH_TEXT_SEMANTIC_VALUE) }],
    });
    expect(element.props.label).toBe("rich text");
    expect(element.props.semantics).toMatchObject({
      value: "😀".repeat(MAX_RICH_TEXT_SEMANTIC_VALUE).slice(0, MAX_RICH_TEXT_SEMANTIC_VALUE),
    });
    const rendered = renderAt(element);
    expect(rendered.cellFrame.columns).toBe(40);
    expect(rendered.scene.nodes.some((node) => node.semantics?.role === "document")).toBe(true);
  });

  it("normalizes immutable source ranges without splitting graphemes", () => {
    const model = createRichTextModel([
      { text: "😀", kind: "emphasis" },
      { text: " docs", sourceRange: { start: 4, end: 9 } },
    ]);

    expect(
      model.spans.map(({ text, sourceStart, sourceEnd }) => ({ text, sourceStart, sourceEnd })),
    ).toEqual([
      { text: "😀", sourceStart: 0, sourceEnd: 2 },
      { text: " docs", sourceStart: 4, sourceEnd: 9 },
    ]);
    expect(Object.isFrozen(model)).toBe(true);
    expect(Object.isFrozen(model.spans)).toBe(true);
    expect(Object.isFrozen(model.spans[0])).toBe(true);
    expect(() => createRichTextModel([{ text: "e" }, { text: "\u0301" }])).toThrow(
      /splits a grapheme/u,
    );
  });

  it("keeps link/code semantics and copy/search metadata on native spans", () => {
    const model = createRichTextModel([
      { text: "docs", kind: "link", href: "https://example.test/docs" },
      { text: " secret", kind: "code", copyText: " value", searchable: false },
    ]);
    const element = RichText({
      spans: model.spans,
      selection: { start: 0, end: 4 },
      search: "docs",
      style: { paint: { foreground: "success" } },
    });

    expect(element.children.map((child) => child.props)).toMatchObject([
      {
        kind: "link",
        selectable: true,
        sourceStart: 0,
        sourceEnd: 4,
        selected: true,
        searchMatch: true,
        semantics: { role: "link", value: "https://example.test/docs" },
      },
      {
        kind: "code",
        selectable: true,
        searchable: false,
        copyText: " value",
      },
    ]);
    expect(element.children[1]?.props.style).toMatchObject({ paint: { emphasis: ["dim"] } });
    expect(copyRichText(model, { start: 0, end: 4 })).toBe("docs");
    expect(findRichTextMatches(model, "secret").matches).toEqual([]);
    expect(findRichTextMatches(model, "DOCS").matches).toEqual([
      { start: 0, end: 4, spanIndex: 0 },
    ]);
  });

  it("fails closed for unsafe link URIs without hiding their text", () => {
    const element = RichText({
      runs: [{ text: "run command", kind: "link", href: "javascript:alert(1)" }],
    });
    const link = element.children[0];

    expect(link?.props).toMatchObject({ kind: "text", selectable: true });
    expect(link?.props).not.toHaveProperty("href");
    expect(link?.props.semantics).toBeUndefined();
  });

  it("keeps source-key identity stable across equivalent resize renders", () => {
    const spans = [
      { text: "one", sourceRange: { start: 0, end: 3 } },
      { text: " two", sourceRange: { start: 3, end: 7 } },
    ] as const;
    const narrow = RichText({ spans, style: { layout: { width: { kind: "cells", value: 4 } } } });
    const wide = RichText({ spans, style: { layout: { width: { kind: "cells", value: 40 } } } });

    expect(narrow.children.map((child) => child.key)).toEqual(
      wide.children.map((child) => child.key),
    );
    expect(narrow.children.map((child) => child.props.sourceStart)).toEqual([0, 3]);
    expect(wide.children.map((child) => child.props.sourceEnd)).toEqual([3, 7]);
  });
});

/** Each wrapped row's visible text. */
function rows(text: string, width: number): string[] {
  return wrapRichTextModel(createRichTextModel([{ text }]), width).map((row) =>
    row.spans.map((span) => span.text).join(""),
  );
}

describe("RichText wrapping", () => {
  it("breaks after whitespace so words stay whole", () => {
    expect(rows("Allows: read allowed/notes.txt", 14)).toEqual([
      "Allows: read ",
      "allowed/notes.",
      "txt",
    ]);
    expect(rows("hello world foo", 8)).toEqual(["hello ", "world ", "foo"]);
  });

  it("splits only a word longer than a row, and keeps every character", () => {
    expect(rows("go abcdefghij", 4)).toEqual(["go ", "abcd", "efgh", "ij"]);
    expect(rows("a  b", 1).join("")).toBe("a  b");
  });

  it("carries a word across styled runs without losing their boundaries", () => {
    const wrapped = wrapRichTextModel(
      createRichTextModel([{ text: "see " }, { text: "docs", emphasis: ["bold"] }]),
      5,
    );
    expect(wrapped.map((row) => row.spans.map((span) => span.text))).toEqual([["see "], ["docs"]]);
  });
});
