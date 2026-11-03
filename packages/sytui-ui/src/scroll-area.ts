import type { CatalogueComponent } from "./component-types.ts";
import {
  ScrollArea as NativeScrollArea,
  type UIActionBinding,
  type UICommonProps,
  type UIElement,
  type UILayoutStyle,
  type UISemantics,
  type UIStyle,
} from "@sytui/jsx";
import type {
  VirtualizationController,
  VirtualizationMeasuredCommit,
  VirtualizationMeasuredTarget,
} from "@sytui/controllers";
import { createActionBinding } from "./actions.ts";
import { disableBindings, fraction } from "./component-helpers.ts";

/** Scene scroll coordinates use the contract's bounded cell dimension. */
export const MAX_SCROLL_OFFSET = 1_000_000;
/** Keep scrollbar arithmetic comfortably inside the terminal-cell contract. */
export const MAX_SCROLLBAR_TRACK = 32_768;

/** Presentation policy for a scrollbar indicator. */
export type ScrollBarVisibility = "always" | "auto" | "hidden" | "decorative";

export interface ScrollBarGeometry {
  readonly contentSize: number;
  readonly viewportSize: number;
  readonly trackSize: number;
  readonly thumbSize: number;
  readonly thumbStart: number;
  readonly maxThumbStart: number;
  readonly maxOffset: number;
  /** Whether the indicator occupies a visible cell track. */
  readonly visible: boolean;
  /** Whether pointer routes may change the logical scroll offset. */
  readonly interactive: boolean;
  readonly visibility: ScrollBarVisibility;
  /** Small viewports use a one-cell thumb and track clicks as a safe fallback. */
  readonly narrow: boolean;
}

export interface ScrollBarModel {
  readonly geometry: ScrollBarGeometry;
  readonly contentSize: number;
  readonly viewportSize: number;
  readonly offset: number;
  readonly maxOffset: number;
  readonly canScrollUp: boolean;
  readonly canScrollDown: boolean;
  readonly visibility: ScrollBarVisibility;
  /** Recompute extents while retaining the bounded logical offset. */
  readonly resize: (
    contentSize: number,
    viewportSize: number,
    trackSize?: number,
  ) => ScrollBarModel;
  readonly withVisibility: (visibility: ScrollBarVisibility) => ScrollBarModel;
  /** Return a new immutable model at a bounded logical offset. */
  readonly scrollTo: (offset: number) => ScrollBarModel;
  readonly scrollBy: (delta: number) => ScrollBarModel;
  readonly pageUp: () => ScrollBarModel;
  readonly pageDown: () => ScrollBarModel;
  readonly home: () => ScrollBarModel;
  readonly end: () => ScrollBarModel;
  /** Page toward the clicked track cell; clicking the thumb is a no-op. */
  readonly trackPage: (trackPosition: number) => ScrollBarModel;
  /** Move the thumb while preserving the pointer's grab offset. */
  readonly dragThumb: (trackPosition: number, grabOffset?: number) => ScrollBarModel;
  /** Return the grab offset when a track coordinate is inside the thumb. */
  readonly thumbGrabOffset: (trackPosition: number) => number | null;
}

export interface ScrollBarOptions {
  readonly contentSize: number;
  readonly viewportSize: number;
  readonly offset?: number;
  /** Defaults to viewportSize; callers can reserve a shorter visual track. */
  readonly trackSize?: number;
  readonly visibility?: ScrollBarVisibility;
}

/** Derive deterministic cell geometry without creating a mutable controller. */
export function createScrollBarGeometry(options: ScrollBarOptions): ScrollBarGeometry {
  const contentSize = boundedDimension(options.contentSize);
  const viewportSize = boundedDimension(options.viewportSize);
  const trackSize = boundedTrack(options.trackSize ?? viewportSize);
  const maxOffset = Math.max(0, contentSize - viewportSize);
  const visibility = normalizedVisibility(options.visibility);
  const visible =
    trackSize > 0 &&
    (visibility === "always" ||
      visibility === "decorative" ||
      (visibility === "auto" && maxOffset > 0));
  const interactive = visible && visibility !== "decorative";
  const narrow = trackSize > 0 && trackSize < 3;
  const thumbSize =
    trackSize === 0
      ? 0
      : maxOffset === 0
        ? trackSize
        : narrow
          ? 1
          : Math.max(1, Math.min(trackSize, Math.floor((trackSize * viewportSize) / contentSize)));
  const maxThumbStart = Math.max(0, trackSize - thumbSize);
  return Object.freeze({
    contentSize,
    viewportSize,
    trackSize,
    thumbSize,
    thumbStart: offsetToThumbStart(
      boundedScrollOffset(options.offset ?? 0, maxOffset),
      maxOffset,
      maxThumbStart,
    ),
    maxThumbStart,
    maxOffset,
    visible,
    interactive,
    visibility,
    narrow,
  });
}

