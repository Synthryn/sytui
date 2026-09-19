import { describe, expect, it } from "vitest";

import { type UIElement } from "@sytui/jsx";
import { renderNative } from "./helpers.ts";
import { Markdown, renderMarkdownRowWindow } from "../src/markdown.ts";

function descendants(element: UIElement): UIElement[] {
  return [element, ...element.children.flatMap(descendants)];
}

function textOf(element: UIElement): string {
  const text = typeof element.props.text === "string" ? element.props.text : "";
  return text + element.children.map(textOf).join("");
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
    const window = renderMarkdownRowWindow(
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
