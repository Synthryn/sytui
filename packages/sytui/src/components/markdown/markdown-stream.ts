import type { MarkdownNode, MarkupProvider } from "../../jsx/index.ts";
import { Footnotes, noteKey } from "./footnotes.ts";

/** The parsed blocks of the latest source; a block that did not change keeps its identity. */
export interface MarkdownBlocks {
  readonly blocks: readonly MarkdownNode[];
  /** How many leading blocks no later text can change. */
  readonly closed: number;
}

/** A line that may define a link inside a list or a quote, where no gap between blocks shows it. */
const NESTED_DEFINITION =
  /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*[ \t>]*\[(?:\\[\s\S]|[^\]\\])+\]:/mu;

/** What a footnote's label may not hold to be defined again in front of a parsed tail. */
const LABEL_SYNTAX = /[[\]\\\r\n]/u;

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
 * A link definition can change any block, so a source that holds one is parsed whole each time. So
 * is one with a footnote inside a list or a quote. Any other footnote only decides which `[^label]`
 * are references: the source is parsed whole when a label is defined, and after that the open text
 * is parsed with the known labels in front of it.
 */
export class MarkdownStream {
  readonly #markup: MarkupProvider;
  #source = "";
  #streaming = false;
  /** In source order, each footnote where it is defined. */
  #blocks: readonly MarkdownNode[] = [];
  readonly #footnotes = new Footnotes();
  #result: MarkdownBlocks = { blocks: [], closed: 0 };
  /** The labels defined in `#blocks`, and a source that defines those of the closed ones. */
  #labels = "";
  #definitions = "";
  #closed = 0;
  /** UTF-16 offset of the line where the first open block starts. */
  #openStart = 0;
  #defines = false;

  constructor(markup: MarkupProvider) {
    this.#markup = markup;
  }

  update(source: string, streaming: boolean): MarkdownBlocks {
    if (source === this.#source && streaming === this.#streaming) return this.#result;
    const grown =
      streaming &&
      !this.#defines &&
      this.#openStart > 0 &&
      // `===` on slices compares in bulk; `startsWith` goes character by character.
      source.slice(0, this.#openStart) === this.#source.slice(0, this.#openStart);
    let from = grown ? this.#openStart : 0;
    let parsed = this.#parse(source, from);
    this.#defines = defines(source, from, parsed);
    const kept = from > 0 ? this.#blocks.slice(0, this.#closed) : [];
    if (from > 0 && (this.#defines || labels(kept.concat(parsed)) !== this.#labels)) {
      from = 0;
      parsed = this.#parse(source, 0);
      this.#defines = defines(source, 0, parsed);
      kept.length = 0;
    }
    const open = parsed.map((node, index) => reuse(this.#blocks[kept.length + index], node));
    // A result is a snapshot: a later update never changes the list a caller holds.
    this.#blocks = kept.concat(open);
    this.#labels = labels(this.#blocks);
    this.#close(source);
    const closed = this.#blocks.slice(0, this.#closed);
    this.#definitions = definitions(closed);
    this.#result = {
      blocks: this.#footnotes.settle(this.#blocks),
      closed: closed.filter(({ kind }) => kind !== "footnote").length,
    };
    this.#source = source;
    this.#streaming = streaming;
    return this.#result;
  }

  #parse(source: string, from: number): readonly MarkdownNode[] {
    if (from === 0) return this.#markup.parseMarkdown(source);
    const front = this.#definitions.length;
    const moved = from - front;
    return this.#markup
      .parseMarkdown(this.#definitions + source.slice(from))
      .filter((node) => node.start >= front)
      .map((node) => ({ ...node, start: node.start + moved, end: node.end + moved }));
  }

  /** Finds the first block later text can still change. */
  #close(source: string): void {
    const blocks = this.#blocks;
    let open = Math.max(0, blocks.length - 1);
    const last = blocks[open];
    const before = blocks[open - 1];
    if (last !== undefined && before !== undefined && !begun(source, last)) {
      const gap = source.slice(before.end - 1, last.start);
      if (before.kind === "list" || before.kind === "footnote" || !/\n[ \t\r]*\n/u.test(gap))
        open -= 1;
    }
    const first = blocks[open];
    this.#closed = open;
    this.#openStart = first === undefined ? 0 : lineStart(source, first.start);
  }
}

/** Whether the lines that make `block` a block of its own are complete: a table needs two. */
function begun(source: string, block: MarkdownNode): boolean {
  const first = source.indexOf("\n", block.start);
  return first !== -1 && (block.kind !== "table" || source.includes("\n", first + 1));
}

/** A lone carriage return ends a line too, as the parser reads it. */
export function lineStart(source: string, offset: number): number {
  let at = offset;
  while (at > 0 && source[at - 1] !== "\n" && source[at - 1] !== "\r") at -= 1;
  return at;
}

/** Whether the text from `from` holds a link definition: text no block covers, or one in a container. */
function defines(source: string, from: number, blocks: readonly MarkdownNode[]): boolean {
  let cursor = from;
  for (const { kind, info, start, end } of blocks) {
    if (/\S/u.test(source.slice(cursor, start))) return true;
    if (kind === "footnote" && LABEL_SYNTAX.test(info)) return true;
    // A footnote's own label is no definition inside it.
    const inside = kind === "footnote" ? source.indexOf("]:", start) + 2 : start;
    if (
      (kind === "list" || kind === "blockQuote" || kind === "footnote") &&
      NESTED_DEFINITION.test(source.slice(inside, end))
    )
      return true;
    cursor = end;
  }
  return /\S/u.test(source.slice(cursor));
}

/** The labels of the footnotes among `blocks`, one a line. */
function labels(blocks: readonly MarkdownNode[]): string {
  const keys = blocks.flatMap(({ kind, info }) => (kind === "footnote" ? [noteKey(info)] : []));
  return [...new Set(keys)].join("\n");
}

/** A source that defines the labels of `closed` and ends in a block no later text can join. */
function definitions(closed: readonly MarkdownNode[]): string {
  const notes = closed.filter(({ kind }) => kind === "footnote");
  return notes.length === 0
    ? ""
    : `${notes.map(({ info }) => `[^${info}]: x\n\n`).join("")}***\n\n`;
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