/**
 * Build an immutable, bounded scrollbar state machine for keyboard and mouse
 * surfaces. It deliberately does not schedule renders: callers can replace
 * the model only when an action changes the logical offset, so pointer motion
 * over an idle thumb never causes redraw work.
 */
export function createScrollBarModel(options: ScrollBarOptions): ScrollBarModel {
  const contentSize = boundedDimension(options.contentSize);
  const viewportSize = boundedDimension(options.viewportSize);
  const trackSize = boundedTrack(options.trackSize ?? viewportSize);
  const maxOffset = Math.max(0, contentSize - viewportSize);
  const pageSize = Math.max(1, viewportSize);
  const visibility = normalizedVisibility(options.visibility);

  const geometryFor = (offset: number): ScrollBarGeometry => {
    return createScrollBarGeometry({
      contentSize,
      viewportSize,
      offset,
      trackSize,
      visibility,
    });
  };

  const create = (offset: number): ScrollBarModel => {
    const boundedOffset = boundedScrollOffset(offset, maxOffset);
    const geometry = geometryFor(boundedOffset);
    let model: ScrollBarModel;
    const transition = (nextOffset: number): ScrollBarModel =>
      boundedScrollOffset(nextOffset, maxOffset) === boundedOffset ? model : create(nextOffset);
    model = {
      geometry,
      contentSize,
      viewportSize,
      offset: boundedOffset,
      maxOffset,
      canScrollUp: boundedOffset > 0,
      canScrollDown: boundedOffset < maxOffset,
      visibility,
      resize: (nextContentSize, nextViewportSize, nextTrackSize = trackSize) =>
        createScrollBarModel({
          contentSize: nextContentSize,
          viewportSize: nextViewportSize,
          trackSize: nextTrackSize,
          offset: boundedOffset,
          visibility,
        }),
      withVisibility: (nextVisibility) =>
        createScrollBarModel({
          contentSize,
          viewportSize,
          trackSize,
          offset: boundedOffset,
          visibility: nextVisibility,
        }),
      scrollTo: (nextOffset) => transition(nextOffset),
      scrollBy: (delta) => transition(stepOffset(boundedOffset, delta, maxOffset)),
      pageUp: () => transition(boundedOffset - pageSize),
      pageDown: () => transition(boundedOffset + pageSize),
      home: () => transition(0),
      end: () => transition(maxOffset),
      trackPage: (trackPosition) =>
        !geometry.interactive ||
        geometry.trackSize === 0 ||
        (trackPosition >= geometry.thumbStart &&
          trackPosition < geometry.thumbStart + geometry.thumbSize)
          ? model
          : trackPosition < geometry.thumbStart
            ? transition(boundedOffset - pageSize)
            : transition(boundedOffset + pageSize),
      dragThumb: (trackPosition, grabOffset = 0) => {
        if (!geometry.interactive) return model;
        const boundedGrabOffset = Math.min(
          Math.max(0, Math.floor(grabOffset)),
          Math.max(0, geometry.thumbSize - 1),
        );
        const thumbStart = boundedTrackPosition(trackPosition) - boundedGrabOffset;
        return transition(thumbStartToOffset(thumbStart, geometry.maxThumbStart, maxOffset));
      },
      thumbGrabOffset: (trackPosition) => {
        if (
          !geometry.interactive ||
          trackPosition < geometry.thumbStart ||
          trackPosition >= geometry.thumbStart + geometry.thumbSize
        ) {
          return null;
        }
        return Math.floor(trackPosition) - geometry.thumbStart;
      },
    };
    return Object.freeze(model);
  };

  return create(options.offset ?? 0);
}

/**
 * Immutable pointer lifecycle state for a scrollbar thumb. The host owns
 * physical capture; this state only keeps the grab offset and scroll model in
 * sync while a captured route is active.
 */
export interface ScrollBarPointerState {
  readonly model: ScrollBarModel;
  readonly initialModel: ScrollBarModel;
  readonly pointerId: number | null;
  readonly grabOffset: number;
  readonly dragging: boolean;
  readonly press: (pointerId: number, trackPosition: number) => ScrollBarPointerState;
  readonly move: (pointerId: number, trackPosition: number) => ScrollBarPointerState;
  readonly release: (pointerId: number) => ScrollBarPointerState;
  readonly cancel: (pointerId?: number) => ScrollBarPointerState;
  readonly routeChange: () => ScrollBarPointerState;
  readonly unmount: () => ScrollBarPointerState;
  /** Resize/route changes invalidate the capture before using the new model. */
  readonly resize: (model: ScrollBarModel) => ScrollBarPointerState;
}

