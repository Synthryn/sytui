import type { TextSelectionFrame } from "./text-selection-frame.ts";
import { ancestryOfElement, layersOf, type SelectionLayers } from "./text-selection-layers.ts";
import type { TextSelectionScrollArea } from "./text-selection-scroll.ts";
import type { TextSelectionSource, TextSelectionSourceLookup } from "./text-selection-source.ts";

type Span = TextSelectionFrame["spans"][number];

export type TextSources = ReadonlyMap<string, TextSelectionSource>;

/** One row a scroll area has shown, readable after its text has left the screen or the tree. */
export interface KeptRow {
  /** The text of the row, also where something covers it. */
  readonly spans: readonly Span[];
  /** The text of the boxes drawn over it. */
  readonly over: readonly Readonly<{ box: string; spans: readonly Span[] }>[];
  /** What `spans` read: an element that was unmounted and came back is another node with the same text. */
  readonly text: string;
  /** The first text node of the row and where in it the row starts; `null` when nothing says. */
  readonly id: string | null;
  /** The same for what is drawn, which tells a row that stays in place while others scroll. */
  readonly front: string | null;
  readonly sources: TextSources;
}

/**
 * What stands for the text of every node in a frame, read now: an element that is unmounted before
 * the frame is used has nothing left to read, and is taken from the frame `before`.
 */
export function readSources(
  frame: TextSelectionFrame,
  lookup: TextSelectionSourceLookup | undefined,
  before: TextSources,
): TextSources {
  const sources = new Map<string, TextSelectionSource>();
  const flows = new Map<string, ReadonlyMap<string, string>>();
  const covered = frame.covered ?? [];
  for (const { sourceNode: node } of [...frame.spans, ...covered]) {
    if (typeof node !== "string" || sources.has(node)) continue;
    const source = lookup?.(node);
    if (source === undefined) {
      const known = before.get(node);
      if (known !== undefined) sources.set(node, known);
      continue;
    }
    const texts = flows.get(source.flow) ?? source.texts();
    flows.set(source.flow, texts);
    const placed = covered.length === 0 ? {} : readPlace(node, source, covered);
    sources.set(node, { ...source, texts: () => texts, ...placed });
  }
  return sources;
}

/** Where a text is in the document and what covers it, read now. */
function readPlace(
  node: string,
  source: TextSelectionSource,
  covered: NonNullable<TextSelectionFrame["covered"]>,
): Pick<TextSelectionSource, "path" | "cover"> {
  const path = source.path?.() ?? [];
  const boxes = new Map<string, string | null>();
  for (const { sourceNode, cover } of covered)
    if (sourceNode === node && typeof cover === "string" && !boxes.has(cover))
      boxes.set(cover, source.cover?.(cover) ?? null);
  return { path: () => path, cover: (over) => boxes.get(over) ?? null };
}

/** The layers of a frame as the text in a scroll area has them. */
export const layersInside = (
  frame: TextSelectionFrame,
  area: TextSelectionScrollArea,
  known: TextSources,
): SelectionLayers => {
  const lookup = (node: string) => known.get(node);
  const isCovered = (frame.covered ?? []).length > 0;
  return layersOf(frame, lookup, isCovered ? [ancestryOfElement(frame, lookup, area.node)] : []);
};

/** The rows of a frame inside a scroll area, from top to bottom. */
export function rowsInside(
  frame: TextSelectionFrame,
  area: TextSelectionScrollArea,
  known: TextSources,
): readonly KeptRow[] {
  const inArea = (spans: readonly Span[]): readonly (readonly Span[])[] => {
    const rows = Array.from({ length: area.height }, (): Span[] => []);
    for (const span of spans)
      if (span.column >= area.column && span.column < area.column + area.width)
        rows[span.row - area.row]?.push(span);
    return rows;
  };
  const { page, over } = layersInside(frame, area, known);
  const boxes = over.map(({ box, frame: { spans } }) => ({ box, rows: inArea(spans) }));
  const drawn = page === frame ? null : inArea(frame.spans);
  return inArea(page.spans).map((spans, row) => {
    const above = boxes.flatMap(({ box, rows }) => {
      const covering = rows[row] ?? [];
      return covering.length === 0 ? [] : [{ box, spans: covering }];
    });
    const sources = new Map<string, TextSelectionSource>();
    for (const { sourceNode: node } of [spans, ...above.map((box) => box.spans)].flat()) {
      if (typeof node !== "string" || sources.has(node)) continue;
      const source = known.get(node);
      if (source !== undefined) sources.set(node, source);
    }
    const id = startOf(spans);
    // At the end of the area no more comes out from under a box there: what it covers is a row too.
    const isAtEnd = row < area.height / 2 ? area.offset === 0 : area.offset >= area.max;
    return {
      spans,
      over: above,
      text: spans.map((span) => span.text).join(""),
      id,
      front: drawn === null || isAtEnd ? id : startOf(drawn[row] ?? []),
      sources,
    };
  });
}

/** The first text node in `spans` and where in it they start. */
function startOf(spans: readonly Span[]): string | null {
  const first = spans.find((span) => typeof span.sourceNode === "string");
  return first === undefined ? null : `${first.sourceNode}:${first.sourceStart}`;
}

