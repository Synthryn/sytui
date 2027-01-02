import { omitUndefined } from "../../runtime/optional.ts";
import {
  useLayoutEffect,
  createContext,
  useCallback,
  createElement,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type Ref,
  type RefObject,
} from "react";
import { ArrowShape, type ArrowSurface } from "./arrow-shape.ts";
import { useOverlayTriggerState } from "../shared/lazy-stately.ts";
import type { OverlayTriggerState } from "react-stately";
import type { DirectHandle } from "../../react/index.ts";
import type { PlacementSide } from "../../overlay-placement.ts";
import { useAscii, useDrawing, usePixelLayout } from "../../react/root-context.ts";
import { FocusHostContext, focusNext, focusPrevious, getFocused } from "../../direct-focus.ts";
import type { KeyboardEvent, LayoutEvent, StateEvent } from "../shared/events.ts";
import { tabStop, useFocusManagerRef, useFocusScope } from "../shared/focus-scope.ts";
import { isWithin } from "../shared/list-collection.ts";
import { useOverlay } from "../shared/overlay/use-overlay.ts";
import {
  useOverlayPosition,
  type OverlayPosition,
} from "../shared/overlay/use-overlay-position.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { Provider, createSlotContext, provide, useContextProps } from "../shared/slots.ts";
import { FramedListContext, POPUP_OFFSET } from "../shared/spacing.ts";
import { useEvent, useMergedRefProp, useRefProp } from "../shared/utils.ts";
import {
  OverlayModalContext,
  OverlayTriggerStateContext,
  TabDismissContext,
} from "./overlay-trigger-state.ts";
import { overlayReset } from "../shared/overlay/reset.ts";
import { swallowKey, useEntering, useExitPresence } from "../shared/overlay/use-presence.ts";

export interface PopoverRenderProps extends RenderValues {
  /** The side of the trigger the popover is on, after flipping. */
  placement: PlacementSide;
  /** True on the first render, to start an enter transition from. */
  isEntering: boolean;
  /** Closed, and kept for `exitDuration` milliseconds. */
  isExiting: boolean;
}