/** Create the small state machine used by thumb drag action handlers. */
export function createScrollBarPointerState(model: ScrollBarModel): ScrollBarPointerState {
  const create = (
    nextModel: ScrollBarModel,
    pointerId: number | null,
    grabOffset: number,
    initialModel: ScrollBarModel,
  ): ScrollBarPointerState => {
    const dragging = pointerId !== null;
    const state: ScrollBarPointerState = {
      model: nextModel,
      initialModel,
      pointerId,
      grabOffset: dragging ? grabOffset : 0,
      dragging,
      press: (nextPointerId, trackPosition) => {
        if (
          dragging ||
          !validPointerId(nextPointerId) ||
          nextModel.thumbGrabOffset(trackPosition) === null
        ) {
          return state;
        }
        return create(
          nextModel,
          nextPointerId,
          nextModel.thumbGrabOffset(trackPosition) ?? 0,
          nextModel,
        );
      },
      move: (nextPointerId, trackPosition) =>
        dragging && nextPointerId === pointerId
          ? create(
              nextModel.dragThumb(trackPosition, grabOffset),
              pointerId,
              grabOffset,
              initialModel,
            )
          : state,
      release: (nextPointerId) =>
        dragging && nextPointerId === pointerId ? create(nextModel, null, 0, nextModel) : state,
      cancel: (nextPointerId) =>
        nextPointerId === undefined || (dragging && nextPointerId === pointerId)
          ? create(state.initialModel, null, 0, state.initialModel)
          : state,
      routeChange: () => create(nextModel, null, 0, nextModel),
      unmount: () => create(nextModel, null, 0, nextModel),
      resize: (resizedModel) =>
        !dragging && resizedModel === nextModel
          ? state
          : create(resizedModel, null, 0, resizedModel),
    };
    return Object.freeze(state);
  };
  return create(model, null, 0, model);
}

/**
 * Calculates the bounded scroll origin that places an active composite row at
 * the top of its materialized window. Composite surfaces intentionally keep
 * the active row in the admitted window; this helper makes their physical
 * placement use the same clamped arithmetic for short and long sources.
 */
export function boundedCompositeActiveOffset(
  totalItems: number,
  start: number,
  end: number,
  activeIndex: number,
  rowHeight: number | ((index: number) => number),
  leadingRows = 0,
  revealWhenAllMaterialized = true,
): number {
  if (
    !Number.isSafeInteger(totalItems) ||
    totalItems <= 0 ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end <= start ||
    end > totalItems ||
    !Number.isSafeInteger(activeIndex) ||
    activeIndex < start ||
    activeIndex >= end
  ) {
    return 0;
  }
  if (!revealWhenAllMaterialized && start === 0 && end === totalItems) return 0;
  const prefix = boundedRows(leadingRows);
  let offset = prefix;
  if (typeof rowHeight === "number") {
    offset += (activeIndex - start) * boundedRows(rowHeight);
  } else {
    for (let index = start; index < activeIndex; index += 1) {
      offset += boundedRows(rowHeight(index));
      if (offset >= MAX_SCROLL_OFFSET) return MAX_SCROLL_OFFSET;
    }
  }
  return Number.isSafeInteger(offset)
    ? Math.min(MAX_SCROLL_OFFSET, Math.max(0, offset))
    : MAX_SCROLL_OFFSET;
}

export interface ScrollAreaProps extends UICommonProps {
  readonly label?: string;
  readonly offsetColumn?: number;
  readonly offsetRow?: number;
  /**
   * Opt-in stick-to-bottom, like a chat or log view: an area scrolled to its
   * end keeps following the end as content grows. Default false, as in a
   * browser: `offsetRow` (default 0) is always honoured, so a document that
   * starts empty and fills stays at the top.
   */
  readonly followEnd?: boolean;
  /** Optional bounded scroll state; the snapshot is projected into offsets. */
  readonly controller?: VirtualizationController;
  /**
   * Controller synchronized from Rust-applied geometry for this target.
   * Requires `id` to be its canonical unsigned decimal node id; invalid or
   * rejected geometry disables scrolling and exposes an accessible error.
   */
  readonly measuredScroll?: Readonly<{
    readonly controller: VirtualizationController;
    readonly commit: VirtualizationMeasuredCommit;
    readonly target: VirtualizationMeasuredTarget;
  }>;
  /** Optional immutable scrollbar state for paging, Home/End, and thumb drag. */
  readonly scrollbar?: ScrollBarModel | ScrollBarOptions;
  /** Command registered by the application for wheel and arrow scrolling. */
  readonly scrollCommandId?: string;
}

