import {
  createContext,
  createElement,
  useContext,
  useMemo,
  useRef,
  type CSSProperties,
  type ReactElement,
  type Ref,
  type RefObject,
} from "react";
import { useOverlayTriggerState } from "react-stately/useOverlayTriggerState";
import type { OverlayTriggerState } from "react-stately";
import type { DirectHandle } from "../../react/index.ts";
import type { PlacementSide } from "../../overlay-placement.ts";
import { ButtonContext } from "../button/button.ts";
import type { LayoutEvent } from "../shared/events.ts";
import { holdsFocus, tabStop, useFocusManagerRef, useFocusScope } from "../shared/focus-scope.ts";
import { useOverlay, useOverlayPosition, type OverlayPosition } from "../shared/overlay/index.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { Provider, createSlotContext, provide, useContextProps } from "../shared/slots.ts";
import { mergeRefs } from "../shared/utils.ts";
import { OverlayModalContext, OverlayTriggerStateContext } from "./overlay-trigger-state.ts";

export interface PopoverRenderProps extends RenderValues {
  /** The side of the trigger the popover is on, after flipping. */
  placement: PlacementSide;
  /** Reserved for enter animations; always false. */
  isEntering: boolean;
  /** Reserved for exit animations; always false. */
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
  offset?: number;
  crossOffset?: number;
  /** Use the opposite side when the preferred one overflows. Default true. */
  shouldFlip?: boolean;
  containerPadding?: number;
  isOpen?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (isOpen: boolean) => void;
  /** A non-modal popover keeps focus where it is and lets presses outside through. */
  isNonModal?: boolean;
  isKeyboardDismissDisabled?: boolean;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `Popover`: `DialogTrigger` provides `triggerRef` and `trigger`. */
export const PopoverContext = createSlotContext<PopoverProps, DirectHandle>();

export const POPOVER_CLASS_NAME =
  "flex flex-col border border-border rounded-lg bg-card text-foreground";

/** What an `OverlayArrow` reads from its popover or tooltip. */
export interface ArrowPlacement {
  placement: PlacementSide;
  offset: number | null;
}

export const ArrowContext = createContext<ArrowPlacement | null>(null);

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
}

/** Resolves the trigger's id (known after commit), then mounts the overlay anchored to it. */
function PopoverInner(props: PopoverInnerProps): ReactElement | null {
  const { triggerRef } = props;
  if (triggerRef === undefined) {
    throw new Error("Popover needs a triggerRef, or a DialogTrigger around it");
  }
  const position = useOverlayPosition({ ...props, triggerRef });
  return position.isAnchored ? createElement(PopoverOverlay, { ...props, position }) : null;
}

interface PopoverOverlayProps extends PopoverInnerProps {
  position: OverlayPosition;
}

function PopoverOverlay(props: PopoverOverlayProps): ReactElement {
  const { state, position, isNonModal = false } = props;
  const root = useRef<DirectHandle | null>(null);
  const ref = useMemo(() => mergeRefs<DirectHandle>(root, props.ref), [props.ref]);
  const manager = useFocusManagerRef(root);
  const { overlayProps } = useOverlay({
    ref: root,
    onClose: () => state.close(),
    isDismissable: !isNonModal,
    isKeyboardDismissDisabled: props.isKeyboardDismissDisabled,
  });
  const scopeProps = useFocusScope(root, { contain: !isNonModal, restoreFocus: true });
  // The overlay's content only exists natively once the host placed it, so focus moves in on the
  // first placement, unless something inside (a calendar's date) already took it.
  const focused = useRef(isNonModal);
  const onLayoutChange = (event: LayoutEvent): void => {
    position.onLayoutChange(event);
    if (!focused.current) {
      focused.current = true;
      if (!holdsFocus(root.current)) manager.focusFirst({ accept: tabStop });
    }
  };
  const values: PopoverRenderProps = {
    placement: position.placement,
    isEntering: false,
    isExiting: false,
  };
  const { children, ...resolved } = useRenderProps({
    ...props,
    values,
    defaultClassName: POPOVER_CLASS_NAME,
  });
  const arrow = useMemo(
    () => ({ placement: position.placement, offset: position.arrowOffset }),
    [position.placement, position.arrowOffset],
  );
  return createElement(
    "overlay",
    toIntrinsicProps(
      {
        id: props.id,
        "aria-label": props["aria-label"],
        "aria-labelledby": props["aria-labelledby"],
        ...resolved,
        ...position.overlayProps,
        ...overlayProps,
        ...scopeProps,
        onLayoutChange,
        layer: "popover",
        role: "group",
        "data-placement": position.placement,
        "data-trigger": props.trigger,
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
          provide(ButtonContext, null),
          provide(PopoverContext, null),
          provide(ArrowContext, arrow),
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
  const [merged, ref] = useContextProps(props, props.ref, PopoverContext);
  const contextState = useContext(OverlayTriggerStateContext);
  const localState = useOverlayTriggerState(merged);
  const own = merged.isOpen !== undefined || merged.defaultOpen !== undefined;
  const state = own || contextState === null ? localState : contextState;
  return state.isOpen ? createElement(PopoverInner, { ...merged, state, ref }) : null;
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

/** Where the arrow's edge sits relative to the popover's padding box: one cell out, onto the border. */
const EDGE_OFFSETS: Readonly<Record<PlacementSide, CSSProperties>> = {
  bottom: { top: "-16px" },
  top: { bottom: "-16px" },
  right: { left: "-8px" },
  left: { right: "-8px" },
};

/**
 * A glyph on the popover's border that points at the trigger. It takes no layout space and assumes
 * the popover has a one-cell border (the default); it appears once the host has placed the popover.
 */
export function OverlayArrow(props: OverlayArrowProps): ReactElement | null {
  const arrow = useContext(ArrowContext);
  const placement = arrow?.placement ?? "bottom";
  const resolved = useRenderProps({
    ...props,
    values: { placement },
    defaultChildren: createElement("text", null, POINTERS[placement]),
  });
  if (arrow === null || arrow.offset === null) return null;
  // Absolute offsets start inside the border, one cell in from the border box.
  const along = arrow.offset - 1;
  const beside = placement === "left" || placement === "right";
  const style: CSSProperties = {
    position: "absolute",
    ...(beside ? { top: `${along * 16}px` } : { left: `${along * 8}px` }),
    ...EDGE_OFFSETS[placement],
    ...resolved.style,
  };
  const { children, ...rest } = resolved;
  return createElement(
    "view",
    toIntrinsicProps({ ...rest, style, "aria-hidden": "true", ref: props.ref }),
    children,
  );
}
