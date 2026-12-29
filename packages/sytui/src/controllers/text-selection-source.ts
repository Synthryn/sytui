import type { TextSelectionFrame } from "./text-selection-frame.ts";

/** What a native text node was given, and the node whose runs are one line of text, if it is in one. */
interface TextSelectionSource {
  readonly text: string;
  readonly line: string | null;
  /**
   * The leaves of nothing but blanks that follow it in that line, by node id. A line break swallows
   * the blanks it is made at, so a frame can show none of them.
   */
  readonly blanksAfter: () => ReadonlyMap<string, string>;
  /** The `data-selection-box` it is in: a drag within one box copies that box only. */
  readonly box: string | null;
  /** The table cell it is in: cells of one row are copied tab-separated, rows line-separated. */
  readonly cell: string | null;
}

/** Looks a native text node up by its decimal id; `undefined` once it is gone. */
export type TextSelectionSourceLookup = (node: string) => TextSelectionSource | undefined;

type Span = TextSelectionFrame["spans"][number];

interface SourceRange {
  readonly node: string;
  readonly source: TextSelectionSource;
  readonly start: number;
  readonly end: number;
}

/** Reads what a selection copies out of the source: a frame only knows where graphemes were drawn. */
export class SelectionSourceReader {
  readonly #ranges = new Map<Span, SourceRange>();

  /** `spans` are those of the whole frame: a line above the selection can shift the offsets below. */
  constructor(
    spans: readonly Span[],
    isCopied: (row: number) => boolean,
    lookup: TextSelectionSourceLookup,
  ) {
    const nodes = new Map<string, Span[]>();
    for (const span of spans) {
      if (typeof span.sourceNode === "string" && isCopied(span.row)) nodes.set(span.sourceNode, []);
    }
    for (const span of spans) {
      if (typeof span.sourceNode === "string") nodes.get(span.sourceNode)?.push(span);
    }
    for (const [node, drawn] of nodes) {
      const source = lookup(node);
      if (source === undefined) continue;
      for (const span of drawn) {
        const start = offsetOf(span.sourceStart);
        const end = offsetOf(span.sourceEnd);
        // Offsets miss the text that changed since the frame, or was collapsed or transformed.
        if (!isDrawnAs(source.text.slice(start, end), span)) continue;
        this.#ranges.set(span, { node, source, start, end });
      }
    }
  }

  /** Whether the span is a tab, which is drawn as blanks. */
  isTab(span: Span): boolean {
    const range = this.#ranges.get(span);
    return range?.source.text.slice(range.start, range.end) === "\t";
  }

  /** The text between two graphemes, or `undefined` when only the layout can tell. */
  between(left: Span, right: Span): string | undefined {
    const before = this.#ranges.get(left);
    const after = this.#ranges.get(right);
    if (before === undefined || after === undefined) return undefined;
    const { cell } = before.source;
    // Cells on different rows are a line apart, whatever rule or padding is drawn between them.
    if (cell !== null && after.source.cell !== null && cell !== after.source.cell)
      return left.row === right.row ? "\t" : "\n";
    let gap: string;
    if (before.source === after.source) {
      if (after.start < before.end) return undefined;
      gap = before.source.text.slice(before.end, after.start);
    } else {
      if (before.source.line === null || before.source.line !== after.source.line) return undefined;
      gap = before.source.text.slice(before.end);
      for (const [node, blanks] of before.source.blanksAfter()) {
        if (node === after.node) break;
        gap += blanks;
      }
      gap += after.source.text.slice(0, after.start);
    }
    // Only blanks may go missing between two drawn graphemes; anything else is not ours to add.
    return /\S/u.test(gap) ? undefined : gap;
  }
}

function offsetOf(value: unknown): number {
  return typeof value === "number" ? value : Number.NaN;
}

function isDrawnAs(slice: string, span: Span): boolean {
  return slice === span.text || (slice === "\t" && /^ +$/u.test(span.text));
}