/** A focusable, wheel-aware scroll surface backed by an optional controller. */
export const ScrollArea: CatalogueComponent<ScrollAreaProps> = (
  props: ScrollAreaProps,
): UIElement => {
  const {
    children,
    label = "scroll area",
    offsetColumn = 0,
    offsetRow = 0,
    followEnd = false,
    controller,
    measuredScroll,
    scrollbar,
    scrollCommandId = "virtualization.scroll",
    bindings,
    ...rest
  } = props;
  const scrollbarModel = normalizeScrollBar(scrollbar);
  const scrollController = measuredScroll?.controller ?? controller;
  const measuredGeometryRejected = rejectMeasuredGeometry(measuredScroll, rest.id);
  const disabled = rest.style?.interaction?.disabled === true || measuredGeometryRejected;
  const controllerSnapshot =
    scrollController !== undefined && !controllerDisposed(scrollController)
      ? scrollController.snapshot
      : undefined;
  const row = controllerSnapshot?.offset ?? scrollbarModel?.offset ?? offsetRow;
  const routedBindings =
    bindings ??
    scrollBindings(
      scrollCommandId,
      label,
      scrollbarModel !== undefined || controllerSnapshot !== undefined,
      scrollbarModel !== undefined,
    );
  return NativeScrollArea(
    cleanProps({
      ...rest,
      children,
      offsetColumn: nonNegativeOffset(offsetColumn),
      offsetRow: nonNegativeOffset(row),
      followEnd,
      label,
      style: mergeInteraction(
        mergeLayout(rest.style, {
          direction: "column",
          width: rest.style?.layout?.width ?? fraction(1),
          overflow: "scroll",
        }),
        {
          disabled,
          focusable: rest.style?.interaction?.focusable ?? !disabled,
        },
      ),
      semantics: withRole(
        scrollSemantics(
          rest.semantics,
          measuredGeometryRejected,
          nonNegativeOffset(row),
          scrollbarModel,
          controllerSnapshot?.itemCount,
        ),
        "region",
        label,
      ),
      bindings: disabled ? disableBindings(routedBindings) : routedBindings,
    }),
  );
};

function scrollBindings(
  commandId: string,
  label: string,
  includePageRoutes: boolean,
  includeDragRoute: boolean,
): readonly UIActionBinding[] {
  return Object.freeze([
    createActionBinding({
      commandId,
      title: `scroll ${label}`,
      keyboardRoutes: Object.freeze([
        Object.freeze({ keys: Object.freeze(["ArrowUp"]) }),
        Object.freeze({ keys: Object.freeze(["ArrowDown"]) }),
        ...(includePageRoutes
          ? [
              Object.freeze({ keys: Object.freeze(["PageUp"]) }),
              Object.freeze({ keys: Object.freeze(["PageDown"]) }),
              Object.freeze({ keys: Object.freeze(["Home"]) }),
              Object.freeze({ keys: Object.freeze(["End"]) }),
            ]
          : []),
      ]),
      pointerRoutes: Object.freeze([
        Object.freeze({ gesture: "scroll" as const, button: null }),
        ...(includeDragRoute
          ? [Object.freeze({ gesture: "drag" as const, button: "primary" as const })]
          : []),
      ]),
    }),
  ]);
}

function normalizeScrollBar(
  value: ScrollBarModel | ScrollBarOptions | undefined,
): ScrollBarModel | undefined {
  if (value === undefined) return undefined;
  if (isScrollBarModel(value)) return value;
  return createScrollBarModel(value);
}

function isScrollBarModel(value: ScrollBarModel | ScrollBarOptions): value is ScrollBarModel {
  return (
    typeof Reflect.get(value, "scrollTo") === "function" &&
    typeof Reflect.get(value, "dragThumb") === "function"
  );
}

function scrollValue(
  offset: number,
  scrollbar: ScrollBarModel | undefined,
  contentSize?: number,
): string {
  const extent = contentSize ?? scrollbar?.contentSize;
  return extent === undefined
    ? `row ${String(offset)}`
    : `row ${String(offset)} of ${String(extent)}`;
}

function controllerDisposed(controller: VirtualizationController): boolean {
  const value: unknown = Reflect.get(controller, "disposed");
  return value === true;
}

