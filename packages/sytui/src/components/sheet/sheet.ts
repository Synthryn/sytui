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
import { useLocale, type Direction } from "../shared/i18n.ts";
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

/** The sides are physical, while a row starts at the right in right-to-left. */
function overlayClassName(side: SheetSide, direction: Direction): string {
  const axis = side === "left" || side === "right" ? "flex-row" : "flex-col";
  const first = side === "top" || side === (direction === "rtl" ? "right" : "left");
  return `w-full h-full flex ${axis} ${first ? "justify-start" : "justify-end"}`;
}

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
      className: `${SPAN_CLASS_NAMES[side]} ${className ?? ""}`.trim(),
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
  const { direction } = useLocale();
  return useModalOverlay(
    omitUndefined({
      isOpen,
      defaultOpen,
      onOpenChange,
      isDismissable,
      isKeyboardDismissDisabled,
      initialFocus: props.initialFocus,
      invokerId: props.invokerId,
      className: overlayClassName(props.side ?? "right", direction),
      children: createElement(SheetPanel, props),
    }),
    "transition",
  );
}
