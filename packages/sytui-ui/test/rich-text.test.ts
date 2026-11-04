import { renderNative, textOf } from "./helpers.ts";
import { describe, expect, it } from "vitest";
import { resolveViewportElement, TextWrapUnavailableError } from "@sytui/jsx";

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
import { renderWrappedRichTextBlocks, RichTextBlocks } from "../src/rich-text-blocks.ts";
import { scriptedTextWrap, type ScriptedTextWrap } from "./fixtures/scripted-text-wrap.ts";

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

const VIEWPORT = { columns: 40, rows: 8 } as const;

function wrappedRows(
  runs: readonly RichTextRun[],
  columns: number,
  textWrap: ScriptedTextWrap,
): UIElement {
  const surface = RichTextBlocks({ columns, blocks: [{ kind: "paragraph", runs }] });
  return resolveViewportElement(surface, { viewport: VIEWPORT, textWrap });
}

function paragraphRows(surface: UIElement): readonly UIElement[] {
  const paragraph = surface.children[0];
  if (paragraph === undefined) throw new Error("missing paragraph");
  return paragraph.children;
}

describe("RichTextBlocks wrapping through the host provider", () => {
  it("projects provider rows back onto styled runs without losing their boundaries", () => {
    const textWrap = scriptedTextWrap(() => ["see ", "docs"]);
    const rows = paragraphRows(
      wrappedRows([{ text: "see " }, { text: "docs", kind: "code" }], 5, textWrap),
    );

    expect(rows.map(textOf)).toEqual(["see ", "docs"]);
    expect(rows[1]?.children[0]?.props).toMatchObject({
      kind: "code",
      sourceStart: 4,
      sourceEnd: 8,
    });
    expect(textWrap.calls).toEqual([{ kind: "window", columns: 5, firstRow: 0, rowLimit: 1024 }]);
  });

  it("splits one run across rows with contiguous source ranges and copy text", () => {
    const textWrap = scriptedTextWrap();
    const rows = paragraphRows(wrappedRows([{ text: "abcdefgh" }], 3, textWrap));

    expect(rows.map(textOf)).toEqual(["abc", "def", "gh"]);
    expect(
      rows.map((row) => [row.children[0]?.props.sourceStart, row.children[0]?.props.sourceEnd]),
    ).toEqual([
      [0, 3],
      [3, 6],
      [6, 8],
    ]);
    expect(rows.map((row) => row.children[0]?.props.copyText)).toEqual(["abc", "def", "gh"]);
  });

  it("asks the provider for the window only and fills the rest with spacers", () => {
    const textWrap = scriptedTextWrap();
    const text = "x".repeat(300);
    const windowed = renderWrappedRichTextBlocks(
      { columns: 3, blocks: [{ kind: "paragraph", text }] },
      { textWrap, rowWindow: { start: 40, end: 44 } },
    );
    const paragraph = windowed.children[0];

    expect(textWrap.calls).toEqual([{ kind: "window", columns: 3, firstRow: 40, rowLimit: 4 }]);
    // 100 physical rows: a 40-row spacer, the 4 requested rows, a 56-row spacer.
    expect(paragraph?.children).toHaveLength(6);
    expect(paragraph?.children[0]?.props.style).toMatchObject({
      layout: { height: { value: 40 } },
    });
    expect(paragraph?.children.slice(1, 5).map(textOf)).toEqual(["xxx", "xxx", "xxx", "xxx"]);
    expect(paragraph?.children[5]?.props.style).toMatchObject({
      layout: { height: { value: 56 } },
    });
  });

  it("fails closed when the host supplied no wrap provider", () => {
    const surface = RichTextBlocks({
      columns: 10,
      blocks: [{ kind: "paragraph", text: "hello world" }],
    });
    expect(() => resolveViewportElement(surface, { viewport: VIEWPORT })).toThrow(
      TextWrapUnavailableError,
    );
  });

  it("needs no provider when wrapping is off", () => {
    const surface = RichTextBlocks({
      columns: 4,
      wrap: false,
      blocks: [{ kind: "paragraph", text: "hello world" }],
    });
    expect(textOf(resolveViewportElement(surface, { viewport: VIEWPORT }))).toBe("hello world");
  });
});
