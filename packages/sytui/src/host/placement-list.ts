import { recordArrayPatch, type Entries, type PositionShift } from "../runtime/array-patch.ts";
import { shiftPlacement } from "./geometry-translation.ts";
import type {
  NativeGeometryHitRegion,
  NativeGeometryPlacement,
  NativeInteractionGeometry,
} from "./native-geometry-model.ts";

/** The most replaced placements and the most moves a list keeps beside the array it stands on. */
const MAX_REPLACED = 256;
const MAX_MOVES = 32;

/** What a move leaves as it is. */
export type PlacementIdentity = Omit<
  NativeGeometryPlacement,
  "rect" | "contentRect" | "clippedRect" | "pixelBox"
>;

const LISTS = new WeakMap<object, PlacementList>();

/**
 * The placements of one geometry, where those a scroll moved are built when somebody reads them.
 *
 * It stands on an array of placements and keeps, beside it, by how much runs of them moved since
 * and which ones were replaced. The next list of a scroll then costs its runs, not its placements.
 * A placement that was read once stays the same object.
 */
export class PlacementList implements Entries<NativeGeometryPlacement> {
  readonly length: number;
  readonly #settled: readonly NativeGeometryPlacement[];
  /** Ordered and disjoint. A placement in `#replaced` already stands where its move leads. */
  readonly #moves: readonly PositionShift[];
  readonly #replaced: ReadonlyMap<number, NativeGeometryPlacement>;
  /** The moved placements built so far; lists with the same moves share them. */
  readonly #read: Map<number, NativeGeometryPlacement>;
  #array: readonly NativeGeometryPlacement[] | undefined;

  private constructor(
    settled: readonly NativeGeometryPlacement[],
    moves: readonly PositionShift[],
    replaced: ReadonlyMap<number, NativeGeometryPlacement>,
    read = new Map<number, NativeGeometryPlacement>(),
  ) {
    this.length = settled.length;
    this.#settled = settled;
    this.#moves = moves;
    this.#replaced = replaced;
    this.#read = read;
    if (moves.length === 0 && replaced.size === 0) this.#array = settled;
  }

  /** The list of `placements`, the same one for the same array. */
  static of(placements: readonly NativeGeometryPlacement[]): PlacementList {
    const known = LISTS.get(placements);
    if (known !== undefined) return known;
    const list = new PlacementList(placements, [], new Map());
    LISTS.set(placements, list);
    return list;
  }

  at(position: number): NativeGeometryPlacement | undefined {
    if (this.#array !== undefined) return this.#array[position];
    const known = this.#replaced.get(position) ?? this.#read.get(position);
    if (known !== undefined) return known;
    const placement = this.#settled[position];
    const move = this.#moves.find(({ start, count }) => position < start + count);
    if (placement === undefined || move === undefined || position < move.start) return placement;
    const moved = shiftPlacement(placement, move.columns, move.rows);
    this.#read.set(position, moved);
    return moved;
  }

  /**
   * The placement at `position` with everything but its rectangles, which may be those from before
   * it moved: for who reads which node it is, a moved one need not be built.
   */
  identityAt(position: number): PlacementIdentity | undefined {
    return this.#replaced.get(position) ?? this.#settled[position];
  }

  /** Every placement in order, as one array. */
  toArray(): readonly NativeGeometryPlacement[] {
    if (this.#array !== undefined) return this.#array;
    const placements = [...this.#settled];
    for (const { start, count } of this.#moves) {
      for (let position = start; position < start + count; position += 1) {
        const placement = this.at(position);
        if (placement !== undefined) placements[position] = placement;
      }
    }
    for (const [position, placement] of this.#replaced) placements[position] = placement;
    this.#array = Object.freeze(placements);
    return this.#array;
  }

  /**
   * This list with the placements of `runs` moved and then those of `replaced` put in their
   * positions, recorded as a patch of this one.
   */
  revised(
    runs: readonly PositionShift[],
    replaced: ReadonlyMap<number, NativeGeometryPlacement>,
  ): PlacementList {
    // An array somebody already asked for is the better one to stand on.
    const from = this.#array === undefined ? this : PlacementList.of(this.#array);
    const list = from.#after(runs, replaced);
    recordArrayPatch(
      list,
      this,
      [...replaced.keys()].toSorted((a, b) => a - b),
      runs,
    );
    return list;
  }

  #after(
    runs: readonly PositionShift[],
    replaced: ReadonlyMap<number, NativeGeometryPlacement>,
  ): PlacementList {
    const kept = new Map<number, NativeGeometryPlacement>();
    for (const [position, placement] of this.#replaced) {
      const run = runs.find(({ start, count }) => position >= start && position < start + count);
      kept.set(
        position,
        run === undefined || replaced.has(position)
          ? placement
          : shiftPlacement(placement, run.columns, run.rows),
      );
    }
    for (const [position, placement] of replaced) kept.set(position, placement);
    const moves = runs.length === 0 ? this.#moves : addedMoves(this.#moves, runs);
    const next = new PlacementList(
      this.#settled,
      moves,
      kept,
      runs.length === 0 ? this.#read : undefined,
    );
    return kept.size > MAX_REPLACED || moves.length > MAX_MOVES
      ? PlacementList.of(next.toArray())
      : next;
  }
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

/** The placements of `geometry`, without building those that only moved. */
export function placementsOf(geometry: {
  readonly placements: readonly NativeGeometryPlacement[];
}): PlacementList;
export function placementsOf(
  geometry: { readonly placements: readonly NativeGeometryPlacement[] } | undefined,
): PlacementList | undefined;
export function placementsOf(
  geometry: { readonly placements: readonly NativeGeometryPlacement[] } | undefined,
): PlacementList | undefined {
  return geometry === undefined
    ? undefined
    : (LISTS.get(geometry) ?? PlacementList.of(geometry.placements));
}

/** The geometry of `envelope` with these entries; its `placements` are built when they are read. */
export function geometryOf(
  envelope: Omit<NativeInteractionGeometry, "placements" | "hitRegions">,
  placements: PlacementList,
  hitRegions: readonly NativeGeometryHitRegion[],
): NativeInteractionGeometry {
  const { geometryHash, witness, activeConditions } = envelope;
  const geometry: NativeInteractionGeometry = Object.freeze({
    geometryHash,
    witness,
    ...(activeConditions === undefined ? {} : { activeConditions }),
    get placements() {
      return placements.toArray();
    },
    hitRegions,
  });
  LISTS.set(geometry, placements);
  return geometry;
}
