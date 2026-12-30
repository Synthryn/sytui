import { omitUndefined } from "../../runtime/optional.ts";
import {
  createElement,
  useContext,
  useEffect,
  useState,
  type CSSProperties,
  type ReactElement,
  type Ref,
} from "react";
import { startTimer } from "../../runtime/timers.ts";
import type { DirectHandle } from "../../react/index.ts";
import {
  ModalExitingContext,
  ModalFinishExitContext,
  ModalSurfaceContext,
  useModalOverlay,
  type ModalOverlayProps,
} from "../modal/modal-overlay.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { Provider, provide } from "../shared/slots.ts";
import { useMergedRefProp } from "../shared/utils.ts";

export type SheetSide = "left" | "right" | "top" | "bottom";

export interface SheetRenderProps extends RenderValues {
  side: SheetSide;
  /** The panel is still off its edge, about to slide in. */
  isEntering: boolean;
  /** The sheet has closed and the panel is sliding back out through its edge. */
  isExiting: boolean;
}

export interface SheetProps
  extends
    RenderProps<SheetRenderProps>,
    Omit<ModalOverlayProps, keyof RenderProps<never> | "exitDuration"> {
  /** The edge the panel is docked to. Default `"right"`. */
  side?: SheetSide;
  ref?: Ref<DirectHandle>;
}

/** Insets, because a row starts at the right in right-to-left and the sides are physical. */
const DOCK_CLASS_NAMES: Readonly<Record<SheetSide, string>> = {
  left: "absolute top-0 left-0 h-full max-w-full",
  right: "absolute top-0 right-0 h-full max-w-full",
  top: "absolute top-0 left-0 w-full max-h-full",
  bottom: "absolute bottom-0 left-0 w-full max-h-full",
};

const SIZE_CLASS_NAMES: Readonly<Record<SheetSide, string>> = {
  left: "w-1/2",
  right: "w-1/2",
  top: "h-1/2",
  bottom: "h-1/2",
};

/** Only the edge that faces the page: the others sit on the window's own edges. */
const EDGE_CLASS_NAMES: Readonly<Record<SheetSide, string>> = {
  left: "border-r",
  right: "border-l",
  top: "border-b",
  bottom: "border-t",
};

const OFFSCREEN: Readonly<Record<SheetSide, CSSProperties>> = {
  left: { translate: "-100% 0px" },
  right: { translate: "100% 0px" },
  top: { translate: "0px -100%" },
  bottom: { translate: "0px 100%" },
};

/**
 * The motion engine never transitions a first evaluation, so the panel is committed off its edge
 * and released a turn later.
 */
const AT_EDGE: CSSProperties = { translate: "0px 0px", transitionProperty: "translate" };

// Classes, not inline styles: only a class brings the theme's motion variables with it.
const SLIDE_IN_CLASS_NAME = "duration-(--motion-dialog-in) ease-(--ease-enter)";
const SLIDE_OUT_CLASS_NAME = "duration-(--motion-dialog-out) ease-(--ease-exit)";

const SHEET_CLASS_NAME = "flex flex-col overflow-y-auto border-border bg-card text-foreground";

function SheetPanel(props: SheetProps): ReactElement {
  const surface = useContext(ModalSurfaceContext);
  const { side = "right" } = props;
  const isExiting = useContext(ModalExitingContext);
  const finishExit = useContext(ModalFinishExitContext);
  const [entered, setEntered] = useState(false);
  useEffect(() => {
    const timer = startTimer(() => setEntered(true), 0);
    return () => timer.cancel();
  }, []);
  const values: SheetRenderProps = { side, isEntering: !entered, isExiting };
  const { children, className, ...resolved } = useRenderProps({
    ...props,
    values,
    defaultClassName: `${SHEET_CLASS_NAME} ${SIZE_CLASS_NAMES[side]} ${EDGE_CLASS_NAMES[side]} ${isExiting ? SLIDE_OUT_CLASS_NAME : SLIDE_IN_CLASS_NAME}`,
    defaultStyle: isExiting
      ? { ...AT_EDGE, ...OFFSCREEN[side] }
      : entered
        ? AT_EDGE
        : OFFSCREEN[side],
  });
  const ref = useMergedRefProp(surface, props);
  return createElement(
    "div",
    toIntrinsicProps({
      id: props.id,
      ...resolved,
      className: `${DOCK_CLASS_NAMES[side]} ${className ?? ""}`.trim(),
      "data-side": side,
      // The engine reports this box once its way out is over, however long the theme makes it.
      ...(isExiting ? { "data-exiting": true, onExitSettled: finishExit } : {}),
      ref,
    }),
    createElement(Provider, { values: [provide(ModalSurfaceContext, null)] }, children),
  );
}

/** A `ModalOverlay` with a panel of its own, docked to one edge and half as deep by default. */
export function Sheet(props: SheetProps): ReactElement | null {
  const { isOpen, defaultOpen, onOpenChange, isDismissable, isKeyboardDismissDisabled } = props;
  return useModalOverlay(
    omitUndefined({
      isOpen,
      defaultOpen,
      onOpenChange,
      isDismissable,
      isKeyboardDismissDisabled,
      initialFocus: props.initialFocus,
      invokerId: props.invokerId,
      className: "relative w-full h-full",
      children: createElement(SheetPanel, props),
    }),
    "transition",
  );
}
