import type { HitBox, HitPlace, HitPlaces } from "../core/interaction-pointer.ts";
import { positionIndex } from "../runtime/incremental-index.ts";
import type { GeometryFrames } from "./geometry-frames.ts";
import type { NativeGeometryPlacement, NativeGeometryRect } from "./native-geometry-model.ts";
import { isStored, type PlacementItems, type PlacementRecord } from "./placement-items.ts";

// Its own index beside that of the bound lists: with an overlay open those are other lists than
// the message's, and an index goes from one list to the next.
const placedInMessage = positionIndex(
  (items: PlacementItems, position) => items.identityAt(position),
  (placement) => placement.nativeNode,
  true,
);

/**
 * Where everything stood in one commit, and the only way from a kept record to a position on the
 * screen. The records say nothing of it: the same ones serve every commit that only scrolled.
 *
 * It belongs to its commit for good. A later scroll makes another one and changes nothing here, so
 * a position never mixes the offsets of two commits. Who keeps it reads that commit, however many
 * came since; who wants the current one takes it from the geometry of the last accepted commit.
 */
export class CommitPlaces implements HitPlaces {
  /** The placements as the commit's message named them, before bindings or an overlay renamed any. */
  readonly items: PlacementItems;
  readonly frames: GeometryFrames;
  /** What was built so far; commits with the same frames share it. */
  readonly #built: WeakMap<PlacementRecord, NativeGeometryPlacement>;
  readonly #boxes = new WeakMap<HitPlace, HitBox>();

  constructor(items: PlacementItems, frames: GeometryFrames, before?: CommitPlaces) {
    this.items = items;
    this.frames = frames;
    this.#built = before?.frames === frames ? before.#built : new WeakMap();
  }

  /** The placement of this commit that `record` keeps, in cells from the top left of the screen. */
  absolute(record: PlacementRecord): NativeGeometryPlacement {
    if (!isStored(record)) return record;
    const known = this.#built.get(record);
    if (known !== undefined) return known;
    const placement = this.frames.placement(record);
    this.#built.set(record, placement);
    return placement;
  }

  /** The placement the message named `nativeNode`. */
  placement(nativeNode: string): NativeGeometryPlacement | undefined {
    const position = placedInMessage(this.items).positionOf(nativeNode);
    const record = position === undefined ? undefined : this.items.at(position);
    return record === undefined ? undefined : this.absolute(record);
  }

  /** Whether the message placed `nativeNode`. */
  has(nativeNode: string): boolean {
    return placedInMessage(this.items).has(nativeNode);
  }

  /** The names in the message of the placements of which something shows. */
  get inView(): readonly string[] {
    return this.frames.view.inView;
  }

  boxOf(place: HitPlace): HitBox {
    const known = this.#boxes.get(place);
    if (known !== undefined) return known;
    const placement = this.placement(place.placement);
    if (placement === undefined) throw new Error("A hit region names a placement the commit lacks");
    const parts = this.frames.view.parts.get(place.placement);
    const owner = place.owner === null ? undefined : this.placement(place.owner);
    const box = Object.freeze({
      rect: withText(placement),
      clipRect: placement.clippedRect,
      ownerSpan: owner?.clippedRect ?? null,
      visible: placement.visible,
      ...(parts === undefined ? {} : { parts }),
    });
    this.#boxes.set(place, box);
    return box;
  }

  /** Whether everything stands where it stands in `other`. */
  sameAs(other: CommitPlaces): boolean {
    return this === other || (this.items === other.items && this.frames === other.frames);
  }
}

/** The numbers of the frames in `after` that are not the same in `before`, in order. */
export function framesChanged(before: GeometryFrames, after: GeometryFrames): readonly number[] {
  const changed: number[] = [];
  if (before === after) return changed;
  for (let frame = 0; frame < after.count; frame += 1) {
    if (before.frame(frame) !== after.frame(frame)) changed.push(frame);
  }
  return changed;
}

/**
 * Whether every box is as wide in `after` as in `before`. In cells that takes more than the same
 * records: both edges of a box are rounded where they stand, so a move sideways by a part of a cell
 * can make it a cell wider.
 */
export function keepsWidths(before: CommitPlaces, after: CommitPlaces): boolean {
  const [earlier, later] = [before.frames, after.frames];
  return (
    before.items === after.items &&
    earlier.units.columns === later.units.columns &&
    framesChanged(earlier, later).every((number) => {
      const [was, now] = [earlier.frame(number), later.frame(number)];
      return was?.parent === now?.parent && was?.shiftColumns === now?.shiftColumns;
    })
  );
}

/** The box of a placement and its text past the right and the bottom edge, clicked as the box is. */
function withText({ rect, contentRect }: NativeGeometryPlacement): NativeGeometryRect {
  if (contentRect.width === 0 || contentRect.height === 0) return rect;
  const right = contentRect.column + contentRect.width - rect.column - rect.width;
  const below = contentRect.row + contentRect.height - rect.row - rect.height;
  return right <= 0 && below <= 0
    ? rect
    : Object.freeze({
        ...rect,
        width: rect.width + Math.max(0, right),
        height: rect.height + Math.max(0, below),
      });
}