export interface PopoverProps extends RenderProps<PopoverRenderProps> {
  id?: string;
  /** The element the popover is anchored to. It needs an `id`; `DialogTrigger` provides both. */
  triggerRef?: RefObject<DirectHandle | null>;
  /** Names the kind of trigger in `data-trigger`. */
  trigger?: string;
  /** Default `"bottom"`. `top`, `left`, `right`, and the logical `start` and `end`; add ` start` or ` end` to align. */
  placement?: string;
  /** Cells between the trigger and the popover. Default one row, so the popover never sits on the trigger's ring. */
  offset?: number;
  crossOffset?: number;
  /** Use the opposite side when the preferred one overflows. Default true. */
  shouldFlip?: boolean;
  containerPadding?: number;
  isOpen?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (isOpen: boolean) => void;
  /** Milliseconds the popover stays, `isExiting`, after it closes. Default 0. */
  exitDuration?: number;
  /** A non-modal popover keeps focus where it is and lets presses outside through. */
  isNonModal?: boolean;
  isKeyboardDismissDisabled?: boolean;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  /** The pointer entered or left the popover; focus entered or left it. */
  onHoverStart?: (event: StateEvent) => void;
  onHoverEnd?: (event: StateEvent) => void;
  onFocusWithin?: (event: StateEvent) => void;
  onBlurWithin?: (event: StateEvent) => void;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `Popover`: `DialogTrigger` provides `triggerRef` and `trigger`. */
export const PopoverContext = createSlotContext<PopoverProps, DirectHandle>();

const POPOVER_CLASS_NAME =
  "flex flex-col overflow-y-auto border border-border rounded-lg bg-card text-foreground";
/** `layout: "pixels"`: the border takes no row or column of its own, so the space inside it is padding. */
const PIXEL_LAYOUT_CLASS_NAME = "p-1";

/** What an `OverlayArrow` reads from its popover or tooltip. */
export interface ArrowPlacement {
  placement: PlacementSide;
  /** The colours of the box, for the arrow that pixels draw; none where the app styled the box. */
  surface: ArrowSurface | undefined;
  /** Set by an overlay that may keep the arrow off its border: it is told that it has one. */
  register?: () => () => void;
}

const POPOVER_SURFACE: ArrowSurface = ["--color-card", "--color-border"];

export const ArrowContext = createContext<ArrowPlacement | null>(null);

/**
 * `surface`, the colours of the default look, unless the app styled the box: what it is drawn in is
 * then unknown here, and the arrow stays the glyph.
 */
export function ownSurface(
  box: { readonly className?: unknown; readonly style?: unknown },
  surface: ArrowSurface,
): ArrowSurface | undefined {
  return box.className === undefined && box.style === undefined ? surface : undefined;
}

const HOST_PROPS = [
  "layer",
  "anchorId",
  "placement",
  "offset",
  "crossOffset",
  "shouldFlip",
  "containerPadding",
];

interface PopoverInnerProps extends PopoverProps {
  state: OverlayTriggerState;
  isExiting: boolean;
}

/** Resolves the trigger's id (known after commit), then mounts the overlay anchored to it. */
function PopoverInner(props: PopoverInnerProps): ReactElement | null {
  const { triggerRef } = props;
  if (triggerRef === undefined) {
    throw new Error("Popover needs a triggerRef, or a DialogTrigger around it");
  }
  const position = useOverlayPosition({
    ...props,
    triggerRef,
    offset: props.offset ?? POPUP_OFFSET,
  });
  return position.isAnchored ? createElement(PopoverOverlay, { ...props, position }) : null;
}

interface PopoverOverlayProps extends PopoverInnerProps {
  position: OverlayPosition;
}

function PopoverOverlay(props: PopoverOverlayProps): ReactElement {
  const { state, position, isExiting, isNonModal = false } = props;
  const isEntering = useEntering();
  const root = useRef<DirectHandle | null>(null);
  const ref = useMergedRefProp<DirectHandle>(root, props);
  const manager = useFocusManagerRef(root);
  // The overlay's content only exists natively once the host placed it, so focus moves in on the
  // first placement, unless something inside (a calendar's date) already took it.
  const focused = useRef(isNonModal);
  const { overlayProps } = useOverlay({
    ref: root,
    onClose: () => state.close(),
    isDismissable: !isNonModal && !isExiting,
    isKeyboardDismissDisabled: props.isKeyboardDismissDisabled,
    awaitsFocus: () => !focused.current && !isExiting,
  });
  const scopeProps = useFocusScope(root, { contain: !isNonModal, restoreFocus: true });
  const tabDismiss = useContext(TabDismissContext);
  const host = useContext(FocusHostContext);
  const onTab = (event: KeyboardEvent): void => {
    if (event.key.toLowerCase() !== "tab") return;
    if (event.modifiers.some((name) => name !== "shift")) return;
    event.preventDefault();
    const forward = event.modifiers.length === 0;
    tabDismiss?.trigger.current?.focus({ preventScroll: true });
    tabDismiss?.close();
    // Step on once the popup is gone: while it is mounted, Tab stays inside it.
    queueMicrotask(() => {
      const step = forward ? focusNext : focusPrevious;
      step(host, { wrap: true, accept: tabStop });
    });
  };
  // A popover with nothing to focus holds focus itself, so Escape and Tab still reach it.
  const [holdsFocus, setHoldsFocus] = useState(false);
  useEffect(() => {
    if (holdsFocus) root.current?.focus();
  }, [holdsFocus]);
  const onLayoutChange = useEvent((event: LayoutEvent): void => {
    position.onLayoutChange(event);
    if (!focused.current && !isExiting) {
      focused.current = true;
      if (!isWithin(getFocused(root.current), root.current)) {
        if (manager.focusFirst({ accept: tabStop }) === null && manager.focusFirst() === null) {
          setHoldsFocus(true);
        }
      }
    }
  });
  const values: PopoverRenderProps = {
    placement: position.placement,
    isEntering,
    isExiting,
  };
  const { children, style, ...resolved } = useRenderProps({
    ...props,
    values,
    defaultClassName: usePixelLayout()
      ? `${POPOVER_CLASS_NAME} ${PIXEL_LAYOUT_CLASS_NAME}`
      : POPOVER_CLASS_NAME,
  });
  // With pixels the border is a thin line, and a glyph in its cell reads as inside the box: the
  // arrow then takes the free cell between the popover and its trigger.
  const [hasArrow, setArrow] = useState(false);
  const registerArrow = useCallback(() => {
    setArrow(true);
    return () => setArrow(false);
  }, []);
  const outside = useDrawing() !== "cells" && hasArrow;
  const surface = ownSurface(props, POPOVER_SURFACE);
  const arrow = useMemo(
    () => ({ placement: position.placement, surface, register: registerArrow }),
    [position.placement, surface, registerArrow],
  );
  return createElement(
    "overlay",
    toIntrinsicProps(
      {
        id: props.id,
        "aria-label": props["aria-label"],
        "aria-labelledby": props["aria-labelledby"],
        ...resolved,
        // The author's own `style.maxHeight` wins.
        style: { maxHeight: position.maxHeight, ...style },
        ...position.overlayProps,
        ...overlayProps,
        ...(tabDismiss === null ? scopeProps : { onKeyDownCapture: onTab }),
        ...(isExiting ? { onKeyDownCapture: swallowKey } : {}),
        onLayoutChange,
        onHoverStart: props.onHoverStart,
        onHoverEnd: props.onHoverEnd,
        onFocusWithin: props.onFocusWithin,
        onBlurWithin: props.onBlurWithin,
        ...(holdsFocus ? { focusable: true, tabIndex: -1 } : {}),
        layer: "popover",
        role: "group",
        "data-placement": position.placement,
        "data-trigger": props.trigger,
        "data-arrow-gap": outside,
        ref,
      },
      HOST_PROPS,
    ),
    createElement(
      Provider,
      {
        values: [
          provide(OverlayTriggerStateContext, state),
          provide(OverlayModalContext, false),
          ...overlayReset(),
          provide(PopoverContext, null),
          provide(ArrowContext, arrow),
          provide(FramedListContext, true),
        ],
      },
      children,
    ),
  );
}

/**
 * An anchored overlay that opens beside its trigger, flips at the viewport edge, and dismisses on
 * Escape or a press outside (the press is consumed, so it never reaches what is underneath). Focus
 * moves into it, Tab stays inside, and focus returns to the trigger when it closes. Controlled by
 * `isOpen`, or by the enclosing `DialogTrigger`.
 */
export function Popover(props: PopoverProps): ReactElement | null {
  const [merged, ref] = useContextProps(props, PopoverContext);
  const contextState = useContext(OverlayTriggerStateContext);
  const localState = useOverlayTriggerState(merged);
  const own = merged.isOpen !== undefined || merged.defaultOpen !== undefined;
  const state = own || contextState === null ? localState : contextState;
  const { isPresent, isExiting } = useExitPresence(state.isOpen, merged.exitDuration ?? 0);
  return isPresent
    ? createElement(PopoverInner, omitUndefined({ ...merged, state, ref, isExiting }))
    : null;
}

export interface OverlayArrowRenderProps extends RenderValues {
  /** The side of the trigger the popover is on: the arrow points back at it. */
  placement: PlacementSide;
}

export interface OverlayArrowProps extends RenderProps<OverlayArrowRenderProps> {
  ref?: Ref<DirectHandle>;
}

const POINTERS: Readonly<Record<PlacementSide, string>> = {
  bottom: "\u25B2",
  top: "\u25BC",
  right: "\u25C0",
  left: "\u25B6",
};

const ASCII_POINTERS: Readonly<Record<PlacementSide, string>> = {
  bottom: "^",
  top: "v",
  right: "<",
  left: ">",
};

/**
 * Points at the trigger and takes no layout space. On cells it is a glyph that lies on the
 * popover's border and assumes that border is one cell (the default); with pixels it is a triangle
 * in the popover's colours that stands on it, between the popover and the trigger. The overlay plan
 * places it from the trigger and the popover's final rectangle, so it appears in the frame that
 * presents the popover.
 */
export function OverlayArrow(props: OverlayArrowProps): ReactElement | null {
  const refProp = useRefProp(props);
  const pointers = useAscii() ? ASCII_POINTERS : POINTERS;
  const pixels = useDrawing() !== "cells";
  const arrow = useContext(ArrowContext);
  const placement = arrow?.placement ?? "bottom";
  const register = arrow?.register;
  useLayoutEffect(() => register?.(), [register]);
  const glyph = createElement("span", null, pointers[placement]);
  const ownLook = props.className === undefined && props.style === undefined;
  const resolved = useRenderProps({
    ...props,
    values: { placement },
    // A look of the app's own is one of text, so it keeps the glyph.
    defaultChildren:
      pixels && ownLook && arrow?.surface !== undefined
        ? createElement(ArrowShape, { placement, surface: arrow.surface, glyph })
        : glyph,
  });
  if (arrow === null) return null;
  const { children, ...rest } = resolved;
  return createElement(
    "overlay",
    toIntrinsicProps({ ...rest, arrow: true, "aria-hidden": "true", ...refProp }, ["arrow"]),
    children,
  );
}
