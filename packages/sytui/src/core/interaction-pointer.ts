import {
  admitInteractionInput,
  registerPointerCancellation,
  type InteractionAdmission,
} from "./interaction-admission-private.ts";
import { DEEP_FROZEN, replacementValidations } from "./interaction-prepared-private.ts";
import type {
  EventDispatchResult,
  EventDispatcher,
  InteractionInput,
  InteractionTarget,
} from "./interaction-events.ts";
import {
  decimalId,
  errorRecord,
  type InteractionResult,
  type InteractionError,
  MAX_INTERACTION_TARGETS,
  type NodeId,
  type PointerButton,
} from "./interaction-shared.ts";
import { overColumn } from "./pointer-column.ts";
import { positionIndex } from "../runtime/incremental-index.ts";
import { listEdit, patchedArray } from "../runtime/list-edit.ts";
import { success, failure } from "../runtime/result.ts";
import { compareOrdinal } from "../runtime/text.ts";

export type VisualLayer = "chrome" | "content" | "modal" | "popover" | "system";

const LAYER_RANK: Readonly<Record<VisualLayer, number>> = Object.freeze({
  content: 0,
  chrome: 1,
  popover: 2,
  modal: 3,
  system: 4,
});

export interface InteractionRect {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

interface RoundedHitMask {
  readonly bounds: InteractionRect;
  readonly shapeGeneration: string;
  readonly data: readonly number[];
}

export interface HitRegion {
  readonly targetId: NodeId;
  readonly ownerId: NodeId;
  readonly rect: InteractionRect;
  readonly clipRect?: InteractionRect | null;
  readonly ownerSpan?: InteractionRect | null;
  /**
   * The rectangles an inline element on several lines covers, relative to `rect`, which spans them
   * all. A point between them is outside the region.
   */
  readonly parts?: readonly InteractionRect[];
  readonly scrollOffset?: Readonly<{ readonly column: number; readonly row: number }>;
  readonly layer: VisualLayer;
  readonly paintOrder: number;
  readonly visible: boolean;
  readonly pointerEvents: "auto" | "none";
  readonly disabled?: boolean;
  readonly roundedMask?: RoundedHitMask | null;
}

/** The placements a hit region takes its rectangles from, by their names in the native message. */
export interface HitPlace {
  readonly placement: string;
  readonly owner: string | null;
}

/** Where a hit region is, which a scroll changes, as opposed to what it is. */
export type HitBox = Pick<HitRegion, "rect" | "clipRect" | "ownerSpan" | "parts" | "visible">;

/** Where the placements of one commit stand. Another commit, were it only a scroll, has another. */
export interface HitPlaces {
  /** The names of the placements of which something shows. */
  readonly inView: readonly string[];
  boxOf(place: HitPlace): HitBox;
}

/** A hit region without its rectangles: they are those of `place` in the places of the commit. */
export interface PlacedHitRegion extends Omit<HitRegion, keyof HitBox | "scrollOffset"> {
  readonly place: HitPlace;
}

export type HitRegionRecord = HitRegion | PlacedHitRegion;

export interface HitTestResult {
  readonly targetId: NodeId;
  readonly ownerId: NodeId;
  readonly column: number;
  readonly row: number;
  readonly visibleRect: InteractionRect;
  readonly layer: VisualLayer;
}

export type HitTestResolver = (
  input: Extract<InteractionInput, { readonly kind: "pointer" | "wheel" }>,
) => InteractionResult<HitTestResult | null> | undefined;

function quantizeInteractionRect(rect: InteractionRect): InteractionResult<InteractionRect> {
  if (
    !Number.isInteger(rect.column) ||
    !Number.isInteger(rect.row) ||
    !Number.isInteger(rect.width) ||
    !Number.isInteger(rect.height) ||
    rect.width < 0 ||
    rect.height < 0
  ) {
    return failure(
      errorRecord(
        "interaction-hit-test-invalid",
        "interaction.rect",
        ["finite integer coordinates and non-negative dimensions"],
        [JSON.stringify(rect)],
        "quantize layout geometry before registering hit regions",
      ),
    );
  }
  return success(Object.freeze({ ...rect }));
}

function quantizeRoundedHitMask(mask: RoundedHitMask): InteractionResult<RoundedHitMask> {
  const bounds = quantizeInteractionRect(mask.bounds);
  if (!bounds.ok) return bounds;
  if (!/^[1-9][0-9]*$/u.test(mask.shapeGeneration)) {
    return failure(
      errorRecord(
        "interaction-hit-test-invalid",
        "interaction.rounded-mask",
        ["a positive shape generation"],
        [mask.shapeGeneration],
        "preserve the native rounded-visibility generation",
      ),
    );
  }
  const pixels = bounds.value.width * bounds.value.height;
  if (!Number.isSafeInteger(pixels) || mask.data.length !== pixels) {
    return failure(
      errorRecord(
        "interaction-hit-test-invalid",
        "interaction.rounded-mask",
        ["mask data matching its bounded area"],
        [String(mask.data.length), String(pixels)],
        "preserve the complete native rounded-visibility mask",
      ),
    );
  }
  if (mask.data.some((coverage) => coverage !== 0 && coverage !== 255)) {
    return failure(
      errorRecord(
        "interaction-hit-test-invalid",
        "interaction.rounded-mask",
        ["binary mask coverage"],
        ["non-binary coverage"],
        "send only zero or full retained coverage bytes",
      ),
    );
  }
  return success(
    Object.freeze({
      bounds: bounds.value,
      shapeGeneration: mask.shapeGeneration,
      data: Object.freeze([...mask.data]),
    }),
  );
}

function roundedMaskContains(mask: RoundedHitMask, column: number, row: number): boolean {
  const x = column - mask.bounds.column;
  const y = row - mask.bounds.row;
  if (x < 0 || y < 0 || x >= mask.bounds.width || y >= mask.bounds.height) return false;
  return mask.data[y * mask.bounds.width + x] !== 0;
}

function translateRect(
  rect: InteractionRect,
  offset: Readonly<{ readonly column: number; readonly row: number }>,
): InteractionRect {
  return {
    column: rect.column - offset.column,
    row: rect.row - offset.row,
    width: rect.width,
    height: rect.height,
  };
}

function intersectRect(left: InteractionRect, right: InteractionRect): InteractionRect {
  const column = Math.max(left.column, right.column);
  const row = Math.max(left.row, right.row);
  const rightColumn = Math.min(left.column + left.width, right.column + right.width);
  const bottomRow = Math.min(left.row + left.height, right.row + right.height);
  return {
    column,
    row,
    width: Math.max(0, rightColumn - column),
    height: Math.max(0, bottomRow - row),
  };
}

function contains(rect: InteractionRect, column: number, row: number): boolean {
  return (
    column >= rect.column &&
    row >= rect.row &&
    column < rect.column + rect.width &&
    row < rect.row + rect.height
  );
}

function visibleRegionRect(region: HitRegion): InteractionRect {
  let rect =
    region.scrollOffset === undefined
      ? region.rect
      : translateRect(region.rect, region.scrollOffset);
  if (region.clipRect !== null && region.clipRect !== undefined) {
    rect = intersectRect(rect, region.clipRect);
  }
  if (region.ownerSpan !== null && region.ownerSpan !== undefined) {
    rect = intersectRect(rect, region.ownerSpan);
  }
  return rect;
}

/** Whether a point in the rectangle of `region` is on one of its parts, when it has any. */
function onParts(region: HitRegion, column: number, row: number): boolean {
  if (region.parts === undefined) return true;
  const { rect, scrollOffset } = region;
  const left = column - rect.column + (scrollOffset?.column ?? 0);
  const top = row - rect.row + (scrollOffset?.row ?? 0);
  return region.parts.some((part) => contains(part, left, top));
}

function quantizeParts(
  parts: readonly InteractionRect[],
): InteractionResult<readonly InteractionRect[]> {
  const checked: InteractionRect[] = [];
  for (const part of parts) {
    const rect = quantizeInteractionRect(part);
    if (!rect.ok) return rect;
    checked.push(rect.value);
  }
  return success(Object.freeze(checked));
}

function isHigherHit(
  candidate: { readonly region: HitRegion; readonly visibleRect: InteractionRect },
  current: { readonly region: HitRegion; readonly visibleRect: InteractionRect },
): boolean {
  const layer = LAYER_RANK[candidate.region.layer] - LAYER_RANK[current.region.layer];
  if (layer !== 0) return layer > 0;
  const order = candidate.region.paintOrder - current.region.paintOrder;
  if (order !== 0) return order > 0;
  return (
    compareOrdinal(decimalId(candidate.region.targetId), decimalId(current.region.targetId)) > 0
  );
}

/** Deeply frozen region -> its validated copy. A region is valid on its own, whatever the tester. */
const PREPARED_REGIONS = new WeakMap<HitRegionRecord, HitRegionRecord>();

function checkHitRegion(region: HitRegionRecord): InteractionResult<HitRegionRecord> {
  replacementValidations.hitRegions += 1;
  if (region.targetId < 0n || region.ownerId < 0n) {
    return failure(
      errorRecord(
        "interaction-hit-test-invalid",
        "interaction.hit-map.replace",
        ["non-negative target and owner IDs"],
        [decimalId(region.targetId), decimalId(region.ownerId)],
        "derive hit ownership from admitted semantic nodes",
      ),
    );
  }
  const roundedMask =
    region.roundedMask === undefined || region.roundedMask === null
      ? null
      : quantizeRoundedHitMask(region.roundedMask);
  if (roundedMask !== null && !roundedMask.ok) return roundedMask;
  if (!Number.isSafeInteger(region.paintOrder) || region.paintOrder < 0) {
    return failure(
      errorRecord(
        "interaction-hit-test-invalid",
        "interaction.hit-map.replace",
        ["a non-negative safe integer paint order"],
        [String(region.paintOrder)],
        "use final paint traversal order instead of arbitrary z-index",
      ),
    );
  }
  const checked = { roundedMask: roundedMask === null ? null : roundedMask.value };
  if ("place" in region) return success(Object.freeze({ ...region, ...checked }));
  const box = checkHitBox(region);
  return box.ok ? success(Object.freeze({ ...region, ...box.value, ...checked })) : box;
}

/** The rectangles of a region that brings its own, checked. */
function checkHitBox(region: HitRegion): InteractionResult<Omit<HitBox, "visible">> {
  const rect = quantizeInteractionRect(region.rect);
  if (!rect.ok) return rect;
  const clip =
    region.clipRect === undefined || region.clipRect === null
      ? null
      : quantizeInteractionRect(region.clipRect);
  if (clip !== null && !clip.ok) return clip;
  const ownerSpan =
    region.ownerSpan === undefined || region.ownerSpan === null
      ? null
      : quantizeInteractionRect(region.ownerSpan);
  if (ownerSpan !== null && !ownerSpan.ok) return ownerSpan;
  const parts = region.parts === undefined ? undefined : quantizeParts(region.parts);
  if (parts !== undefined && !parts.ok) return parts;
  if (
    region.scrollOffset !== undefined &&
    (!Number.isInteger(region.scrollOffset.column) || !Number.isInteger(region.scrollOffset.row))
  ) {
    return failure(
      errorRecord(
        "interaction-hit-test-invalid",
        "interaction.hit-map.replace",
        ["finite integer scroll offsets"],
        [JSON.stringify(region.scrollOffset)],
        "provide final quantized scroll offsets",
      ),
    );
  }
  return success(
    Object.freeze({
      rect: rect.value,
      clipRect: clip === null ? null : clip.value,
      ownerSpan: ownerSpan === null ? null : ownerSpan.value,
      ...(parts === undefined ? {} : { parts: parts.value }),
      ...(region.scrollOffset === undefined
        ? {}
        : { scrollOffset: Object.freeze({ ...region.scrollOffset }) }),
    }),
  );
}

const regionsByPlacement = positionIndex(
  (regions: readonly HitRegionRecord[], position) => {
    const region = regions[position];
    return region !== undefined && "place" in region ? region : undefined;
  },
  ({ place }) => place.placement,
  true,
);

const NO_PLACES: HitPlaces = Object.freeze({
  inView: [],
  boxOf: () => {
    throw new Error("A hit region names a place of a commit that was not given");
  },
});

export class HitTester {
  #regions: readonly HitRegionRecord[] = [];
  #places = NO_PLACES;
  readonly #maxRegions: number;
  /** The deeply frozen array the regions were last replaced with. */
  #source: readonly HitRegionRecord[] | null = null;

