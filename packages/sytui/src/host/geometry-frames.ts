import type {
  NativeGeometryHitRegion,
  NativeGeometryPixelBox,
  NativeGeometryPlacement,
  NativeGeometryRect,
  NativeGeometryScroll,
  NativeGeometryVisibleChildAnchor,
} from "./native-geometry-model.ts";

/** How many layout units one cell is wide and tall: 1 and 1 where layout is in cells. */
export interface GeometryUnits {
  readonly columns: number;
  readonly rows: number;
}

/**
 * What a clip lets through: all of it, a rectangle, or nothing. An axis that is not clipped runs
 * from `OPEN_START` over `OPEN_SIZE`.
 */
export type StoredClip = "everywhere" | NativeGeometryRect | null;

/** Where an axis that is not clipped begins, and how far it reaches. */
export const OPEN_START = -(2 ** 30);
export const OPEN_SIZE = 2 ** 31;

/** One scroll port, sticky box or moved box: where what is in it stands. */
export interface GeometryFrame {
  /** The frame this one stands in; its own number for the viewport, which is frame 0. */
  readonly parent: number;
  /** Native node of the box that opened it; null for the viewport. */
  readonly opener: string | null;
  /** Units from the parent frame. */
  readonly shiftColumns: number;
  readonly shiftRows: number;
  /** In the coordinates of the parent frame. */
  readonly clip: StoredClip;
  /** Cells its port is scrolled by. */
  readonly scrollOffset: NativeGeometryScroll;
  readonly visibleChildAnchor?: NativeGeometryVisibleChildAnchor;
}

/** What a placement has only once its frame is known. */
type FramedField = "visible" | "clippedRect" | "scrollOffset" | "visibleChildAnchor" | "pixelBox";

/** A placement as it is sent and kept: relative to its frame, in units. */
export interface StoredPlacement extends Omit<NativeGeometryPlacement, FramedField> {
  readonly frame: number;
  readonly localClip: StoredClip;
  /** The frame this box opened as a scroll port; 0 for any other box. */
  readonly portFrame: number;
  /** Where it ranks in the order of painting; those of one rank are painted in source order. */
  readonly paintRank: number;
  /** The native node the message named it by, where the host gave it that of the node it shows. */
  readonly named?: string;
}

/** Far more than a commit has placements. */
const PAINT_RANK_STEP = 2 ** 20;

/** Where the placement at `sourceOrder` with the rank `rank` is painted among all others. */
export const paintOrderOf = (rank: number, sourceOrder: number): number =>
  rank * PAINT_RANK_STEP + sourceOrder;

/** The rank `order` was made of. */
export const paintRankOf = (order: number): number => Math.floor(order / PAINT_RANK_STEP);

/** A hit region as it is sent and kept: its rectangles are those of two placements. */
export interface StoredHitRegion extends Omit<
  NativeGeometryHitRegion,
  "rect" | "clipRect" | "ownerSpan" | "parts" | "visible" | "scrollOffset"
> {
  /** Native nodes of the placement it covers and of the one of its owner, if that has one. */
  readonly place: { readonly placement: string; readonly owner: string | null };
}

/** What a message tells of the placements in view, and replaces whole. */
export interface GeometryView {
  /** Native nodes of the placements of which something shows, in order of position. */
  readonly inView: readonly string[];
  /** The rectangles of inline boxes on several lines, relative to their region, in cells. */
  readonly parts: ReadonlyMap<string, readonly NativeGeometryRect[]>;
  /** Pixels a box is drawn below its cells. */
  readonly halfRows: ReadonlyMap<string, number>;
}

/** The frames one message changes. */
export interface GeometryFrameStep {
  readonly changed: ReadonlyMap<number, GeometryFrame>;
  readonly frameCount: number;
  readonly units: GeometryUnits;
  /** Device pixels of a cell; null where they are not known. */
  readonly cell: { readonly width: number; readonly height: number } | null;
  readonly view: GeometryView;
}