/** The rows as they are kept once they leave the screen, where there can be thousands. */
export const putAway = (rows: readonly KeptRow[]): readonly KeptRow[] =>
  rows.map((row) => ({
    ...row,
    spans: packed(row.spans),
    over: row.over.map(({ box, spans }) => ({ box, spans: packed(spans) })),
  }));

/** The rows as the layers of one frame, and what stands for their text nodes. */
export function asLayers(
  rows: readonly KeptRow[],
  { columns, unicodeProfile }: Pick<TextSelectionFrame, "columns" | "unicodeProfile">,
): Readonly<{ layers: SelectionLayers; lookup: TextSelectionSourceLookup }> {
  const sources = new Map(rows.flatMap((row) => [...row.sources]));
  const asFrame = (spansOf: (row: KeptRow) => readonly Span[]): TextSelectionFrame => ({
    unicodeProfile,
    columns,
    rows: Math.max(1, rows.length),
    spans: rows.flatMap((row, at) => spansOf(row).map((span) => ({ ...span, row: at }))),
  });
  const boxes = new Set(rows.flatMap(({ over }) => over.map(({ box }) => box)));
  const over = Array.from(boxes, (box) => ({
    box,
    frame: asFrame((row) => row.over.find((covering) => covering.box === box)?.spans ?? []),
  }));
  return {
    layers: { page: asFrame((row) => row.spans), over },
    lookup: (node) => sources.get(node),
  };
}

export const sameRow = (left: KeptRow | undefined, right: KeptRow | undefined): boolean =>
  left !== undefined &&
  right !== undefined &&
  ((left.id !== null && left.id === right.id) || left.text === right.text);

/** Where a point of `from` is in `to`, the same row drawn again. */
export function movedPoint<Point extends { readonly column: number }>(
  point: Point,
  from: KeptRow,
  to: KeptRow,
): Point {
  const [before] = from.spans;
  const [after] = to.spans;
  if (before === undefined || after === undefined) return point;
  return { ...point, column: Math.max(0, point.column + after.column - before.column) };
}

/** The text nodes of a row, from left to right. */
const nodesOf = ({ spans }: KeptRow): readonly string[] => [
  ...new Set(spans.flatMap(({ sourceNode: node }) => (typeof node === "string" ? [node] : []))),
];

/**
 * `rows` as if they had been drawn by the elements that now draw `to`, which was `from`. Text that
 * is partly on screen is one text to copy, also when its element was unmounted and came back.
 */
export function joined(rows: readonly KeptRow[], from: KeptRow, to: KeptRow): readonly KeptRow[] {
  if (from.id === to.id || from.text !== to.text) return rows;
  const now = new Map<string, string>();
  const flows = new Map<string, TextSelectionSource>();
  const others = nodesOf(to);
  for (const [at, node] of nodesOf(from).entries()) {
    const other = others[at];
    const was = from.sources.get(node);
    const is = other === undefined ? undefined : to.sources.get(other);
    if (was === undefined || is === undefined) return rows;
    const nodes = [...is.texts().keys()];
    for (const [index, name] of [...was.texts().keys()].entries())
      now.set(name, nodes[index] ?? name);
    for (const part of ["line", "cell"] as const)
      if (was[part] !== null) now.set(was[part], is[part] ?? was[part]);
    flows.set(was.flow, is);
  }
  const named = (name: string): string => now.get(name) ?? name;
  return rows.map((row) => {
    if (![...row.sources.values()].some(({ flow }) => flows.has(flow))) return row;
    return {
      ...row,
      spans: row.spans.map((span) =>
        typeof span.sourceNode === "string"
          ? { ...span, sourceNode: named(span.sourceNode) }
          : span,
      ),
      sources: new Map(
        Array.from(row.sources, ([node, source]) => {
          const { flow, texts } = flows.get(source.flow) ?? source;
          const line = source.line === null ? null : named(source.line);
          const cell = source.cell === null ? null : named(source.cell);
          return [named(node), { ...source, flow, texts, line, cell }] as const;
        }),
      ),
    };
  });
}

/** Whether a span is one plain character in one cell, which a longer span can stand for. */
const isPlain = (span: Span): boolean =>
  span.text.length === 1 && span.width === 1 && (span.rows ?? 1) === 1;

/** The engine reports a span per character: neighbours of one text are kept as one span. */
function packed(spans: readonly Span[]): readonly Span[] {
  const out: Span[] = [];
  for (const span of spans) {
    const last = out.at(-1);
    if (
      last !== undefined &&
      last.text.length === last.width &&
      (last.rows ?? 1) === 1 &&
      isPlain(span) &&
      typeof span.sourceNode === "string" &&
      last.sourceNode === span.sourceNode &&
      last.sourceEnd === span.sourceStart &&
      last.column + last.width === span.column &&
      last.selectable === span.selectable &&
      typeof span.sourceStart === "number" &&
      span.sourceEnd === span.sourceStart + 1 &&
      typeof last.sourceStart === "number" &&
      last.sourceEnd === last.sourceStart + last.width
    )
      out[out.length - 1] = {
        ...last,
        text: last.text + span.text,
        width: last.width + 1,
        sourceEnd: span.sourceEnd,
      };
    else out.push(span);
  }
  return out;
}
