import type { MarkdownNode, MarkupProvider } from "../../jsx/index.ts";

/** The parsed blocks of the latest source; closed blocks keep their identity across updates. */
export interface MarkdownBlocks {
  readonly blocks: readonly MarkdownNode[];
  /** How many leading blocks no later text can change. */
  readonly closed: number;
}

/**
 * Parses a growing Markdown source without parsing it all again. Every block but the last is
 * closed: text appended after it cannot change it, so it is parsed once and its node is reused.
 * An update whose source still begins with the closed text parses only from the start of the
 * last block; any other edit parses the whole source.
 *
 * A reference-style link resolves only against definitions in the text parsed together with it,
 * so a definition that arrives after the block using it takes effect on the next full parse,
 * which a source that stopped growing (`streaming` off) gets.
 */
export class MarkdownStream {
  readonly #markup: MarkupProvider;
  #source = "";
  #streaming = false;
  #blocks: readonly MarkdownNode[] = [];
  /** UTF-16 offset in the source where the last block starts, at a line start. */
  #openStart = 0;

  constructor(markup: MarkupProvider) {
    this.#markup = markup;
  }

  update(source: string, streaming: boolean): MarkdownBlocks {
    if (source === this.#source && streaming === this.#streaming) return this.#result();
    const closed = this.#blocks.length === 0 ? 0 : this.#blocks.length - 1;
    const incremental =
      streaming &&
      closed > 0 &&
      this.#openStart <= source.length &&
      source.startsWith(this.#source.slice(0, this.#openStart));
    let from = incremental ? this.#openStart : 0;
    let parsed = this.#markup.parseMarkdown(from === 0 ? source : source.slice(from));
    // Text without a block of its own (a link definition) would leave a closed block as the last.
    if (from > 0 && parsed.length === 0) {
      from = 0;
      parsed = this.#markup.parseMarkdown(source);
    }
    const last = parsed.at(-1);
    // A result is a snapshot: a later update never changes the list a caller holds.
    this.#blocks = from > 0 ? this.#blocks.slice(0, closed).concat(parsed) : parsed.slice();
    this.#openStart = last === undefined ? from : lineStart(source, from + last.start);
    this.#source = source;
    this.#streaming = streaming;
    return this.#result();
  }

  #result(): MarkdownBlocks {
    return { blocks: this.#blocks, closed: Math.max(0, this.#blocks.length - 1) };
  }
}

function lineStart(source: string, offset: number): number {
  return source.lastIndexOf("\n", offset - 1) + 1;
}
