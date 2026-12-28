import type { MarkdownNode, MarkupProvider } from "../../jsx/index.ts";

/** The parsed blocks of the latest source; a block that did not change keeps its identity. */
export interface MarkdownBlocks {
  readonly blocks: readonly MarkdownNode[];
  /** How many leading blocks no later text can change. */
  readonly closed: number;
}

/** A line that may define a link inside a list or a quote, where no gap between blocks shows it. */
const NESTED_DEFINITION =
  /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*[ \t>]*\[(?:\\[\s\S]|[^\]\\])+\]:/mu;

/** A footnote's definition turns earlier text into its reference. */
const FOOTNOTE_DEFINITION = /^[ \t>]*\[\^[^\]\s]+\]:/mu;

/**
 * Parses a growing Markdown source without parsing it all again. The result always equals a parse
 * of the whole source.
 *
 * The last block is open. The one before it is open too while the last block's first line is
 * incomplete and could still join it: `2` after a list is a paragraph and `2.` is its next item,
 * `|` after a table is a paragraph and `| a` is its next row, `#` ends a paragraph and `#1`
 * belongs to it. A table's second line decides too: a paragraph's last line is its header only
 * above a delimiter row. Past a blank line only a list can be joined.
 *
 * A link definition can change any block, so a source that holds one is parsed whole each time.
 */
export class MarkdownStream {
  readonly #markup: MarkupProvider;
  #source = "";
  #streaming = false;
  #blocks: readonly MarkdownNode[] = [];
  #closed = 0;
  /** UTF-16 offset of the line where the first open block starts. */
  #openStart = 0;
  #defines = false;

  constructor(markup: MarkupProvider) {
    this.#markup = markup;
  }

  update(source: string, streaming: boolean): MarkdownBlocks {
    if (source === this.#source && streaming === this.#streaming) return this.#result();
    const grown =
      streaming &&
      !this.#defines &&
      this.#openStart > 0 &&
      // `===` on slices compares in bulk; `startsWith` goes character by character.
      source.slice(0, this.#openStart) === this.#source.slice(0, this.#openStart);
    let from = grown ? this.#openStart : 0;
    let parsed = this.#parse(source, from);
    this.#defines = defines(source, from, parsed);
    if (from > 0 && this.#defines) {
      from = 0;
      parsed = this.#parse(source, 0);
    }
    const kept = from > 0 ? this.#closed : 0;
    const open = parsed.map((node, index) => reuse(this.#blocks[kept + index], node));
    // A result is a snapshot: a later update never changes the list a caller holds.
    this.#blocks = kept > 0 ? this.#blocks.slice(0, kept).concat(open) : open;
    this.#close(source);
    this.#source = source;
    this.#streaming = streaming;
    return this.#result();
  }

  #parse(source: string, from: number): readonly MarkdownNode[] {
    if (from === 0) return this.#markup.parseMarkdown(source);
    return this.#markup
      .parseMarkdown(source.slice(from))
      .map((node) => ({ ...node, start: node.start + from, end: node.end + from }));
  }

  /** Finds the first block later text can still change. */
  #close(source: string): void {
    const blocks = this.#blocks;
    let open = Math.max(0, blocks.length - 1);
    const last = blocks[open];
    const before = blocks[open - 1];
    if (last !== undefined && before !== undefined && !begun(source, last)) {
      const gap = source.slice(before.end - 1, last.start);
      if (before.kind === "list" || !/\n[ \t\r]*\n/u.test(gap)) open -= 1;
    }
    const first = blocks[open];
    this.#closed = open;
    this.#openStart = first === undefined ? 0 : lineStart(source, first.start);
  }

  #result(): MarkdownBlocks {
    return { blocks: this.#blocks, closed: this.#closed };
  }
}

/** Whether the lines that make `block` a block of its own are complete: a table needs two. */
function begun(source: string, block: MarkdownNode): boolean {
  const first = source.indexOf("\n", block.start);
  return first !== -1 && (block.kind !== "table" || source.includes("\n", first + 1));
}

/** A lone carriage return ends a line too, as the parser reads it. */
function lineStart(source: string, offset: number): number {
  let at = offset;
  while (at > 0 && source[at - 1] !== "\n" && source[at - 1] !== "\r") at -= 1;
  return at;
}

/** Whether the text from `from` holds a link definition: text no block covers, or one in a container. */
function defines(source: string, from: number, blocks: readonly MarkdownNode[]): boolean {
  if (FOOTNOTE_DEFINITION.test(source.slice(from))) return true;
  let cursor = from;
  for (const { kind, start, end } of blocks) {
    if (/\S/u.test(source.slice(cursor, start))) return true;
    if (
      (kind === "list" || kind === "blockQuote") &&
      NESTED_DEFINITION.test(source.slice(start, end))
    )
      return true;
    cursor = end;
  }
  return /\S/u.test(source.slice(cursor));
}

/** `next`, with every part equal to the same part of `previous` replaced by the previous object. */
function reuse(previous: MarkdownNode | undefined, next: MarkdownNode): MarkdownNode {
  if (previous === undefined || previous.kind !== next.kind) return next;
  let same = previous.children.length === next.children.length;
  let shared = false;
  const children = next.children.map((child, index) => {
    const kept = reuse(previous.children[index], child);
    if (kept === previous.children[index]) shared = true;
    else same = false;
    return kept;
  });
  if (
    same &&
    previous.text === next.text &&
    previous.info === next.info &&
    previous.level === next.level &&
    previous.flag === next.flag &&
    previous.start === next.start &&
    previous.end === next.end
  )
    return previous;
  return shared ? { ...next, children } : next;
}