/** The edges of a rectangle or a clip; an open edge is infinite. */
interface Edges {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

interface Standing {
  readonly columns: number;
  readonly rows: number;
  /** In viewport coordinates; null when nothing shows. */
  readonly clip: Edges | null;
}

const EVERYWHERE: Edges = Object.freeze({
  left: -Infinity,
  top: -Infinity,
  right: Infinity,
  bottom: Infinity,
});

function clipEdges(clip: StoredClip): Edges | null {
  if (clip === "everywhere") return EVERYWHERE;
  if (clip === null) return null;
  const columnsOpen = clip.column === OPEN_START && clip.width === OPEN_SIZE;
  const rowsOpen = clip.row === OPEN_START && clip.height === OPEN_SIZE;
  return {
    left: columnsOpen ? -Infinity : clip.column,
    top: rowsOpen ? -Infinity : clip.row,
    right: columnsOpen ? Infinity : clip.column + clip.width,
    bottom: rowsOpen ? Infinity : clip.row + clip.height,
  };
}

function intersection(one: Edges | null, other: Edges | null): Edges | null {
  if (one === null || other === null) return null;
  const left = Math.max(one.left, other.left);
  const top = Math.max(one.top, other.top);
  const right = Math.min(one.right, other.right);
  const bottom = Math.min(one.bottom, other.bottom);
  return right <= left || bottom <= top ? null : { left, top, right, bottom };
}

const movedEdges = (edges: Edges | null, columns: number, rows: number): Edges | null =>
  edges === null
    ? null
    : {
        left: edges.left + columns,
        top: edges.top + rows,
        right: edges.right + columns,
        bottom: edges.bottom + rows,
      };

/** What a box shows in where nothing clips it: itself, and its text past the sides and below it. */
function shownEdges(rect: NativeGeometryRect, content: NativeGeometryRect): Edges {
  const right = rect.column + rect.width;
  const bottom = rect.row + rect.height;
  const hasText = content.width > 0 && content.height > 0;
  return {
    left: hasText ? Math.min(rect.column, content.column) : rect.column,
    top: rect.row,
    right: hasText ? Math.max(right, content.column + content.width) : right,
    bottom: hasText ? Math.max(bottom, content.row + content.height) : bottom,
  };
}

/** The cell edge nearest to `value` units; halves go up. */
const nearest = (value: number, unit: number): number =>
  Math.floor((2 * value + unit) / (2 * unit));

/** The start and the length in cells of a side, which has a cell wherever it has a length. */
function cellSpan(start: number, size: number, unit: number): readonly [number, number] {
  const first = nearest(start, unit);
  return [first, size === 0 ? 0 : Math.max(1, nearest(start + size, unit) - first)];
}

function cellRect(rect: NativeGeometryRect, units: GeometryUnits): NativeGeometryRect {
  const [column, width] = cellSpan(rect.column, rect.width, units.columns);
  const [row, height] = cellSpan(rect.row, rect.height, units.rows);
  return Object.freeze({ column, row, width, height });
}

/** Every cell a clip touches. */
const clipCells = (edges: Edges, units: GeometryUnits): Edges => ({
  left: Math.floor(edges.left / units.columns),
  top: Math.floor(edges.top / units.rows),
  right: Math.ceil(edges.right / units.columns),
  bottom: Math.ceil(edges.bottom / units.rows),
});

const NO_SCROLL: NativeGeometryScroll = Object.freeze({ columns: 0, rows: 0 });

const EMPTY_VIEW: GeometryView = Object.freeze({
  inView: Object.freeze([]),
  parts: new Map(),
  halfRows: new Map(),
});

/** What keeps a frame from leading to the viewport over its parents. */
function ungrounded(frames: readonly GeometryFrame[]): string | undefined {
  const states = new Uint8Array(frames.length);
  for (const start of frames.keys()) {
    const way: number[] = [];
    let at = start;
    while (at !== 0 && states[at] === 0) {
      states[at] = 1;
      way.push(at);
      const parent = frames[at]?.parent;
      if (parent === undefined || parent >= frames.length) return "name an unknown parent frame";
      at = parent;
    }
    if (states[at] === 1) return "hold a frame that stands in itself";
    for (const passed of way) states[passed] = 2;
  }
  return undefined;
}

/**
 * The frames of one commit, and the only place where a stored position becomes one on the screen.
 * A scroll changes the frame of its port and no placement.
 */
export class GeometryFrames {
  static readonly NONE = new GeometryFrames([], new Set(), {
    units: { columns: 1, rows: 1 },
    cell: null,
    view: EMPTY_VIEW,
  });