  constructor(options: Readonly<{ readonly maxRegions?: number }> = {}) {
    this.#maxRegions = Math.min(
      MAX_INTERACTION_TARGETS,
      Math.max(1, Math.floor(options.maxRegions ?? MAX_INTERACTION_TARGETS)),
    );
  }

  get limits(): Readonly<{ readonly maxRegions: number }> {
    return Object.freeze({ maxRegions: this.#maxRegions });
  }

  /** Another tester of the same regions, to be given those of a commit that may come next. */
  candidate(): HitTester {
    const next = new HitTester({ maxRegions: this.#maxRegions });
    next.#regions = this.#regions;
    next.#source = this.#source;
    next.#places = this.#places;
    return next;
  }

  /**
   * Takes the regions of a commit and its `places`, which say where they are. After a commit that
   * only scrolled the regions are the same array, and the places alone change.
   */
  replace(
    regions: readonly HitRegionRecord[],
    places: HitPlaces = NO_PLACES,
  ): InteractionResult<boolean> {
    if (regions === this.#source) {
      this.#places = places;
      return success(true);
    }
    if (regions.length > this.#maxRegions) {
      return failure(
        errorRecord(
          "interaction-limit-exceeded",
          "interaction.hit-map.replace",
          [`at most ${this.#maxRegions} hit regions`],
          [String(regions.length)],
          "virtualize or split the hit map before replacing it",
        ),
      );
    }
    const frozen = DEEP_FROZEN.has(regions);
    // A frozen array that differs in a few regions from the last one keeps the checked form of the
    // rest, so only the new ones are checked.
    const edit = frozen && this.#source !== null ? listEdit(regions, this.#source) : undefined;
    const checked: HitRegionRecord[] = [];
    for (const region of edit?.fresh.flatMap((position) => regions[position] ?? []) ?? regions) {
      let known = PREPARED_REGIONS.get(region);
      if (known === undefined) {
        const fresh = checkHitRegion(region);
        if (!fresh.ok) return fresh;
        known = fresh.value;
        if (DEEP_FROZEN.has(region)) PREPARED_REGIONS.set(region, known);
      }
      checked.push(known);
    }
    this.#regions = edit === undefined ? checked : patchedArray(this.#regions, edit, checked);
    this.#source = frozen ? regions : null;
    this.#places = places;
    return success(true);
  }

  /** The regions of which something may show, each with where it is. */
  *#shown(): Generator<HitRegion> {
    const placed = regionsByPlacement(this.#regions);
    // Only where each region has a placement of its own do the placements in view name them all.
    if (placed.size === this.#regions.length) {
      for (const name of this.#places.inView) {
        const region = placed.get(name);
        if (region !== undefined) yield { ...region, ...this.#places.boxOf(region.place) };
      }
      return;
    }
    for (const region of this.#regions) {
      yield "place" in region ? { ...region, ...this.#places.boxOf(region.place) } : region;
    }
  }

  hitTest(column: number, row: number): InteractionResult<HitTestResult | null> {
    if (!Number.isInteger(column) || !Number.isInteger(row) || column < 0 || row < 0) {
      return failure(
        errorRecord(
          "interaction-hit-test-invalid",
          "interaction.hit-test",
          ["non-negative integer cell coordinates"],
          [String(column), String(row)],
          "send final quantized terminal cell coordinates",
        ),
      );
    }
    let selected: { readonly region: HitRegion; readonly visibleRect: InteractionRect } | undefined;
    for (const region of this.#shown()) {
      if (!region.visible || region.pointerEvents === "none" || region.disabled === true) continue;
      const visibleRect = visibleRegionRect(region);
      if (visibleRect.width > 0 && visibleRect.height > 0 && contains(visibleRect, column, row)) {
        if (!onParts(region, column, row)) continue;
        if (
          region.roundedMask !== null &&
          region.roundedMask !== undefined &&
          !roundedMaskContains(region.roundedMask, column, row)
        ) {
          continue;
        }
        const candidate = { region, visibleRect };
        if (selected === undefined || isHigherHit(candidate, selected)) selected = candidate;
      }
    }
    return success(
      selected === undefined
        ? null
        : Object.freeze({
            targetId: selected.region.targetId,
            ownerId: selected.region.ownerId,
            column,
            row,
            visibleRect: Object.freeze(selected.visibleRect),
            layer: selected.region.layer,
          }),
    );
  }

  /** Whether a target has a visible, non-empty pointer region in this frame. */
  isCaptureEligible(targetId: NodeId): boolean {
    for (const region of this.#shown()) {
      if (region.targetId === targetId && takesPointer(region)) return true;
    }
    return false;
  }
}

/** Whether a pointer can be on `region` somewhere. */
function takesPointer(region: HitRegion): boolean {
  if (!region.visible || region.pointerEvents === "none" || region.disabled === true) return false;
  const visibleRect = visibleRegionRect(region);
  return (
    visibleRect.width > 0 &&
    visibleRect.height > 0 &&
    visibleRect.column + visibleRect.width > 0 &&
    visibleRect.row + visibleRect.height > 0 &&
    (region.roundedMask === null ||
      region.roundedMask === undefined ||
      region.roundedMask.data.some((coverage) => coverage !== 0))
  );
}

export interface PointerOutcome {
  readonly targetId: NodeId | null;
  readonly ownerId: NodeId | null;
  readonly activated: boolean;
  readonly cancelled: boolean;
  readonly captured: boolean;
  readonly event: EventDispatchResult | null;
}

interface PointerState {
  readonly pressedTargetId: NodeId;
  readonly pressedOwnerId: NodeId;
  readonly button: PointerButton;
  capturedTargetId: NodeId | null;
}

export class PointerRouter {
  readonly #hitTester: HitTester;
  readonly #dispatcher: EventDispatcher;
  readonly #isTargetAllowed: (targetId: NodeId, ownerId: NodeId) => boolean;
  readonly #resolveHitTest: HitTestResolver | undefined;
  readonly #isCaptureEligible: ((targetId: NodeId) => boolean | undefined) | undefined;
  readonly #pointers = new Map<number, PointerState>();

  constructor(
    hitTester: HitTester,
    dispatcher: EventDispatcher,
    options: Readonly<{
      readonly isTargetAllowed?: (targetId: NodeId, ownerId: NodeId) => boolean;
      readonly resolveHitTest?: HitTestResolver;
      readonly isCaptureEligible?: (targetId: NodeId) => boolean | undefined;
    }> = {},
  ) {
    this.#hitTester = hitTester;
    this.#dispatcher = dispatcher;
    this.#isTargetAllowed = options.isTargetAllowed ?? (() => true);
    this.#resolveHitTest = options.resolveHitTest;
    this.#isCaptureEligible = options.isCaptureEligible;
    registerPointerCancellation(this, (pointerId, admission) =>
      this.cancelAdmitted(pointerId, admission),
    );
  }

  private hitTest(
    input: Extract<InteractionInput, { readonly kind: "pointer" | "wheel" }>,
  ): InteractionResult<HitTestResult | null> {
    return this.#resolveHitTest?.(input) ?? this.#hitTester.hitTest(overColumn(input), input.row);
  }

  press(
    input: Extract<InteractionInput, { readonly kind: "pointer" }>,
  ): InteractionResult<PointerOutcome> {
    if (input.phase !== "press") return failure(this.pointerError("press", input.phase));
    if (!validPointerId(input.pointerId) || this.#pointers.has(input.pointerId)) {
      return failure(this.pointerError("press", String(input.pointerId)));
    }
    const hit = this.hitTest(input);
    if (!hit.ok) return hit;
    const hitValue = this.allowedHit(hit.value);
    if (
      hitValue === null ||
      !pointerTargetEnabled(this.#dispatcher.getTarget(hitValue.targetId)) ||
      !pointerTargetEnabled(this.#dispatcher.getTarget(hitValue.ownerId))
    ) {
      return success(this.emptyPointerOutcome(false));
    }
    this.#pointers.set(input.pointerId, {
      pressedTargetId: hitValue.targetId,
      pressedOwnerId: hitValue.ownerId,
      button: input.button,
      capturedTargetId: null,
    });
    const event = this.#dispatcher.dispatch(hitValue.targetId, input);
    if (!event.ok) {
      this.#pointers.delete(input.pointerId);
      return event;
    }
    return success(
      Object.freeze({
        targetId: hitValue.targetId,
        ownerId: hitValue.ownerId,
        activated: false,
        cancelled: false,
        captured: false,
        event: event.value,
      }),
    );
  }

  release(
    input: Extract<InteractionInput, { readonly kind: "pointer" }>,
  ): InteractionResult<PointerOutcome> {
    if (input.phase !== "release") return failure(this.pointerError("release", input.phase));
    if (!validPointerId(input.pointerId)) {
      return failure(this.pointerError("release", String(input.pointerId)));
    }
    const state = this.#pointers.get(input.pointerId);
    if (state === undefined) return success(this.emptyPointerOutcome(true));
    this.#pointers.delete(input.pointerId);
    const hit = this.hitTest(input);
    if (!hit.ok) return hit;
    const hitValue = this.allowedHit(hit.value);
    if (
      state.capturedTargetId !== null &&
      !this.#isTargetAllowed(state.capturedTargetId, state.pressedOwnerId)
    ) {
      return success(this.emptyPointerOutcome(true));
    }
    const targetId = state.capturedTargetId ?? hitValue?.targetId ?? null;
    if (
      state.capturedTargetId === null &&
      (hitValue === null ||
        !pointerTargetEnabled(this.#dispatcher.getTarget(hitValue.targetId)) ||
        !pointerTargetEnabled(this.#dispatcher.getTarget(hitValue.ownerId)))
    ) {
      return success(this.emptyPointerOutcome(true));
    }
    const ownerId =
      state.capturedTargetId === null ? (hitValue?.ownerId ?? null) : state.pressedOwnerId;
    const activated =
      state.capturedTargetId === null &&
      ownerId === state.pressedOwnerId &&
      input.button === state.button &&
      hitValue !== null;
    if (targetId === null)
      return success(Object.freeze({ ...this.emptyPointerOutcome(true), cancelled: !activated }));
    const event = this.#dispatcher.dispatch(targetId, input);
    if (!event.ok) return event;
    return success(
      Object.freeze({
        targetId,
        ownerId,
        activated,
        cancelled: !activated,
        captured: state.capturedTargetId !== null,
        event: event.value,
      }),
    );
  }

  move(
    input: Extract<InteractionInput, { readonly kind: "pointer" }>,
  ): InteractionResult<PointerOutcome> {
    if (input.phase !== "move") return failure(this.pointerError("move", input.phase));
    if (!validPointerId(input.pointerId)) {
      return failure(this.pointerError("move", String(input.pointerId)));
    }
    const state = this.#pointers.get(input.pointerId);
    const hit = this.hitTest(input);
    if (!hit.ok) return hit;
    const hitValue = this.allowedHit(hit.value);
    if (
      state?.capturedTargetId !== null &&
      state?.capturedTargetId !== undefined &&
      !this.#isTargetAllowed(state.capturedTargetId, state.pressedOwnerId)
    ) {
      return success(this.emptyPointerOutcome(false));
    }
    const targetId = state?.capturedTargetId ?? hitValue?.targetId ?? null;
    if (
      (state === undefined || state.capturedTargetId === null) &&
      (hitValue === null ||
        !pointerTargetEnabled(this.#dispatcher.getTarget(hitValue.targetId)) ||
        !pointerTargetEnabled(this.#dispatcher.getTarget(hitValue.ownerId)))
    ) {
      return success(this.emptyPointerOutcome(false));
    }
    if (targetId === null) return success(this.emptyPointerOutcome(false));
    const ownerId =
      state?.capturedTargetId === null || state === undefined
        ? (hitValue?.ownerId ?? null)
        : state.pressedOwnerId;
    const event = this.#dispatcher.dispatch(targetId, input);
    if (!event.ok) return event;
    return success(
      Object.freeze({
        targetId,
        ownerId,
        activated: false,
        cancelled: false,
        captured: state?.capturedTargetId !== null && state !== undefined,
        event: event.value,
      }),
    );
  }

  capture(pointerId: number, targetId: NodeId): InteractionResult<boolean> {
    const state = validPointerId(pointerId) ? this.#pointers.get(pointerId) : undefined;
    if (
      state === undefined ||
      !pointerTargetEnabled(this.#dispatcher.getTarget(targetId)) ||
      !(this.#isCaptureEligible?.(targetId) ?? this.#hitTester.isCaptureEligible(targetId)) ||
      !this.#isTargetAllowed(targetId, state.pressedOwnerId)
    ) {
      return failure(this.pointerError("capture", "missing pointer or target"));
    }
    state.capturedTargetId = targetId;
    return success(true);
  }

  releaseCapture(pointerId: number): InteractionResult<boolean> {
    const state = validPointerId(pointerId) ? this.#pointers.get(pointerId) : undefined;
    if (state === undefined)
      return failure(this.pointerError("release-capture", "missing pointer"));
    state.capturedTargetId = null;
    return success(true);
  }

  isCaptured(pointerId: number): boolean {
    const state = this.#pointers.get(pointerId);
    return state !== undefined && state.capturedTargetId !== null;
  }

  cancel(pointerId: number): InteractionResult<PointerOutcome> {
    return this.cancelAdmitted(pointerId);
  }

  private cancelAdmitted(
    pointerId: number,
    admission?: InteractionAdmission,
  ): InteractionResult<PointerOutcome> {
    if (!validPointerId(pointerId)) return failure(this.pointerError("cancel", String(pointerId)));
    const state = this.#pointers.get(pointerId);
    if (state === undefined) return success(this.emptyPointerOutcome(true));
    this.#pointers.delete(pointerId);
    const targetId = state.capturedTargetId ?? state.pressedTargetId;
    if (this.#dispatcher.getTarget(targetId) === undefined) {
      return success(this.emptyPointerOutcome(true));
    }
    const event = this.#dispatcher.dispatch(
      targetId,
      admitInteractionInput(
        {
          kind: "pointer",
          pointerId,
          phase: "cancel",
          column: 0,
          row: 0,
          gesture: "activate",
          button: state.button,
        },
        admission,
      ),
    );
    if (!event.ok) return event;
    return success(
      Object.freeze({
        targetId,
        ownerId: state.pressedOwnerId,
        activated: false,
        cancelled: true,
        captured: state.capturedTargetId !== null,
        event: event.value,
      }),
    );
  }

  wheel(
    input: Extract<InteractionInput, { readonly kind: "wheel" }>,
  ): InteractionResult<PointerOutcome> {
    if (!validPointerId(input.pointerId)) {
      return failure(this.pointerError("wheel", String(input.pointerId)));
    }
    const hit = this.hitTest(input);
    if (!hit.ok) return hit;
    const hitValue = this.allowedHit(hit.value);
    if (
      hitValue === null ||
      !pointerTargetEnabled(this.#dispatcher.getTarget(hitValue.targetId)) ||
      !pointerTargetEnabled(this.#dispatcher.getTarget(hitValue.ownerId))
    ) {
      return success(this.emptyPointerOutcome(false));
    }
    const event = this.#dispatcher.dispatch(hitValue.targetId, input);
    if (!event.ok) return event;
    return success(
      Object.freeze({
        targetId: hitValue.targetId,
        ownerId: hitValue.ownerId,
        activated: false,
        cancelled: false,
        captured: false,
        event: event.value,
      }),
    );
  }

  private emptyPointerOutcome(cancelled: boolean): PointerOutcome {
    return Object.freeze({
      targetId: null,
      ownerId: null,
      activated: false,
      cancelled,
      captured: false,
      event: null,
    });
  }

  private allowedHit(hit: HitTestResult | null): HitTestResult | null {
    return hit !== null && this.#isTargetAllowed(hit.targetId, hit.ownerId) ? hit : null;
  }

  private pointerError(operation: string, value: string): InteractionError {
    return errorRecord(
      "interaction-pointer-invalid",
      `interaction.pointer.${operation}`,
      ["a valid pointer lifecycle transition"],
      [value],
      "press a visible target before capture, release, or cancel",
    );
  }
}

function validPointerId(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function pointerTargetEnabled(target: InteractionTarget | undefined): boolean {
  return (
    target !== undefined && target.visible && target.pointerEvents === "auto" && !target.disabled
  );
}
