import { createElement, useContext, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import {
  ModalOverlay,
  ModalSurfaceContext,
  type ModalOverlayProps,
} from "../modal/modal-overlay.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { Provider, provide } from "../shared/slots.ts";
import { mergeRefs } from "../shared/utils.ts";

export type SheetSide = "left" | "right" | "top" | "bottom";

export interface SheetRenderProps extends RenderValues {
  /** The edge the sheet is docked to. */
  side: SheetSide;
  /** Reserved for enter animations; always false. */
  isEntering: boolean;
  /** Reserved for exit animations; always false. */
  isExiting: boolean;
}

export interface SheetProps
  extends RenderProps<SheetRenderProps>, Omit<ModalOverlayProps, keyof RenderProps<never>> {
  /** The edge the panel is docked to. Default `"right"`. */
  side?: SheetSide;
  ref?: Ref<DirectHandle>;
}

/** The overlay root docks the panel along its main axis; the panel spans the cross axis itself. */
const OVERLAY_CLASS_NAMES: Readonly<Record<SheetSide, string>> = {
  left: "w-full h-full flex flex-row justify-start",
  right: "w-full h-full flex flex-row justify-end",
  top: "w-full h-full flex flex-col justify-start",
  bottom: "w-full h-full flex flex-col justify-end",
};

/** What the panel needs to span its edge, whatever its `className`. */
const SPAN_CLASS_NAMES: Readonly<Record<SheetSide, string>> = {
  left: "h-full",
  right: "h-full",
  top: "w-full",
  bottom: "w-full",
};

const SIZE_CLASS_NAMES: Readonly<Record<SheetSide, string>> = {
  left: "w-1/2",
  right: "w-1/2",
  top: "h-1/2",
  bottom: "h-1/2",
};

export const SHEET_CLASS_NAME =
  "flex flex-col border border-border rounded-lg bg-card text-foreground";

function SheetPanel(props: SheetProps): ReactElement {
  const surface = useContext(ModalSurfaceContext);
  const { side = "right" } = props;
  const values: SheetRenderProps = { side, isEntering: false, isExiting: false };
  const { children, className, ...resolved } = useRenderProps({
    ...props,
    values,
    defaultClassName: `${SHEET_CLASS_NAME} ${SIZE_CLASS_NAMES[side]}`,
  });
  return createElement(
    "view",
    toIntrinsicProps({
      id: props.id,
      ...resolved,
      className: `${SPAN_CLASS_NAMES[side]} ${className ?? ""}`.trim(),
      "data-side": side,
      ref: mergeRefs(surface ?? undefined, props.ref),
    }),
    createElement(Provider, { values: [provide(ModalSurfaceContext, null)] }, children),
  );
}

/**
 * A modal panel docked to one edge of the viewport, spanning it and half as deep by default. It is
 * a `ModalOverlay` with its own surface, so it opens from a `DialogTrigger`, keeps focus inside,
 * makes the page inert, and closes on Escape or (with `isDismissable`) a press beside it.
 */
export function Sheet(props: SheetProps): ReactElement | null {
  const { isOpen, defaultOpen, onOpenChange, isDismissable, isKeyboardDismissDisabled } = props;
  return createElement(
    ModalOverlay,
    {
      isOpen,
      defaultOpen,
      onOpenChange,
      isDismissable,
      isKeyboardDismissDisabled,
      invokerId: props.invokerId,
      className: OVERLAY_CLASS_NAMES[props.side ?? "right"],
    },
    createElement(SheetPanel, props),
  );
}