function rejectMeasuredGeometry(
  measuredScroll: ScrollAreaProps["measuredScroll"],
  id: UICommonProps["id"],
): boolean {
  if (measuredScroll === undefined) return false;
  const ownerNode = measuredOwnerNode(id);
  return (
    ownerNode === undefined ||
    controllerDisposed(measuredScroll.controller) ||
    !measuredScroll.controller.syncMeasuredCommit(
      measuredScroll.commit,
      measuredScroll.target,
      ownerNode,
    ).ok
  );
}

function scrollSemantics(
  semantics: UISemantics | undefined,
  measuredGeometryRejected: boolean,
  row: number,
  scrollbar: ScrollBarModel | undefined,
  contentSize: number | undefined,
): Readonly<Omit<UISemantics, "role">> {
  if (measuredGeometryRejected) {
    return {
      ...semantics,
      value: "scroll geometry rejected",
      description:
        "Measured scrolling is disabled. Set ScrollArea.id to the commit target's canonical decimal node id and provide its current applied commit.",
      state: { ...semantics?.state, disabled: true },
    };
  }
  return {
    ...semantics,
    value: semantics?.value ?? scrollValue(row, scrollbar, contentSize),
  };
}

function measuredOwnerNode(id: UICommonProps["id"]): string | undefined {
  const value =
    typeof id === "bigint"
      ? id.toString(10)
      : typeof id === "number"
        ? Number.isSafeInteger(id) && id >= 0
          ? String(id)
          : undefined
        : id;
  if (value === undefined || value.length > 20 || !/^(?:0|[1-9]\d*)$/u.test(value)) {
    return undefined;
  }
  return BigInt(value) <= (1n << 64n) - 1n ? value : undefined;
}

function boundedDimension(value: number): number {
  return Number.isSafeInteger(value) ? Math.min(MAX_SCROLL_OFFSET, Math.max(0, value)) : 0;
}

function boundedTrack(value: number): number {
  return Number.isSafeInteger(value) ? Math.min(MAX_SCROLLBAR_TRACK, Math.max(0, value)) : 0;
}

function boundedScrollOffset(value: number, maxOffset: number): number {
  return Number.isSafeInteger(value) ? Math.min(maxOffset, Math.max(0, value)) : 0;
}

function stepOffset(current: number, delta: number, maxOffset: number): number {
  if (!Number.isSafeInteger(delta)) return current;
  if (delta > 0) return Math.min(maxOffset, current + Math.min(delta, maxOffset - current));
  if (delta < 0) return Math.max(0, current + Math.max(delta, -current));
  return current;
}

function boundedTrackPosition(value: number): number {
  return Number.isSafeInteger(value) ? Math.min(MAX_SCROLLBAR_TRACK, Math.max(0, value)) : 0;
}

function normalizedVisibility(value: ScrollBarVisibility | undefined): ScrollBarVisibility {
  return value === "always" || value === "hidden" || value === "decorative" ? value : "auto";
}

function validPointerId(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function offsetToThumbStart(offset: number, maxOffset: number, maxThumbStart: number): number {
  if (maxOffset === 0 || maxThumbStart === 0) return 0;
  return Math.min(maxThumbStart, Math.max(0, Math.round((offset * maxThumbStart) / maxOffset)));
}

function thumbStartToOffset(thumbStart: number, maxThumbStart: number, maxOffset: number): number {
  if (maxThumbStart === 0 || maxOffset === 0) return 0;
  const bounded = Math.min(maxThumbStart, Math.max(0, thumbStart));
  return Math.min(maxOffset, Math.max(0, Math.round((bounded * maxOffset) / maxThumbStart)));
}

function nonNegativeOffset(value: number): number {
  return Number.isSafeInteger(value) ? Math.min(MAX_SCROLL_OFFSET, Math.max(0, value)) : 0;
}

function boundedRows(value: number): number {
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function mergeLayout(style: UIStyle | undefined, patch: UILayoutStyle): UIStyle {
  return { ...style, layout: { ...style?.layout, ...patch } };
}

function mergeInteraction(
  style: UIStyle | undefined,
  patch: Readonly<{ readonly disabled: boolean; readonly focusable: boolean }>,
): UIStyle {
  const baseStyle = style ?? {};
  return {
    ...baseStyle,
    interaction: {
      ...baseStyle.interaction,
      ...patch,
      pointerEvents: baseStyle.interaction?.pointerEvents ?? "auto",
    },
  };
}

function withRole(
  semantics: Readonly<Omit<UISemantics, "role">> | undefined,
  role: UISemantics["role"],
  fallbackName: string,
): UISemantics {
  return { ...semantics, role, name: semantics?.name ?? fallbackName };
}

function cleanProps(props: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (value !== undefined) clean[key] = value;
  }
  return clean;
}