  readonly #frames: readonly GeometryFrame[];
  readonly #scene: Pick<GeometryFrameStep, "units" | "cell" | "view">;
  readonly #standings = new Map<number, Standing>();
  /** The frames that differ from those of the commit before. */
  readonly changed: ReadonlySet<number>;

  private constructor(
    frames: readonly GeometryFrame[],
    changed: ReadonlySet<number>,
    scene: Pick<GeometryFrameStep, "units" | "cell" | "view">,
  ) {
    this.#frames = frames;
    this.#scene = scene;
    this.changed = changed;
  }

  /** The frames after `step`, or what is wrong with it. */
  with(step: GeometryFrameStep): GeometryFrames | string {
    const frames = this.#frames.slice(0, step.frameCount);
    // Frames that stand where they stood stay grounded as long as no frame is dropped.
    let regrouped = step.frameCount < this.#frames.length;
    for (let number = frames.length; number < step.frameCount; number += 1) {
      const frame = step.changed.get(number);
      if (frame === undefined) return "leave out a frame";
      frames.push(frame);
      regrouped = true;
    }
    for (const [number, frame] of step.changed) {
      if (number >= step.frameCount) return "name a frame past the last one";
      regrouped ||= frames[number]?.parent !== frame.parent;
      frames[number] = frame;
    }
    const problem = regrouped ? ungrounded(frames) : undefined;
    return problem ?? new GeometryFrames(frames, new Set(step.changed.keys()), step);
  }

  get count(): number {
    return this.#frames.length;
  }

  get units(): GeometryUnits {
    return this.#scene.units;
  }

  get cell(): GeometryFrameStep["cell"] {
    return this.#scene.cell;
  }

  get view(): GeometryView {
    return this.#scene.view;
  }

  frame(number: number): GeometryFrame | undefined {
    return this.#frames[number];
  }

  /** The placement in cells from the top left corner of the viewport. */
  placement(stored: StoredPlacement): NativeGeometryPlacement {
    const { units, cell, view } = this.#scene;
    const { columns, rows, clip } = this.#standing(stored);
    const moved = (rect: NativeGeometryRect): NativeGeometryRect =>
      columns === 0 && rows === 0
        ? rect
        : Object.freeze({ ...rect, column: rect.column + columns, row: rect.row + rows });
    const exact = moved(stored.rect);
    const exactContent = moved(stored.contentRect);
    const inCells = units.columns === 1 && units.rows === 1;
    const rect = inCells ? exact : cellRect(exact, units);
    const contentRect = inCells ? exactContent : cellRect(exactContent, units);
    const shown = intersection(clip, shownEdges(exact, exactContent));
    let clipped = shown;
    if (!inCells && clip !== null && shown !== null) {
      // A sliver at the edge of its clip can round out of it, and still shows.
      clipped =
        intersection(clipCells(clip, units), shownEdges(rect, contentRect)) ??
        clipCells(shown, units);
    }
    const port = stored.portFrame === 0 ? undefined : this.#frames[stored.portFrame];
    const pixelBox = this.#pixelBox(
      exact,
      rect,
      view.halfRows.get(stored.named ?? stored.nativeNode),
      inCells,
      cell,
    );
    const placement: {
      -readonly [Field in keyof NativeGeometryPlacement]: NativeGeometryPlacement[Field];
    } = {
      node: stored.node,
      generation: stored.generation,
      owner: stored.owner,
      nativeNode: stored.nativeNode,
      nativeOwner: stored.nativeOwner,
      rect,
      contentRect,
      clippedRect:
        clipped === null
          ? null
          : Object.freeze({
              column: clipped.left,
              row: clipped.top,
              width: clipped.right - clipped.left,
              height: clipped.bottom - clipped.top,
            }),
      scrollExtent: inCells
        ? stored.scrollExtent
        : Object.freeze({
            width:
              contentRect.width +
              Math.ceil((stored.scrollExtent.width - exactContent.width) / units.columns),
            height:
              contentRect.height +
              Math.ceil((stored.scrollExtent.height - exactContent.height) / units.rows),
          }),
      scrollOffset: port?.scrollOffset ?? NO_SCROLL,
      visible: clipped !== null,
      isOverlay: stored.isOverlay,
      zIndex: stored.zIndex,
      sourceOrder: stored.sourceOrder,
    };
    if (stored.backdrop !== undefined) placement.backdrop = stored.backdrop;
    if (stored.modalScope !== undefined) placement.modalScope = stored.modalScope;
    // The node an overlay shows tells it, and its copy only once it has the name of that node.
    if (
      port?.visibleChildAnchor !== undefined &&
      (!stored.isOverlay || stored.named !== undefined)
    ) {
      placement.visibleChildAnchor = port.visibleChildAnchor;
    }
    if (stored.scrollMargin !== undefined) placement.scrollMargin = stored.scrollMargin;
    if (stored.scrollPadding !== undefined) placement.scrollPadding = stored.scrollPadding;
    if (stored.scrollLocked !== undefined) placement.scrollLocked = stored.scrollLocked;
    if (pixelBox !== undefined) placement.pixelBox = pixelBox;
    return Object.freeze(placement);
  }

