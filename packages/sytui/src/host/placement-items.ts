import { recordArrayPatch, type Entries, type PositionShift } from "../runtime/array-patch.ts";
import { positionIndex } from "../runtime/incremental-index.ts";
import {
  carried,
  editedList,
  revisionEdit,
  type ListEdit,
  type ListRevision,
} from "../runtime/list-edit.ts";
import type { StoredPlacement } from "./geometry-frames.ts";
import { shiftStored } from "./geometry-translation.ts";
import type { NativeGeometryPlacement } from "./native-geometry-model.ts";

/** The most replaced placements and the most moves a list keeps beside the array it stands on. */
const MAX_REPLACED = 256;
const MAX_MOVES = 32;

/**
 * A placement as it is kept: relative to its frame, or, where a commit was read as plain objects,
 * with the absolute positions these had. Only `CommitPlaces` may read where either one shows.
 */
export type PlacementRecord = StoredPlacement | NativeGeometryPlacement;

export const isStored = (record: PlacementRecord): record is StoredPlacement => "frame" in record;

/** What a scroll and a move leave as it is: everything that does not say where a placement shows. */
export type PlacementIdentity = Omit<
  NativeGeometryPlacement,
  | "rect"
  | "contentRect"
  | "clippedRect"
  | "pixelBox"
  | "visible"
  | "scrollExtent"
  | "scrollOffset"
  | "visibleChildAnchor"
>;

type PlacementRevision = Pick<ListRevision<PlacementRecord>, "replaced"> &
  Partial<ListRevision<PlacementRecord>>;

const LISTS = new WeakMap<readonly PlacementRecord[], PlacementItems>();

/**
 * The placements of a commit as they are kept, in order. A scroll leaves this list the same object:
 * it changes the frames the placements stand in. Nothing in it says where a placement is on the
 * screen.
 *
 * Content that moved inside its frame is moved when somebody reads it: the list stands on an array
 * and keeps, beside it, by how much runs of it moved since and which placements were replaced. The
 * next list then costs its runs, not its placements. A record that was read once stays the same.
 */
export class PlacementItems implements Entries<PlacementRecord> {
  readonly length: number;
  readonly #settled: readonly PlacementRecord[];
  /** Ordered and disjoint. A placement in `#replaced` already stands where its move leads. */
  readonly #moves: readonly PositionShift[];
  readonly #replaced: ReadonlyMap<number, PlacementRecord>;
  /** The moved placements built so far; lists with the same moves share them. */
  readonly #read: Map<number, PlacementRecord>;
  #array: readonly PlacementRecord[] | undefined;

  private constructor(
    settled: readonly PlacementRecord[],
    moves: readonly PositionShift[],
    replaced: ReadonlyMap<number, PlacementRecord>,
    read = new Map<number, PlacementRecord>(),
  ) {
    this.length = settled.length;
    this.#settled = settled;
    this.#moves = moves;
    this.#replaced = replaced;
    this.#read = read;
    if (moves.length === 0 && replaced.size === 0) this.#array = settled;
  }

  /** The list of `records`, the same one for the same array. */
  static of(records: readonly PlacementRecord[]): PlacementItems {
    const known = LISTS.get(records);
    if (known !== undefined) return known;
    const list = new PlacementItems(records, [], new Map());
    LISTS.set(records, list);
    return list;
  }

  at(position: number): PlacementRecord | undefined {
    if (this.#array !== undefined) return this.#array[position];
    const known = this.#replaced.get(position) ?? this.#read.get(position);
    if (known !== undefined) return known;
    const record = this.#settled[position];
    const move = this.#moves.find(({ start, count }) => position < start + count);
    if (record === undefined || move === undefined || position < move.start) return record;
    const moved = movedBy(record, move);
    this.#read.set(position, moved);
    return moved;
  }

  #unmoved(position: number): PlacementRecord | undefined {
    return this.#replaced.get(position) ?? this.#settled[position];
  }

  /** Which node the placement at `position` is; a moved one need not be built for it. */
  identityAt(position: number): PlacementIdentity | undefined {
    return this.#unmoved(position);
  }

