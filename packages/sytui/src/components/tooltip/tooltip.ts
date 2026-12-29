import { omitUndefined } from "../../runtime/optional.ts";
import {
  useState,
  useCallback,
  createElement,
  useContext,
  useMemo,
  type ReactElement,
  type Ref,
  type RefObject,
} from "react";
import { useOverlayTriggerState } from "../shared/lazy-stately.ts";
import type { OverlayTriggerProps } from "react-stately";
import type { DirectHandle } from "../../react/index.ts";
import type { PlacementSide } from "../../overlay-placement.ts";
import { ButtonContext } from "../button/button.ts";
import { ArrowContext } from "../popover/popover.ts";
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
import { TooltipTriggerStateContext } from "./tooltip-state.ts";
import { useRefProp } from "../shared/utils.ts";
import { useEntering, useExitPresence } from "../shared/overlay/use-presence.ts";

export interface TooltipRenderProps extends RenderValues {
  /** The side of the trigger the tooltip is on, after flipping. */
  placement: PlacementSide;
  /** True on the first render, to start an enter transition from. */
  isEntering: boolean;
  /** Closed, and kept for `exitDuration` milliseconds. */
  isExiting: boolean;
}

export interface TooltipProps extends RenderProps<TooltipRenderProps>, OverlayTriggerProps {
  id?: string;
  /** The element the tooltip is anchored to; it needs an `id`. A `TooltipTrigger` provides it. */
  triggerRef?: RefObject<DirectHandle | null>;
  /** Default `"top"`; see `Popover`. */
  placement?: string;
  offset?: number;
  /** Milliseconds the tooltip stays, `isExiting`, after it closes. Default 0. */
  exitDuration?: number;
  crossOffset?: number;
  /** Use the opposite side when the preferred one overflows. Default true. */
  shouldFlip?: boolean;
  containerPadding?: number;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const TooltipContext = createSlotContext<TooltipProps, DirectHandle>();

const TOOLTIP_CLASS_NAME =
  "flex justify-center max-w-[40ch] px-2 rounded-md bg-muted text-center text-foreground";

const HOST_PROPS = [
  "layer",
  "anchorId",
  "placement",
  "offset",
  "crossOffset",
  "shouldFlip",
  "containerPadding",
];

interface TooltipOverlayProps extends TooltipProps {
  isExiting: boolean;
  position: OverlayPosition;
  registerArrow: () => () => void;
  hasArrow: boolean;
}

function TooltipOverlay(props: TooltipOverlayProps): ReactElement {
  const refProp = useRefProp(props);
  const { position } = props;
  const trigger = useContext(TooltipTriggerStateContext);
  const values: TooltipRenderProps = {
    placement: position.placement,
    isEntering: useEntering(),
    isExiting: props.isExiting,
  };
  const { children, ...resolved } = useRenderProps({
    ...props,
    values,
    defaultClassName: TOOLTIP_CLASS_NAME,
  });
  const { registerArrow } = props;
  const arrow = useMemo(
    () => ({ placement: position.placement, register: registerArrow }),
    [position.placement, registerArrow],
  );
  return createElement(
    "overlay",
    toIntrinsicProps(
      {
        id: props.id,
        ...resolved,
        ...position.overlayProps,
        onLayoutChange: position.onLayoutChange,
        layer: "popover",
        role: "tooltip",
        // The pointer may rest on the tooltip, to read it or to copy from it.
        onHoverStart: () => trigger?.open(true),
        onHoverEnd: () => trigger?.close(),
        "data-placement": position.placement,
        "data-arrow-gap": props.hasArrow,
        ...refProp,
      },
      HOST_PROPS,
    ),
    createElement(
      Provider,
      { values: [provide(ArrowContext, arrow), provide(ButtonContext, null)] },
      children,
    ),
  );
}

function TooltipInner(props: TooltipProps & { isExiting: boolean }): ReactElement | null {
  const { triggerRef } = props;
  if (triggerRef === undefined) {
    throw new Error("Tooltip needs a triggerRef, or a TooltipTrigger around it");
  }
  const [hasArrow, setArrow] = useState(false);
  const registerArrow = useCallback(() => {
    setArrow(true);
    return () => setArrow(false);
  }, []);
  const position = useOverlayPosition({
    ...props,
    triggerRef,
    placement: props.placement ?? "top",
    offset: props.offset ?? (hasArrow ? 1 : 0),
  });
  return position.isAnchored
    ? createElement(TooltipOverlay, { ...props, position, registerArrow, hasArrow })
    : null;
}

/** Stays open while the pointer is on it. Opened by the enclosing `TooltipTrigger`, or controlled by `isOpen`. */
export function Tooltip(props: TooltipProps): ReactElement | null {
  const [merged, ref] = useContextProps(props, TooltipContext);
  const contextState = useContext(TooltipTriggerStateContext);
  const localState = useOverlayTriggerState(merged);
  const own = merged.isOpen !== undefined || merged.defaultOpen !== undefined;
  const isOpen = own || contextState === null ? localState.isOpen : contextState.isOpen;
  const { isPresent, isExiting } = useExitPresence(isOpen, merged.exitDuration ?? 0);
  return isPresent
    ? createElement(TooltipInner, omitUndefined({ ...merged, ref, isExiting }))
    : null;
}
