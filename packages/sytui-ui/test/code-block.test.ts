import { captureFrameText } from "@sytui/testing";
import { renderNative, textOf, type NativeRendered } from "./helpers.ts";
import { type UIElement } from "@sytui/jsx";
import { describe, expect, it } from "vitest";

import {
  CODE_TRUNCATION_MARKER,
  CodeBlock,
  MAX_CODE_BLOCK_SOURCE_LENGTH,
  MAX_CODE_BLOCK_TOKENS,
  MAX_CODE_BLOCK_LINES,
  MAX_CODE_TOKEN_LENGTH,
  type CodeHighlighter,
} from "../src/code-block.ts";

const VIEWPORTS = [20, 40, 80, 120] as const;

function invalidHighlighter(
  tokens: readonly { readonly kind: "plain"; readonly text: string }[],
): CodeHighlighter {
  return () => tokens;
}

function hasBoundedText(element: UIElement): boolean {
  const text = element.props.text;
  return typeof text === "string" && text.length <= MAX_CODE_TOKEN_LENGTH;
}

function renderAt(element: UIElement, columns: number): NativeRendered {
  const result = renderNative(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: { columns, rows: 8 },
  });
  return result.value;
}

function expectBoundedPlacement(
  placement: NativeRendered["result"]["layout"]["placements"][number],
  columns: number,
): void {
  const clipped = placement.clippedRect;
  if (clipped === null) return;
  expect(clipped.x).toBeGreaterThanOrEqual(0);
  expect(clipped.x + clipped.width).toBeLessThanOrEqual(columns);
  expect(clipped.y).toBeGreaterThanOrEqual(0);
  expect(clipped.y + clipped.height).toBeLessThanOrEqual(8);
}

const overflowHighlighter: CodeHighlighter = (line) =>
  Array.from({ length: MAX_CODE_BLOCK_TOKENS + 1 }, () => ({
    kind: "plain" as const,
    text: line,
  }));
const echoHighlighter: CodeHighlighter = (line) => [{ kind: "plain", text: line }];
const oversizedHighlighter: CodeHighlighter = () => [
  { kind: "plain", text: "x".repeat(MAX_CODE_BLOCK_SOURCE_LENGTH * 2) },
];
const budgetReceiptHighlighter: CodeHighlighter = () => {
  const error = new Error("highlighter token budget exhausted");
  Object.defineProperty(error, "code", { value: "sytui-code-highlighter-limit" });
  throw error;
};