  /** The number of the frame the placement at `position` stands in. */
  frameAt(position: number): number {
    const record = this.#unmoved(position);
    return record !== undefined && isStored(record) ? record.frame : 0;
  }

  /** The placement at `position` where it opens a scroll port; of an absolute one it is not known. */
  portAt(position: number): PlacementIdentity | undefined {
    const record = this.#unmoved(position);
    return record !== undefined && isStored(record) && record.portFrame === 0 ? undefined : record;
  }

  /**
   * The placement at `position` where its content is higher than its content box, scroll port or
   * not. Both heights are the box's own, so no frame has a say in it.
   */
  overflowingAt(position: number): PlacementIdentity | undefined {
    const record = this.#unmoved(position);
    return record !== undefined && record.scrollExtent.height > record.contentRect.height
      ? record
      : undefined;
  }

  /** The frame the placement at `position` opened as a scroll port; 0 where it opened none. */
  portFrameAt(position: number): number {
    const record = this.#unmoved(position);
    return record !== undefined && isStored(record) ? record.portFrame : 0;
  }

  /** Every placement in order, without where it shows. */
  *identities(): Generator<PlacementIdentity> {
    for (let position = 0; position < this.length; position += 1) {
      const placement = this.identityAt(position);
      if (placement !== undefined) yield placement;
    }
  }

  /** Whether a placement names the modal scope it belongs to. */
  hasModalScope(): boolean {
    for (const { modalScope } of this.identities()) {
      if (modalScope !== undefined && modalScope !== null) return true;
    }
    return false;
  }