  /** Whether any of the placement shows. */
  isInView(stored: StoredPlacement): boolean {
    const { columns, rows, clip } = this.#standing(stored);
    const shown = movedEdges(shownEdges(stored.rect, stored.contentRect), columns, rows);
    return intersection(clip, shown) !== null;
  }

  /** Where the frame of `stored` stands, with what clips the box added to its clip. */
  #standing(stored: StoredPlacement): Standing {
    const frame = this.#standingOf(stored.frame);
    if (stored.localClip === "everywhere") return frame;
    const own = movedEdges(clipEdges(stored.localClip), frame.columns, frame.rows);
    return { ...frame, clip: intersection(own, frame.clip) };
  }

  #standingOf(number: number): Standing {
    const held = this.#standings.get(number);
    if (held !== undefined) return held;
    const frame = this.#frames[number];
    if (frame === undefined) throw new Error("A placement names a frame that does not exist");
    let standing: Standing = { columns: 0, rows: 0, clip: clipEdges(frame.clip) };
    if (number !== 0) {
      const around = this.#standingOf(frame.parent);
      standing = {
        columns: around.columns + frame.shiftColumns,
        rows: around.rows + frame.shiftRows,
        clip: intersection(movedEdges(standing.clip, around.columns, around.rows), around.clip),
      };
    }
    this.#standings.set(number, standing);
    return standing;
  }

  #pixelBox(
    exact: NativeGeometryRect,
    cells: NativeGeometryRect,
    below: number | undefined,
    inCells: boolean,
    cell: GeometryFrameStep["cell"],
  ): NativeGeometryPixelBox | undefined {
    if (cell === null) return undefined;
    const { width: cellWidth, height: cellHeight } = cell;
    if (inCells) {
      if (below === undefined) return undefined;
      return Object.freeze({
        left: 0,
        top: below,
        width: cells.width * cellWidth,
        height: cells.height * cellHeight,
        cellWidth,
        cellHeight,
      });
    }
    const perPixel = this.#scene.units.columns / cellWidth;
    const left = nearest(exact.column, perPixel);
    const top = nearest(exact.row, perPixel);
    return Object.freeze({
      left: left - cells.column * cellWidth,
      top: top - cells.row * cellHeight,
      width: nearest(exact.column + exact.width, perPixel) - left,
      height: nearest(exact.row + exact.height, perPixel) - top,
      cellWidth,
      cellHeight,
    });
  }
}
