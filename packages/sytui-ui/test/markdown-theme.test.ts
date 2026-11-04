import { describe, expect, it } from "vitest";

import { type UIElement } from "@sytui/jsx";
import { descendants, renderNative, textOf } from "./helpers.ts";
import {
  Markdown,
  renderMarkdownRowWindow,
  type MarkdownRenderedRowWindow,
} from "../src/markdown.ts";
import { nativeTextWrap } from "./native-wrap.ts";

function renderWindow(
  input: Parameters<typeof renderMarkdownRowWindow>[0],
  options: NonNullable<Parameters<typeof renderMarkdownRowWindow>[1]> = {},
): MarkdownRenderedRowWindow {
  return renderMarkdownRowWindow(input, { ...options, textWrap: nativeTextWrap });
}

function renderAt(element: UIElement, columns = 80, rows = 24) {
  return renderNative(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: { columns, rows },
  }).value;
}

const source = [
  "# heading",
  "",
  "**bold** *italic* ~~strike~~ [link](https://example.test/docs) `code`",
  "",
  "- bullet",
  "",
  "> quote",
  "",
  "---",
  "",
  "```ts",
  "const value = 1;",
  "```",
].join("\n");

describe("public Markdown theme slots", () => {
  it("projects every slot onto its distinct native surface", () => {
    const theme = {
      heading: "fg-danger",
      link: "fg-success",
      linkUrl: "fg-warning",
      code: "underline",
      codeBlock: "fg-accent",
      codeBlockBorder: "border-danger",
      quote: "italic",
      quoteBorder: "fg-warning",
      hr: "fg-muted",
      listBullet: "fg-accent",
      bold: "bold",
      italic: "italic",
      underline: "underline",
      strike: "dim",
      codeBlockIndent: "  ",
    };
    const surface = Markdown({ source, theme });
    const classes = descendants(surface)
      .map((element) => element.props.className)
      .filter((className): className is string => typeof className === "string")
      .join(" ");

    for (const slot of [
      "fg-danger",
      "fg-success",
      "fg-warning",
      "underline",
      "fg-accent",
      "border-danger",
      "italic",
      "fg-muted",
      "bold",
      "dim",
    ]) {
      expect(classes).toContain(slot);
    }
    expect(textOf(surface)).toContain(" (https://example.test/docs)");
    expect(textOf(surface)).toContain("  const value = 1;");
    expect(renderAt(surface).result.frame.spans.length).toBeGreaterThan(0);
  });

  it("gives explicit part styles precedence over theme class and style", () => {
    const surface = Markdown({
      source: "**bold**",
      theme: { bold: { className: "theme-bold", style: { paint: { foreground: "danger" } } } },
      partStyles: {
        bold: { className: "part-bold", style: { paint: { foreground: "success" } } },
      },
    });
    const bold = descendants(surface).find((element) => element.props.text === "bold");
    expect(bold?.props.className).toContain("theme-bold");
    expect(bold?.props.className).toContain("part-bold");
    expect(bold?.props.style).toMatchObject({ paint: { foreground: "success" } });

    const linkSurface = Markdown({
      source: "[docs](https://example.test/docs)",
      theme: {
        link: { style: { paint: { foreground: "danger" } } },
        underline: { style: { paint: { foreground: "warning" } } },
      },
      partStyles: {
        link: { className: "fg-success", style: { paint: { foreground: "success" } } },
        underline: { className: "bold", style: { paint: { foreground: "accent" } } },
      },
    });
    const link = descendants(linkSurface).find((element) => element.props.kind === "link");
    expect(link?.props.className).toContain("fg-success");
    expect(link?.props.className).toContain("bold");
    expect(link?.props.style).toMatchObject({ paint: { foreground: "accent" } });
  });

  it("keeps every public Markdown part observable", () => {
    const partStyles = {
      root: { className: "bg-surface" },
      heading: { className: "fg-danger" },
      link: { className: "fg-success" },
      linkUrl: { className: "fg-warning" },
      code: { className: "underline" },
      inlineCode: { className: "bold" },
      codeBlock: { className: "fg-accent" },
      codeBlockBorder: { className: "border-danger" },
      quote: { className: "italic" },
      quoteBorder: { className: "dim" },
      hr: { className: "fg-muted" },
      listBullet: { className: "fg-accent" },
      bold: { className: "bold" },
      italic: { className: "italic" },
      underline: { className: "underline" },
      strike: { className: "dim" },
      strikethrough: { className: "fg-warning" },
      paragraph: { className: "bg-raised" },
      list: { className: "bg-canvas" },
      item: { className: "bg-surface" },
      marker: { className: "fg-text" },
    } as const;
    const classes = descendants(Markdown({ source, partStyles }))
      .map((element) => element.props.className)
      .filter((className): className is string => typeof className === "string")
      .join(" ");

    for (const part of Object.values(partStyles)) {
      expect(classes).toContain(part.className);
    }
  });

  it("keeps highlighting line-scoped and applies indentation after highlighting", () => {
    const calls: string[] = [];
    const highlighter = (line: string) => {
      calls.push(line);
      return [{ kind: "keyword" as const, text: line }];
    };
    const surface = Markdown({
      source: "```ts\nconst value = 1;\n```",
      theme: { codeBlockIndent: "··", highlightCode: highlighter },
    });

    expect(calls).toEqual(["const value = 1;"]);
    expect(textOf(surface)).toContain("··const value = 1;");
    expect(surface.children[0]?.children[0]?.children[1]?.props.className).toContain("fg-accent");
  });

  it("carries theme and indentation through the public row-window element", () => {
    const window = renderWindow(
      { source: "```\nvalue\n```", theme: { codeBlockIndent: "> " } },
      { columns: 20, rows: 2 },
    );
    expect(textOf(window.element)).toContain("> value");
    expect(window.end).toBeGreaterThan(window.start);
    expect(
      renderAt(window.element, window.viewport.columns, window.viewport.rows).result.frame.spans,
    ).not.toHaveLength(0);
  });

  it("rejects callback-shaped theme slots instead of silently ignoring them", () => {
    const invalid = {
      heading: (() => "not a style") as unknown,
    };
    expect(() => {
      Reflect.apply(Markdown, undefined, [{ source: "# heading", theme: invalid }]);
    }).toThrow(/must be a class\/style slot/u);
  });
});
