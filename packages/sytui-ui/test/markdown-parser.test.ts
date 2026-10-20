import { renderNative } from "./helpers.ts";
import { describe, expect, it } from "vitest";

import { type UIElement, type UIPropValue } from "@sytui/jsx";
import { Markdown } from "../src/markdown.ts";
import { parseInline } from "../src/markdown-inline.ts";
import { parseMarkdown } from "../src/markdown-parser.ts";
import {
  MAX_MARKDOWN_INLINE_NODES,
  MAX_MARKDOWN_SOURCE_LENGTH,
  MarkdownController,
} from "../src/markdown-stream.ts";

function renderAt(element: UIElement, columns: number) {
  const rendered = renderNative(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: { columns, rows: 24 },
  });
  return rendered.value;
}

function roles(element: UIElement): string[] {
  const semantics = element.props.semantics;
  const role = isRecord(semantics) ? semantics.role : undefined;
  return [
    ...(typeof role === "string" ? [role] : []),
    ...element.children.flatMap((child) => roles(child)),
  ];
}

function isRecord(value: UIPropValue | undefined): value is Readonly<Record<string, UIPropValue>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

describe("bounded Markdown parser and projector", () => {
  it("exposes the caller empty label in the root semantic and keeps explicit values", () => {
    const empty = Markdown({ emptyLabel: "waiting for data" });
    expect(empty.props).toMatchObject({
      semantics: { role: "document", value: "waiting for data" },
    });
    expect(empty.children[0]?.props).toMatchObject({ text: "waiting for data" });
    expect(
      Markdown({
        emptyLabel: "waiting for data",
        semantics: { role: "document", value: "custom status" },
      }).props,
    ).toMatchObject({ semantics: { value: "custom status" } });

    const rendered = renderAt(empty, 20);
    expect(rendered.result.frame.spans.length).toBeGreaterThan(0);
    expect(rendered.result.frame.spans.every((span) => span.text.length <= 20)).toBe(true);
  });

  it("projects headings, lists, quotes, tables, thematic breaks, and inline code", () => {
    const parsed = parseMarkdown(
      "# Summary\n\n- one\n- two\n\n> quoted **text**\n\n| Name | Value |\n| :--- | ---: |\n| alpha | `1` |\n\n---\n\ninline ~~old~~ and [docs](https://example.test/docs)",
    );

    expect(parsed.blocks.map((block) => block.kind)).toEqual([
      "heading",
      "list",
      "quote",
      "table",
      "thematic",
      "paragraph",
    ]);
    const table = parsed.blocks.find((block) => block.kind === "table");
    expect(table).toMatchObject({
      columns: ["Name", "Value"],
      rows: [{ cells: ["alpha", "`1`"] }],
    });

    const surface = Markdown({ source: parsed.blocks.map((block) => block.kind).join("\n") });
    expect(surface.props.semantics).toMatchObject({ role: "document", name: "markdown" });
  });

  it("maps inline Markdown onto selectable RichText spans", () => {
    const surface = Markdown({ source: "A **bold** [docs](https://example.test/docs)" });
    const paragraph = surface.children[0];
    const link = paragraph?.children.find((child) => child.props.kind === "link");

    expect(paragraph?.props.semantics).toMatchObject({ role: "document" });
    expect(paragraph?.children.map((child) => child.props.text)).toEqual([
      "A ",
      "bold",
      " ",
      "docs",
    ]);
    expect(paragraph?.children[1]?.props).toMatchObject({
      kind: "emphasis",
      selectable: true,
    });
    expect(link?.props).toMatchObject({
      kind: "link",
      href: "https://example.test/docs",
      selectable: true,
      bindings: [{ commandId: "markdown.open-link" }],
    });
  });

  it("renders table and list accessibility roles at narrow widths", () => {
    const surface = Markdown({
      source:
        "- first item with a long label\n- second item\n\n| Name | State |\n| --- | --- |\n| alpha | ready |\n| beta | waiting |",
    });
    const rendered = renderAt(surface, 20);

    expect(roles(surface)).toEqual(
      expect.arrayContaining(["list", "listitem", "grid", "row", "cell"]),
    );
    expect(rendered.scene.nodes.some((node) => node.semantics?.role === "grid")).toBe(true);
    expect(rendered.result.frame.spans.length).toBeGreaterThan(0);
    expect(rendered.result.frame.spans.every((span) => span.text.length <= 20)).toBe(true);
  });

  it("uses the same wrapped parser for append-only controller snapshots", () => {
    const controller = new MarkdownController();
    controller.append("- [x] shipped\n\n| key | value |\n| --- | --- |\n| a | b |\n");

    expect(controller.snapshot.blocks.map((block) => block.kind)).toEqual(["list", "table"]);
    expect(controller.snapshot.blocks[0]).toMatchObject({
      kind: "list",
      items: [{ source: "shipped", checked: true }],
    });
  });

  it("keeps hostile links inert and preserves bounded terminal-safe rendering", () => {
    const source =
      "[script](javascript:alert(1)) ![image](https://example.test/a) " +
      "[good](https://example.test/docs)\u001b[31m";
    const surface = Markdown({ source });
    const linkRoles = roles(surface).filter((role) => role === "link");
    expect(linkRoles).toHaveLength(1);

    const rendered = renderAt(surface, 20);
    expect(rendered.result.frame.spans.map((span) => span.text).join("")).not.toContain(
      "\u001b[31m",
    );
    expect(rendered.scene.nodes.filter((node) => node.semantics?.role === "link")).toHaveLength(1);
  });

  it("does not allocate beyond the parser block and inline bounds for fuzz-like input", () => {
    const hostile = `${"| x | y |\n| --- | --- |\n".repeat(10_000)}${"[`".repeat(10_000)}`;
    const parsed = parseMarkdown(hostile);

    expect(parsed.blocks.length).toBeLessThanOrEqual(4_096);
    expect(parsed.truncated).toBe(true);
    expect(() => renderAt(Markdown({ source: hostile }), 20)).not.toThrow();
  });

  it("indexes a maximum-size hostile link corpus with linear work", () => {
    const label = "[".repeat(Math.floor(MAX_MARKDOWN_SOURCE_LENGTH / 2));
    const delimiter = "](https://example.test/";
    const source = `${label}${delimiter}${"(".repeat(
      MAX_MARKDOWN_SOURCE_LENGTH - label.length - delimiter.length,
    )}`;
    const metrics = { scanWork: 0 };

    expect(source).toHaveLength(MAX_MARKDOWN_SOURCE_LENGTH);
    expect(parseInline(source, metrics)).toEqual([{ kind: "text", text: source }]);
    expect(metrics.scanWork).toBeLessThanOrEqual(source.length * 4);
  });

  it("keeps malformed and unsupported links as literal readable text", () => {
    const source =
      "[**unsafe**](javascript:alert(1)) ![**image**](https://example.test/image) " +
      "[unclosed](https://example.test/docs";

    expect(parseInline(source)).toEqual([{ kind: "text", text: source }]);
  });

  it("bounds link candidates and keeps the unindexed remainder literal", () => {
    const source = Array.from(
      { length: 300 },
      (_, index) => "[x" + String(index) + "](https://example.test/" + String(index) + ")",
    ).join("");
    const metrics = { scanWork: 0 };
    const tokens = parseInline(source, metrics);

    expect(tokens.filter((token) => token.kind === "link")).toHaveLength(MAX_MARKDOWN_INLINE_NODES);
    expect(tokens.at(-1)?.kind).toBe("text");
    expect(tokens.at(-1)?.text).toContain("[x256]");
    expect(metrics.scanWork).toBeGreaterThanOrEqual(source.length * 2);
  });
});