  /** Every record in order, as one array. */
  toArray(): readonly PlacementRecord[] {
    if (this.#array !== undefined) return this.#array;
    const records = [...this.#settled];
    for (const { start, count } of this.#moves) {
      for (let position = start; position < start + count; position += 1) {
        const record = this.at(position);
        if (record !== undefined) records[position] = record;
      }
    }
    for (const [position, record] of this.#replaced) records[position] = record;
    this.#array = Object.freeze(records);
    return this.#array;
  }

  /**
   * This list with the placements of `runs` moved inside their frames and then `revision` applied,
   * recorded as a patch of this one.
   */
  revised(
    runs: readonly PositionShift[],
    { replaced, removed = [], added = [] }: PlacementRevision,
  ): PlacementItems {
    // An array somebody already asked for is the better one to stand on.
    const from = this.#array === undefined ? this : PlacementItems.of(this.#array);
    const list = from.#after(runs, replaced);
    const { edit } = revisionEdit(this.length, { replaced, removed, added });
    if (removed.length === 0 && added.length === 0) {
      recordArrayPatch(list, this, edit.fresh, runs);
      return list;
    }
    const spliced = list.#spliced(removed, added);
    recordArrayPatch(spliced, this, edit.fresh, carriedRuns(runs, removed), edit.gone);
    return spliced;
  }

  /** This list without the placements at `removed` and with `added` at its end. */
  #spliced(removed: readonly number[], added: readonly PlacementRecord[]): PlacementItems {
    const end = this.length - removed.length;
    const edit: ListEdit = { gone: removed, fresh: added.map((_, at) => end + at) };
    return new PlacementItems(
      Object.freeze(editedList(this.#settled, edit, added)),
      carriedRuns(this.#moves, removed),
      carriedEntries(this.#replaced, removed),
      carriedEntries(this.#read, removed),
    );
  }

  #after(
    runs: readonly PositionShift[],
    replaced: ReadonlyMap<number, PlacementRecord>,
  ): PlacementItems {
    const kept = new Map<number, PlacementRecord>();
    for (const [position, record] of this.#replaced) {
      const run = runs.find(({ start, count }) => position >= start && position < start + count);
      kept.set(
        position,
        run === undefined || replaced.has(position) ? record : movedBy(record, run),
      );
    }
    for (const [position, record] of replaced) kept.set(position, record);
    const moves = runs.length === 0 ? this.#moves : addedMoves(this.#moves, runs);
    const next = new PlacementItems(
      this.#settled,
      moves,
      kept,
      runs.length === 0 ? this.#read : undefined,
    );
    return kept.size > MAX_REPLACED || moves.length > MAX_MOVES
      ? PlacementItems.of(next.toArray())
      : next;
  }
}

function movedBy(record: PlacementRecord, { columns, rows }: PositionShift): StoredPlacement {
  if (!isStored(record)) throw new TypeError("An absolute placement has no frame to move in");
  return shiftStored(record, columns, rows);
}

/** What an entry at each of `removed` leaves of `entries`, at the positions they then have. */
function carriedEntries(
  entries: ReadonlyMap<number, PlacementRecord>,
  removed: readonly number[],
): Map<number, PlacementRecord> {
  if (removed.length === 0) return new Map(entries);
  const gone = new Set(removed);
  const kept = [...entries]
    .filter(([position]) => !gone.has(position))
    .toSorted(([a], [b]) => a - b);
  const positions = carried(
    kept.map(([position]) => position),
    removed,
    [],
  );
  return new Map(kept.map(([old, entry], at) => [positions[at] ?? old, entry]));
}

/** `runs` once the entries at `removed` are out of the list. */
function carriedRuns(
  runs: readonly PositionShift[],
  removed: readonly number[],
): readonly PositionShift[] {
  if (removed.length === 0) return runs;
  const before = (end: number): number => removed.filter((position) => position < end).length;
  return runs.flatMap((run) => {
    const start = run.start - before(run.start);
    const count = run.start + run.count - before(run.start + run.count) - start;
    return count > 0 ? [{ ...run, start, count }] : [];
  });
}

/** The moves that lead where `first` and then `second` do. */
function addedMoves(
  first: readonly PositionShift[],
  second: readonly PositionShift[],
): readonly PositionShift[] {
  // Each run adds its offset where it starts and takes it away where it ends.
  const turns = new Map<number, { columns: number; rows: number }>();
  const turn = (position: number, columns: number, rows: number): void => {
    const at = turns.get(position) ?? { columns: 0, rows: 0 };
    turns.set(position, { columns: at.columns + columns, rows: at.rows + rows });
  };
  for (const { start, count, columns, rows } of [...first, ...second]) {
    turn(start, columns, rows);
    turn(start + count, -columns, -rows);
  }
  const moves: PositionShift[] = [];
  let [columns, rows, from] = [0, 0, 0];
  for (const [position, by] of [...turns].toSorted(([a], [b]) => a - b)) {
    if (by.columns === 0 && by.rows === 0) continue;
    if (columns !== 0 || rows !== 0) {
      moves.push({ start: from, count: position - from, columns, rows });
    }
    columns += by.columns;
    rows += by.rows;
    from = position;
  }
  return moves;
}

/** Where each node stands. */
export const placedByNode = positionIndex(
  (items: PlacementItems, position) => items.identityAt(position),
  (placement) => placement.node,
  true,
);

/** Where each native node stands. */
export const placedByNativeNode = positionIndex(
  (items: PlacementItems, position) => items.identityAt(position),
  (placement) => placement.nativeNode,
  true,
);

/** Where the scroll ports stand, by native node: all that has an offset or reveals what it clips. */
export const scrollPorts = positionIndex(
  (items: PlacementItems, position) => items.portAt(position),
  (placement) => placement.nativeNode,
  true,
);

/** Where the boxes with rows beyond their content box stand, by native node. */
export const overflowingPlacements = positionIndex(
  (items: PlacementItems, position) => items.overflowingAt(position),
  (placement) => placement.nativeNode,
  true,
);

const PORTS_BY_FRAME = new WeakMap<PlacementItems, ReadonlyMap<number, number>>();

/**
 * Where the port that opened a frame stands, by the frame's number in this commit. An open overlay
 * shows its content in a copy, which names the same frame as the node it copies: that one counts.
 */
export function portsByFrame(items: PlacementItems): ReadonlyMap<number, number> {
  const known = PORTS_BY_FRAME.get(items);
  if (known !== undefined) return known;
  const ports = new Map<number, number>();
  for (const position of scrollPorts(items).positions()) {
    const frame = items.portFrameAt(position);
    if (frame === 0) continue;
    if (!ports.has(frame) || items.identityAt(position)?.isOverlay === false) {
      ports.set(frame, position);
    }
  }
  PORTS_BY_FRAME.set(items, ports);
  return ports;
}
