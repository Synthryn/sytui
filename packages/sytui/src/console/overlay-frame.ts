import { retainedNativeFrame } from "../host/native-frame.ts";
import type {
  NativeAppliedCommit,
  NativeFrameCell,
  NativeFrameSnapshot,
  NativeFrameSpan,
  NativeGeometryPlacement,
} from "../host/index.ts";

type Owns = (node: string) => boolean;

/** Which nodes are the overlay's, and which of those hide what is under them. */
export interface OwnNodes {
  readonly owns: Owns;
  readonly hides: Owns;
}

const EMPTY: NativeFrameCell = { kind: "empty", spanId: null, headOffset: null, styleId: "0" };

/** The cells, row by row, that `placements` lie over. */
function cellsUnder(
  placements: readonly NativeGeometryPlacement[],
  columns: number,
  rows: number,
): ReadonlySet<number> {
  const cells = new Set<number>();
  for (const { clippedRect } of placements) {
    if (clippedRect === null) continue;
    const { column, row, width, height } = clippedRect;
    for (let y = Math.max(0, row); y < Math.min(rows, row + height); y += 1) {
      for (let x = Math.max(0, column); x < Math.min(columns, column + width); x += 1) {
        cells.add(y * columns + x);
      }
    }
  }
  return cells;
}

/**
 * `frame` as it would be without what the overlay drew. The app's text shows through a mark and is
 * current there; of what the panel hides, the frame before is all there is.
 */
function uncovered(
  frame: NativeFrameSnapshot,
  before: NativeFrameSnapshot | null,
  under: ReadonlySet<number>,
  hidden: ReadonlySet<number>,
  owns: Owns,
): NativeFrameSnapshot {
  const { columns, rows } = frame;
  const earlier = before?.columns === columns && before.rows === rows ? before : null;
  const cells = frame.cells.map((cell, index) =>
    under.has(index) ? (earlier?.cells[index] ?? EMPTY) : cell,
  );
  const spans: NativeFrameSpan[] = [];
  for (const span of frame.spans) {
    const index = span.row * columns + span.column;
    if (!under.has(index)) {
      spans.push(span);
      continue;
    }
    if (hidden.has(index) || span.sourceNode === null || owns(span.sourceNode)) continue;
    spans.push({ ...span, styleId: cells[index]?.styleId ?? EMPTY.styleId });
  }
  for (const span of earlier?.spans ?? []) {
    const index = span.row * columns + span.column;
    if (hidden.has(index)) spans.push(span);
  }
  const { frameHash, unicodeProfile, cursor } = frame;
  return { frameHash, unicodeProfile, columns, rows, spans, cells, cursor };
}

/** Takes the overlay out of the frames it is drawn in, so that the page is the app's alone. */
export class AppFrames {
  readonly #nodes: OwnNodes;
  #last: NativeFrameSnapshot | null = null;

  constructor(nodes: OwnNodes) {
    this.#nodes = nodes;
  }

  /** Before the overlay is drawn for the first time: the engine drops a frame after a few more. */
  keep(): void {
    this.#last = retainedNativeFrame(this.#last);
  }

  /** `commit` without the overlay; the same object where it is not in it. */
  of(commit: NativeAppliedCommit): NativeAppliedCommit {
    const { geometry, nativeFrame = null } = commit;
    const { owns, hides } = this.#nodes;
    const own = geometry?.placements.filter(({ node }) => owns(node)) ?? [];
    if (geometry === undefined || own.length === 0) {
      this.#last = nativeFrame;
      return commit;
    }
    const frame = retainedNativeFrame(nativeFrame);
    if (frame !== null) {
      const { columns, rows } = frame;
      const under = cellsUnder(own, columns, rows);
      const hidden = cellsUnder(
        own.filter(({ node }) => hides(node)),
        columns,
        rows,
      );
      this.#last = uncovered(frame, this.#last, under, hidden, owns);
    }
    const { nativeFrame: _drawn, ...rest } = commit;
    return {
      ...rest,
      geometry: {
        ...geometry,
        placements: geometry.placements.filter(({ node }) => !owns(node)),
        hitRegions: geometry.hitRegions.filter(({ target }) => !owns(target.node)),
      },
      ...(this.#last === null ? {} : { nativeFrame: this.#last }),
    };
  }
}
