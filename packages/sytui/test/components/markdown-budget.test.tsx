import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { loadNativeMarkup } from "../../src/host/index.ts";
import {
  Markdown,
  MarkdownStream,
  MARKDOWN_CLASSES,
  MARKDOWN_DEFAULTS,
} from "../../src/components/markdown/index.ts";
import { renderBlock } from "../../src/components/markdown/markdown-render.ts";
import type { MarkupProvider } from "../../src/jsx/index.ts";
import { mount, unmountAll } from "./support.ts";

const real = (() => {
  const provider = loadNativeMarkup();
  if (provider === undefined) throw new Error("the native artifact has no markup provider");
  return provider;
})();

/** A mixed answer of at least `lines` lines: headings, paragraphs, lists, fences and tables. */
function answer(lines: number): string {
  const out: string[] = [];
  for (let n = 0; out.length < lines; n += 1) {
    switch (n % 5) {
      case 0:
        out.push(`## Section ${String(n)}`, "");
        break;
      case 1:
        out.push(
          `Paragraph ${String(n)} with **bold**, *em*, \`code\` and a [link](https://example.com/${String(n)}) that goes on.`,
          "",
        );
        break;
      case 2:
        out.push(
          `- item ${String(n)} one`,
          `- item ${String(n)} two with \`code\``,
          `- item ${String(n)} three`,
          "",
        );
        break;
      case 3:
        out.push("```ts", `const value${String(n)}: number = ${String(n)};`, "```", "");
        break;
      default:
        out.push("| a | b |", "|---|---|", `| ${String(n)} | x |`, "");
    }
  }
  return out.join("\n");
}

const percentile = (values: readonly number[], p: number): number =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length * p)] ?? 0;

/** Render the blocks not built yet, the way the component reuses closed blocks. */
function renderNew(
  blocks: readonly Parameters<typeof renderBlock>[0][],
  made: WeakSet<object>,
  options: Parameters<typeof renderBlock>[2],
): void {
  blocks.forEach((block, index) => {
    if (made.has(block)) return;
    made.add(block);
    renderBlock(block, index, options);
  });
}

/** Every fourth append opens a paragraph; the rest extend the last one. */
const chunk = (append: number): string => (append % 4 === 0 ? "\n\nNew paragraph" : " more words");

/** The latest block count reported, or one window's worth before the first report. */
const lastCount = (counts: readonly number[]): number => counts.at(-1) ?? 12;

describe("streaming a 5,000-line answer", () => {
  afterEach(unmountAll);

  it("does constant work per chunk: the text parsed never grows with the answer", () => {
    const parsed: number[] = [];
    const provider: MarkupProvider = {
      parseMarkdown: (source) => {
        parsed.push(source.length);
        return real.parseMarkdown(source);
      },
      highlight: (request) => real.highlight(request),
      diff: (oldText, newText) => real.diff(oldText, newText),
    };
    const doc = answer(5000);
    const stream = new MarkdownStream(provider);
    const options = {
      classes: MARKDOWN_CLASSES,
      markers: MARKDOWN_DEFAULTS.markers,
      imageLabel: MARKDOWN_DEFAULTS.imageLabel,
      alertTitle: MARKDOWN_DEFAULTS.alertTitle,
      codeBlock: {},
    };
    const made = new WeakSet<object>();
    const costs: number[] = [];
    for (let end = 40; end <= doc.length; end += 40) {
      const started = performance.now();
      renderNew(stream.update(doc.slice(0, end), true).blocks, made, options);
      costs.push(performance.now() - started);
    }
    expect(doc.split("\n").length).toBeGreaterThanOrEqual(5000);
    // After the first chunks every parse covers the open block plus one chunk, however long the answer is.
    expect(Math.max(...parsed.slice(5))).toBeLessThan(600);
    // A frame is 16.7 ms; parsing and building elements takes a small part of it at the 95th percentile.
    expect(percentile(costs, 0.95)).toBeLessThan(4);
    expect(Math.max(...costs)).toBeLessThan(50);
  });

  it("keeps a frame constant when only the blocks in view are mounted", async () => {
    const doc = answer(5000);
    const counts: number[] = [];
    const view = (source: string, first: number) =>
      h(Markdown, {
        source,
        streaming: true,
        range: { first, count: 12 },
        onBlockCount: (count: number) => counts.push(count),
      });
    let source = doc;
    const mounted = await mount(view(source, 0), { columns: 100, rows: 40 });
    const frames: number[] = [];
    for (let append = 0; append < 20; append += 1) {
      source += chunk(append);
      const started = performance.now();
      await mounted.rerender(view(source, Math.max(0, lastCount(counts) - 12)));
      frames.push(performance.now() - started);
    }
    expect(counts.at(-1)).toBeGreaterThan(1400);
    // The count arrives after the frame it describes, so one more render brings the new tail into view.
    await mounted.rerender(view(source, lastCount(counts) - 12));
    expect(mounted.frame()).toContain("more words");
    // The whole answer takes ~750 ms a frame when mounted; the window takes a small fraction of that.
    expect(percentile(frames, 0.95)).toBeLessThan(150);
  }, 60_000);
});
