import type { TextSelectionFrame } from "./text-selection-frame.ts";

/** What a native text node was given, and the node whose runs are one line of text, if it is in one. */
export interface TextSelectionSource {
  readonly text: string;
  /** The value of a masked field is drawn as bullets, which are nothing to copy. */
  readonly masked?: boolean;
  readonly line: string | null;
  /** The node whose texts are read one after another: its line, its table row or its block. */
  readonly flow: string;
  /** The texts of that flow by node id, in the order they are read in. */
  readonly texts: () => ReadonlyMap<string, string>;
  /** The `data-selection-box` it is in: a drag within one box copies that box only. */
  readonly box: string | null;
  /** The table cell it is in: cells of one row are copied tab-separated, rows line-separated. */
  readonly cell: string | null;
  /** The elements it is in, from the root down to its own node. */
  readonly path?: () => readonly TextSelectionStep[];
  /**
   * The box that covers this text where the element `node` is drawn over it: the largest one that
   * holds `node` and not this text. `null` when there is none.
   */
  readonly cover?: (node: string) => string | null;
}

/** An element on the way down to a text, and its place among the children of its parent. */
export interface TextSelectionStep {
  readonly node: string;
  readonly index: number;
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
  readonly #texts = new Map<string, ReadonlyMap<string, string>>();
  readonly #masked = new Set<string>();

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
      if (source.masked === true) {
        this.#masked.add(node);
        continue;
      }
      for (const span of drawn) {
        const start = offsetOf(span.sourceStart);
        const end = offsetOf(span.sourceEnd);
        // Offsets miss the text that changed since the frame, or was collapsed or transformed.
        if (!isDrawnAs(source.text.slice(start, end), span)) continue;
        this.#ranges.set(span, { node, source, start, end });
      }
    }
  }

  #textsOf({ flow, texts }: TextSelectionSource): ReadonlyMap<string, string> {
    const known = this.#texts.get(flow) ?? texts();
    this.#texts.set(flow, known);
    return known;
  }

  /**
   * The units of one row, given from left to right, in the order they are read in. Each flow keeps
   * the places its units have in the row: a right-to-left line is drawn in another order than its
   * text, while two columns beside each other stay as they are.
   */
  inReadingOrder<Unit extends { readonly span: Span }>(units: readonly Unit[]): readonly Unit[] {
    const flows = new Map<string, { places: number[]; nodes: Set<string>; units: Unit[] }>();
    for (const [place, unit] of units.entries()) {
      const range = this.#ranges.get(unit.span);
      if (range === undefined) continue;
      let flow = flows.get(range.source.flow);
      if (flow === undefined) {
        flow = { places: [], nodes: new Set(), units: [] };
        flows.set(range.source.flow, flow);
      }
      flow.places.push(place);
      flow.nodes.add(range.node);
      flow.units.push(unit);
    }
    const ordered = [...units];
    for (const { places, nodes, units: members } of flows.values()) {
      const [first] = members;
      const source = first === undefined ? undefined : this.#ranges.get(first.span)?.source;
      if (source === undefined) continue;
      const order = nodes.size < 2 ? [...nodes] : [...this.#textsOf(source).keys()];
      const rank = new Map(order.map((node, index) => [node, index]));
      const at = ({ span }: Unit): readonly [node: number, start: number] => {
        const range = this.#ranges.get(span);
        return [rank.get(range?.node ?? "") ?? 0, range?.start ?? 0];
      };
      const read = members.toSorted((left, right) => {
        const [leftNode, leftStart] = at(left);
        const [rightNode, rightStart] = at(right);
        return leftNode - rightNode || leftStart - rightStart;
      });
      for (const [index, place] of places.entries()) {
        const unit = read[index];
        if (unit !== undefined) ordered[place] = unit;
      }
    }
    return ordered;
  }

  /** Whether the span shows a masked field. */
  isMasked(span: Span): boolean {
    return typeof span.sourceNode === "string" && this.#masked.has(span.sourceNode);
  }

  /** Whether the span is a tab, which is drawn as blanks. */
  isTab(span: Span): boolean {
    const range = this.#ranges.get(span);
    return range?.source.text.slice(range.start, range.end) === "\t";
  }

  /** What stands for `text` of the span in the source: a mark can be drawn mirrored. */
  written(span: Span, text: string): string {
    const range = this.#ranges.get(span);
    const source = range?.source.text.slice(range.start, range.end);
    return source !== undefined && MIRRORED.has(source) ? source : text;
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
      // A line break swallows the blanks it is made at, so a frame can show none of them.
      let passed = false;
      for (const [node, text] of this.#textsOf(before.source)) {
        if (node === after.node || (passed && /\S/u.test(text))) break;
        if (passed) gap += text;
        passed ||= node === before.node;
      }
      gap += after.source.text.slice(0, after.start);
    }
    if (!/\S/u.test(gap)) return gap;
    // Only blanks may go missing between two drawn graphemes; anything else is not ours to add.
    // Where directions meet, a selection can skip words of its line: one blank parts the rest.
    if (left.row !== right.row) return undefined;
    const parted =
      /\s$/u.test(before.source.text.slice(0, before.end)) ||
      /^\s/u.test(after.source.text.slice(after.start));
    return parted ? "" : /\s/u.exec(gap)?.[0];
  }
}

function offsetOf(value: unknown): number {
  return typeof value === "number" ? value : Number.NaN;
}

function isDrawnAs(slice: string, span: Span): boolean {
  return (
    slice === span.text ||
    (slice === "\t" && /^ +$/u.test(span.text)) ||
    (slice !== "" && MIRRORED.get(slice) === span.text)
  );
}

/** Marks that cells show as their mirror image in right-to-left text. */
const MIRRORED: ReadonlyMap<string, string> = new Map(
  ["()", "[]", "{}", "<>", "«»", "‹›"].flatMap(([open = "", close = ""]) => [
    [open, close],
    [close, open],
  ]),
);
