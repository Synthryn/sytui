import { patchStep, type PositionShift } from "../runtime/array-patch.ts";
import { carried, merged, type ListEdit } from "../runtime/list-edit.ts";
import { framesChanged } from "./commit-places.ts";
import type { GeometryFrames } from "./geometry-frames.ts";
import type { NativeGeometryPlacement } from "./native-geometry-model.ts";
import {
  hasArea,
  isOffScreen,
  revealsClipped,
  type ScreenSize,
} from "./native-interaction-reveal.ts";
import { PlacementItems, placedByNode, portsByFrame } from "./placement-items.ts";
import type { PlacementList } from "./placement-list.ts";

/** Two commits and what came and went between them. */
interface Step {
  readonly before: PlacementList;
  readonly after: PlacementList;
  /** What moved inside its frame is not named. */
  readonly edit: ListEdit;
}

/**
 * The nodes whose placements came, went, show differently, or without showing crossed the edge of
 * the screen or got room or lost it. That is all the projection of targets reads of them, while
 * the scroll owners they are revealed through stay. `undefined` when a placement moved in the tree,
 * or started or stopped revealing what it clips.
 *
 * What a scroll box reveals can be focused in view and out of it, so whatever moves in one that
 * reveals in both commits changes nothing: a scroll costs its frames and not what they hold.
 */
export function changedVisibility(
  step: Step,
  screen: ScreenSize | undefined,
): readonly string[] | undefined {
  const { before, after, edit } = step;
  const replaced = new Map(
    edit.gone.flatMap((position) => {
      const placement = before.at(position);
      return placement === undefined ? [] : [[placement.node, placement] as const];
    }),
  );
  const nodes: string[] = [];
  for (const position of edit.fresh) {
    const now = after.at(position);
    if (now === undefined) return undefined;
    const was = replaced.get(now.node);
    replaced.delete(now.node);
    if (was !== undefined) {
      if (was.owner !== now.owner || revealsClipped(was) !== revealsClipped(now)) return undefined;
      if (showsAlike(was, now, screen)) continue;
    }
    nodes.push(now.node);
  }
  const moved = movedOutsideReveals(step);
  const stood = carried(moved, edit.fresh, edit.gone);
  for (const [at, position] of moved.entries()) {
    const [was, now] = [before.at(stood[at] ?? -1), after.at(position)];
    if (was === undefined || now === undefined) continue;
    if (revealsClipped(was) !== revealsClipped(now)) return undefined;
    if (!showsAlike(was, now, screen)) nodes.push(now.node);
  }
  return [...nodes, ...replaced.keys()];
}

/**
 * Whether both show, or neither does and they are alike in having room and in being on the screen
 * or beside it.
 */
const showsAlike = (
  before: NativeGeometryPlacement,
  after: NativeGeometryPlacement,
  screen: ScreenSize | undefined,
): boolean =>
  before.visible === after.visible &&
  (after.visible ||
    (hasArea(before.rect) === hasArea(after.rect) &&
      (screen === undefined ||
        isOffScreen(before.rect, screen) === isOffScreen(after.rect, screen))));

/**
 * The positions in the later list of the placements that both commits hold and that moved, by their
 * own move or by that of a frame around them, other than those a scroll box reveals in both.
 */
function movedOutsideReveals(step: Step): readonly number[] {
  const { after, before, edit } = step;
  const frames = new MovedFrames(step);
  const fresh = new Set(edit.fresh);
  const positions: number[] = [];
  if (frames.moveUnrevealed()) {
    for (let position = 0; position < after.length; position += 1) {
      const frame = after.items.frameAt(position);
      if (frames.moved(frame) && !frames.revealed(frame) && !fresh.has(position)) {
        positions.push(position);
      }
    }
  }
  const own = new Set<number>();
  for (const { list, run } of ownMoves(before.items, after.items)) {
    for (let at = run.start; at < run.start + run.count; at += 1) {
      const node = frames.revealed(list.frameAt(at)) ? undefined : list.identityAt(at)?.node;
      const position = node === undefined ? undefined : placedByNode(after.items).positionOf(node);
      if (position !== undefined && !fresh.has(position)) own.add(position);
    }
  }
  return merged(
    positions,
    [...own].toSorted((a, b) => a - b),
  );
}

/** The runs that recorded steps from `before` to `after` moved, each with the list it is of. */
function ownMoves(
  before: PlacementItems,
  after: PlacementItems,
): readonly { readonly list: PlacementItems; readonly run: PositionShift }[] {
  const moves: { list: PlacementItems; run: PositionShift }[] = [];
  // Without recorded steps the lists were compared, and each moved placement is named as replaced.
  for (let list = after; list !== before;) {
    const patch = patchStep(list);
    if (!(patch?.base instanceof PlacementItems)) return [];
    for (const run of patch.shifts) moves.push({ list, run });
    list = patch.base;
  }
  return moves;
}

/** Which frames moved between two commits, and in which everything can be revealed in both. */
class MovedFrames {
  readonly #step: Step;
  readonly #before: GeometryFrames;
  readonly #after: GeometryFrames;
  readonly #moved = new Map<number, boolean>();
  readonly #revealed = new Map<number, boolean>();

  constructor(step: Step) {
    this.#step = step;
    this.#before = step.before.places.frames;
    this.#after = step.after.places.frames;
  }

  /**
   * Whether a frame moved whose content no scroll box reveals. What reveals a frame reveals all in
   * it, so only the frames that are not what they were are asked, and not those they carry.
   */
  moveUnrevealed(): boolean {
    return framesChanged(this.#before, this.#after).some((frame) => !this.revealed(frame));
  }

  /** Whether `frame` or one around it is not where it was. */
  moved(frame: number): boolean {
    return this.#upwards(
      frame,
      this.#moved,
      (number) => this.#before.frame(number) !== this.#after.frame(number),
    );
  }

  /** Whether what is clipped in `frame` is revealed by a scroll box around it, then and now. */
  revealed(frame: number): boolean {
    return this.#upwards(frame, this.#revealed, (number) => this.#reveals(number));
  }

  /** Whether `holds` for `frame` or one around it. */
  #upwards(frame: number, known: Map<number, boolean>, holds: (frame: number) => boolean): boolean {
    const answer = known.get(frame);
    if (answer !== undefined) return answer;
    const around = this.#after.frame(frame)?.parent ?? frame;
    const result = holds(frame) || (around !== frame && this.#upwards(around, known, holds));
    known.set(frame, result);
    return result;
  }

  #reveals(frame: number): boolean {
    const { before, after, edit } = this.#step;
    const position = portsByFrame(after.items).get(frame);
    const now = position === undefined ? undefined : after.at(position);
    if (position === undefined || now === undefined || !revealsClipped(now)) return false;
    const stood = edit.fresh.includes(position)
      ? edit.gone.find((at) => before.identityAt(at)?.node === now.node)
      : carried([position], edit.fresh, edit.gone)[0];
    const was = stood === undefined ? undefined : before.at(stood);
    return was !== undefined && revealsClipped(was);
  }
}
