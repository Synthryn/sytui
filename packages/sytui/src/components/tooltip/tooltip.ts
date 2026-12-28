import { omitUndefined } from "../../runtime/optional.ts";
import {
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

export interface TooltipRenderProps extends RenderValues {
  /** The side of the trigger the tooltip is on, after flipping. */
  placement: PlacementSide;
  /** Reserved for enter animations; always false. */
  isEntering: boolean;
  /** Reserved for exit animations; always false. */
  isExiting: boolean;
}

export interface TooltipProps extends RenderProps<TooltipRenderProps>, OverlayTriggerProps {
  id?: string;
  /** The element the tooltip is anchored to; it needs an `id`. A `TooltipTrigger` provides it. */
  triggerRef?: RefObject<DirectHandle | null>;
  /** Default `"top"`; see `Popover`. */
  placement?: string;
  offset?: number;
  crossOffset?: number;
  /** Use the opposite side when the preferred one overflows. Default true. */
  shouldFlip?: boolean;
  containerPadding?: number;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const TooltipContext = createSlotContext<TooltipProps, DirectHandle>();

const TOOLTIP_CLASS_NAME = "flex max-w-[40ch] px-2 rounded-md bg-muted text-foreground";

const HOST_PROPS = [
  "layer",
  "anchorId",
  "placement",
  "offset",
  "crossOffset",
  "shouldFlip",
  "containerPadding",
];

function TooltipOverlay(props: TooltipProps & { position: OverlayPosition }): ReactElement {
  const refProp = useRefProp(props);
  const { position } = props;
  const trigger = useContext(TooltipTriggerStateContext);
  const values: TooltipRenderProps = {
    placement: position.placement,
    isEntering: false,
    isExiting: false,
  };
  const { children, ...resolved } = useRenderProps({
    ...props,
    values,
    defaultClassName: TOOLTIP_CLASS_NAME,
  });
  const arrow = useMemo(() => ({ placement: position.placement }), [position.placement]);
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

function TooltipInner(props: TooltipProps): ReactElement | null {
  const { triggerRef } = props;
  if (triggerRef === undefined) {
    throw new Error("Tooltip needs a triggerRef, or a TooltipTrigger around it");
  }
  const position = useOverlayPosition({
    ...props,
    triggerRef,
    placement: props.placement ?? "top",
  });
  return position.isAnchored ? createElement(TooltipOverlay, { ...props, position }) : null;
}

/** Stays open while the pointer is on it. Opened by the enclosing `TooltipTrigger`, or controlled by `isOpen`. */
export function Tooltip(props: TooltipProps): ReactElement | null {
  const [merged, ref] = useContextProps(props, TooltipContext);
  const contextState = useContext(TooltipTriggerStateContext);
  const localState = useOverlayTriggerState(merged);
  const own = merged.isOpen !== undefined || merged.defaultOpen !== undefined;
  const isOpen = own || contextState === null ? localState.isOpen : contextState.isOpen;
  return isOpen ? createElement(TooltipInner, omitUndefined({ ...merged, ref })) : null;
}