describe("SyTUI CodeBlock surface", () => {
  it("uses bounded built-in lexical tokens without ANSI interpretation", () => {
    const surface = CodeBlock({
      language: "ts",
      code: "const answer = 42; // ready\nconst emoji = '👩‍💻';\n\u001b[31mnot-red",
    });

    expect(textOf(surface)).toContain("const answer = 42; // ready");
    expect(textOf(surface)).toContain(" [31mnot-red");
    expect(surface.props.semantics).toMatchObject({
      role: "region",
      name: "ts code",
      description: "ts",
    });
    const firstLine = surface.children[0];
    expect(firstLine?.children.some((child) => child.props.className === "fg-accent bold")).toBe(
      true,
    );
    expect(firstLine?.children.some((child) => child.props.selectable === true)).toBe(true);
    expect(
      surface.children[1]?.children.some((child) => child.props.className === "fg-success"),
    ).toBe(true);
  });

  it("admits a line provider with exact coverage and bounded context", () => {
    const calls: Array<{
      readonly line: string;
      readonly lineIndex: number;
      readonly language?: string;
    }> = [];
    const highlighter: CodeHighlighter = (line, context) => {
      calls.push({ line, lineIndex: context.lineIndex, language: context.language });
      return [
        { kind: "keyword", text: line.slice(0, 3) },
        { kind: "plain", text: line.slice(3) },
      ];
    };
    const surface = CodeBlock({ code: "let value", language: "ts", highlighter });

    expect(calls).toEqual([{ line: "let value", lineIndex: 0, language: "ts" }]);
    expect(textOf(surface)).toContain("let value");
    expect(surface.children[0]?.children[0]?.props.className).toBe("fg-accent bold");
    expect(surface.children[0]?.props.style).toMatchObject({ layout: { direction: "row" } });
    expect(captureFrameText(renderAt(surface, 20).cellFrame)).toContain("let value");
  });

  it("rejects providers that emit multiline, partial, or unbounded tokens", () => {
    expect(() =>
      CodeBlock({
        code: "abc",
        highlighter: invalidHighlighter([{ kind: "plain", text: "ab" }]),
      }),
    ).toThrow(/cover each source line exactly once/u);
    expect(() =>
      CodeBlock({
        code: "abc",
        highlighter: invalidHighlighter([{ kind: "plain", text: "a\nbc" }]),
      }),
    ).toThrow(/ANSI escapes or line breaks/u);
  });

  it("rejects oversized provider output before retaining text outside the source", () => {
    expect(() => CodeBlock({ code: "x", highlighter: oversizedHighlighter })).toThrow(
      /outside the source line/u,
    );
  });

  it("keeps source rows, syntax children, and accessibility frames bounded at 20 columns", () => {
    const source = Array.from(
      { length: MAX_CODE_BLOCK_LINES + 4 },
      (_, index) => `const row${String(index)} = 1;`,
    ).join("\n");
    for (const columns of VIEWPORTS) {
      const surface = CodeBlock({ code: source, maxLines: 6 });
      const rendered = renderAt(surface, columns);
      expect(rendered.cellFrame).toMatchObject({ columns, rows: 8 });
      expect(rendered.cellFrame.cells).toHaveLength(columns * 8);
      expect(textOf(surface)).toContain(CODE_TRUNCATION_MARKER);
      expect(rendered.result.layout.placements.length).toBeGreaterThan(0);
      for (const placement of rendered.result.layout.placements) {
        expectBoundedPlacement(placement, columns);
      }
    }
  });

  it("does not split newline-heavy input before the row budget", () => {
    const surface = CodeBlock({
      code: "\n".repeat(MAX_CODE_BLOCK_LINES + 8),
      maxLines: 4,
    });

    expect(surface.children).toHaveLength(4);
    expect(textOf(surface)).toContain(CODE_TRUNCATION_MARKER);
  });

  it("truncates built-in highlighting on aggregate token budget", () => {
    const source = Array.from(
      { length: MAX_CODE_BLOCK_LINES },
      (_, index) => `const value${String(index)} = 1;`,
    ).join("\n");
    expect(source.length).toBeLessThanOrEqual(MAX_CODE_BLOCK_SOURCE_LENGTH);
    const surface = CodeBlock({
      code: source,
      maxLines: MAX_CODE_BLOCK_LINES,
    });

    expect(surface.children.length).toBeLessThan(MAX_CODE_BLOCK_LINES + 1);
    expect(textOf(surface)).toContain(CODE_TRUNCATION_MARKER);
    expect(surface.props.semantics).toMatchObject({ role: "region" });
  });

  it("truncates instead of throwing when a provider exhausts its token budget", () => {
    const source = "const value = 1";
    const surface = CodeBlock({ code: source, highlighter: overflowHighlighter });

    expect(textOf(surface)).toContain(CODE_TRUNCATION_MARKER);
    expect(textOf(surface)).toContain(source);
  });

  it("keeps an over-budget fallback split into bounded plain tokens", () => {
    const source = "x".repeat(MAX_CODE_TOKEN_LENGTH * 2 + 1);
    const surface = CodeBlock({
      code: source,
      highlighter: overflowHighlighter,
    });
    const line = surface.children[0];

    expect(line?.children.length).toBeGreaterThan(1);
    expect(line?.children.every(hasBoundedText)).toBe(true);
    expect(textOf(surface)).toContain(source);
    expect(textOf(surface)).toContain(CODE_TRUNCATION_MARKER);
  });

  it("keeps a pathological grapheme fallback fail-soft", () => {
    const source = `a${"\u0301".repeat(MAX_CODE_TOKEN_LENGTH * 2)}`;
    expect(() => CodeBlock({ code: source })).not.toThrow();

    const surface = CodeBlock({ code: source });
    expect(textOf(surface)).toContain(CODE_TRUNCATION_MARKER);
    expect(surface.children[0]?.children.every(hasBoundedText)).toBe(true);
  });

  it("recognizes a provider's bounded-budget receipt without leaking an error", () => {
    expect(() =>
      CodeBlock({ code: "const value = 1", highlighter: budgetReceiptHighlighter }),
    ).not.toThrow();
    expect(
      textOf(CodeBlock({ code: "const value = 1", highlighter: budgetReceiptHighlighter })),
    ).toContain(CODE_TRUNCATION_MARKER);
  });

  it("splits oversized provider tokens without splitting source text", () => {
    const code = "x".repeat(MAX_CODE_TOKEN_LENGTH + 1);
    const surface = CodeBlock({ code, highlighter: echoHighlighter });

    expect(textOf(surface)).toContain(code);
    expect(surface.children[0]?.children.length).toBeGreaterThan(1);
    expect(textOf(surface)).not.toContain(CODE_TRUNCATION_MARKER);
  });

  it("keeps a long default-lexer token bounded instead of throwing", () => {
    const code = `const ${"x".repeat(MAX_CODE_TOKEN_LENGTH + 1)}`;
    const surface = CodeBlock({ code });

    expect(textOf(surface)).toContain(code);
    expect(textOf(surface)).not.toContain(CODE_TRUNCATION_MARKER);
  });

  it("can preserve the no-colour text path", () => {
    const surface = CodeBlock({ code: "const value = 1", noColor: true });
    expect(surface.children[0]?.children.length).toBeGreaterThan(0);
    expect(
      surface.children[0]?.children.every((child) => child.props.className === undefined),
    ).toBe(true);
  });

  it("keeps selectable source separate from line-number chrome and exposes copy/focus actions", () => {
    const surface = CodeBlock({
      code: "const value = 1;\nreturn value;",
      columns: 32,
      lineNumberStart: 7,
      noColor: true,
      selectable: false,
      showLineNumbers: true,
    });
    const bindings = surface.props.bindings;

    expect(bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ commandId: "code-block.focus" }),
        expect.objectContaining({ commandId: "code-block.copy" }),
      ]),
    );
    expect(textOf(surface)).toContain("7 const value = 1;");
    expect(textOf(surface)).toContain("8 return value;");
    expect(surface.children[0]?.children[0]?.props.selectable).toBe(false);
    expect(surface.children[0]?.children[1]?.props.selectable).toBe(false);
  });

  it("wraps at the live width without splitting graphemes and scrolls otherwise", () => {
    const wrapped = CodeBlock({ code: "ab😀cd", columns: 4, wrap: true });
    const scrolled = CodeBlock({ code: "ab😀cd", columns: 4 });
    const tiny = CodeBlock({ code: "x", columns: 1, showLineNumbers: true });

    expect(wrapped.props.style).toMatchObject({ layout: { overflowX: "clip" } });
    expect(wrapped.children.length).toBeGreaterThan(1);
    expect(textOf(wrapped)).toBe("ab😀cd");
    expect(scrolled.props.style).toMatchObject({ layout: { overflowX: "scroll" } });
    expect(scrolled.props.offsetColumn).toBe(0);
    expect(textOf(tiny)).toBe("x");
  });

  it("keeps line identities stable and resolves omitted widths through resize", () => {
    const first = CodeBlock({ code: "one\ntwo", columns: 40 });
    const second = CodeBlock({ code: "one\ntwo", columns: 40 });
    const responsive = CodeBlock({ code: "one", wrap: true });

    expect(first.children.map((child) => child.key)).toEqual(
      second.children.map((child) => child.key),
    );
    expect(new Set(first.children.map((child) => child.key)).size).toBe(first.children.length);
    expect(responsive.props.style).toMatchObject({ conditions: ["wide"] });
  });

  it("applies named parts without reintroducing token colour", () => {
    const surface = CodeBlock({
      code: "const value = 1",
      columns: 40,
      noColor: true,
      partStyles: {
        root: { className: "bg-surface" },
        line: { className: "border-border" },
        lineNumber: { className: "fg-warning" },
        token: { className: "underline" },
      },
      showLineNumbers: true,
    });

    expect(surface.props.className).toBe("bg-surface");
    expect(surface.children[0]?.props.className).toBe("border-border");
    expect(surface.children[0]?.children[0]?.props.className).toBe("fg-warning");
    expect(surface.children[0]?.children[1]?.props.className).toBe("underline");
  });
});
