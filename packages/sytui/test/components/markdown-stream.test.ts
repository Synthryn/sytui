import { describe, expect, it } from "vitest";
import { loadNativeMarkup } from "../../src/host/index.ts";
import { MarkdownStream } from "../../src/components/markdown/index.ts";
import type { MarkupProvider } from "../../src/jsx/index.ts";

const real = (() => {
  const provider = loadNativeMarkup();
  if (provider === undefined) throw new Error("the native artifact has no markup provider");
  return provider;
})();

function counting(): { provider: MarkupProvider; parsed: number[] } {
  const parsed: number[] = [];
  const provider: MarkupProvider = {
    parseMarkdown: (source) => {
      parsed.push(source.length);
      return real.parseMarkdown(source);
    },
    highlight: (request) => real.highlight(request),
    diff: (oldText, newText) => real.diff(oldText, newText),
  };
  return { provider, parsed };
}

const paragraph = (index: number): string =>
  `Paragraph ${String(index)} with **bold** and \`code\`.`;

/** Nodes as JSON without their source offsets, which differ between a stream and one parse. */
function strip(nodes: readonly unknown[]): string {
  return JSON.stringify(nodes, withoutOffsets);
}

function withoutOffsets(key: string, value: unknown): unknown {
  return key === "start" || key === "end" ? undefined : value;
}

describe("MarkdownStream", () => {
  it("keeps every closed block when the open one turns into a link definition", () => {
    const stream = new MarkdownStream(real);
    let source = "A\n\nB\n\nC\n\n[d]:";
    stream.update(source, true);
    for (const tail of [" https://x", "\n\nSee"]) {
      source += tail;
      expect(strip(stream.update(source, true).blocks)).toBe(strip(real.parseMarkdown(source)));
    }
  });

  it("parses only the trailing open block when text is appended", () => {
    const { provider, parsed } = counting();
    const stream = new MarkdownStream(provider);
    let source = "";
    for (let index = 0; index < 40; index += 1) {
      source += `${paragraph(index)}\n\n`;
      stream.update(source, true);
    }
    source += "tail";
    parsed.length = 0;
    stream.update(source, true);
    // 40 paragraphs are closed behind the one the new text opened.
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toBeLessThan(paragraph(0).length + "tail".length + 4);
    expect(source.length).toBeGreaterThan(40 * paragraph(0).length);
  });

  it("keeps the node objects of closed blocks between updates", () => {
    const stream = new MarkdownStream(real);
    const first = stream.update("one\n\ntwo\n\nthree", true);
    const second = stream.update("one\n\ntwo\n\nthree and more\n\nfour", true);
    expect(second.blocks).toHaveLength(4);
    expect(second.blocks[0]).toBe(first.blocks[0]);
    expect(second.blocks[1]).toBe(first.blocks[1]);
    expect(second.blocks[2]).not.toBe(first.blocks[2]);
    expect(second.closed).toBe(3);
  });

  it("parses a growing fence, list and table as one open block until a later block closes it", () => {
    const stream = new MarkdownStream(real);
    const kinds = (source: string) => stream.update(source, true).blocks.map((block) => block.kind);
    expect(kinds("text\n\n```ts\nconst a")).toEqual(["paragraph", "codeBlock"]);
    expect(kinds("text\n\n```ts\nconst a = 1;\nconst b")).toEqual(["paragraph", "codeBlock"]);
    expect(kinds("text\n\n```ts\nconst a = 1;\n```\n\nafter")).toEqual([
      "paragraph",
      "codeBlock",
      "paragraph",
    ]);
    expect(kinds("- a\n- b\n- c")).toEqual(["list"]);
    expect(kinds("- a\n- b\n- c\n- d\n\nafter")).toEqual(["list", "paragraph"]);
  });

  it("matches a full parse after every step of a chunked stream", () => {
    const source = [
      "# Title",
      "",
      "Intro with a [link](https://x.y) and `code`.",
      "",
      "- one",
      "- two",
      "  - nested",
      "",
      "```rs",
      "fn main() {}",
      "```",
      "",
      "| a | b |",
      "|---|---|",
      "| 1 | 2 |",
      "",
      "> quote",
      "",
      "end",
    ].join("\n");
    const stream = new MarkdownStream(real);
    for (let end = 1; end <= source.length; end += 7) {
      const streamed = stream.update(source.slice(0, end), true).blocks;
      expect(strip(streamed), `at ${String(end)}`).toBe(
        strip(real.parseMarkdown(source.slice(0, end))),
      );
    }
    expect(strip(stream.update(source, true).blocks)).toBe(strip(real.parseMarkdown(source)));
  });

  it("parses everything again when the closed text is edited", () => {
    const { provider, parsed } = counting();
    const stream = new MarkdownStream(provider);
    stream.update("alpha\n\nbeta\n\ngamma", true);
    parsed.length = 0;
    const edited = stream.update("ALPHA\n\nbeta\n\ngamma", true);
    expect(parsed).toEqual(["ALPHA\n\nbeta\n\ngamma".length]);
    expect(edited.blocks.map((block) => block.children[0]?.text)).toEqual([
      "ALPHA",
      "beta",
      "gamma",
    ]);
  });

  it("resolves a reference link whose definition arrives last once streaming ends", () => {
    const stream = new MarkdownStream(real);
    stream.update("see [docs][d]\n\nmore text", true);
    const text = "see [docs][d]\n\nmore text\n\n[d]: https://x.y";
    const during = stream.update(text, true).blocks[0]?.children.map((node) => node.kind);
    expect(during).toEqual(["text"]);
    const done = stream.update(text, false).blocks[0]?.children.map((node) => node.kind);
    expect(done).toEqual(["text", "link"]);
  });
});
