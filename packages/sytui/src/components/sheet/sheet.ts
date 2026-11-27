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
import { useMergedRefProp } from "../shared/utils.ts";

export type SheetSide = "left" | "right" | "top" | "bottom";

export interface SheetRenderProps extends RenderValues {
  /** The edge the sheet is docked to. */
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

/** Where the panel waits before it slides in: one panel length beyond its edge. */
const OFFSCREEN: Readonly<Record<SheetSide, CSSProperties>> = {
  left: { translate: "-100% 0px" },
  right: { translate: "100% 0px" },
  top: { translate: "0px -100%" },
  bottom: { translate: "0px 100%" },
};

/**
 * The slide, in and back out: the motion engine never transitions an element's first evaluation, so the panel is
 * committed off its edge first and released on the next turn. The engine honours reduced motion, and
 * a cell terminal ignores translate, so the panel simply appears there.
 */
const SLIDE_MS = 200;

const SLIDE: CSSProperties = {
  translate: "0px 0px",
  transitionProperty: "translate",
  transitionDuration: `${SLIDE_MS}ms`,
  transitionTimingFunction: "ease-out",
};

const SHEET_CLASS_NAME = "flex flex-col border border-border rounded-lg bg-card text-foreground";

function SheetPanel(props: SheetProps): ReactElement {
  const surface = useContext(ModalSurfaceContext);
  const { side = "right" } = props;
  const isExiting = useContext(ModalExitingContext);
  const [entered, setEntered] = useState(false);
  useEffect(() => {
    const timer = startTimer(() => setEntered(true), 0);
    return () => timer.cancel();
  }, []);
  const values: SheetRenderProps = { side, isEntering: !entered, isExiting };
  const { children, className, ...resolved } = useRenderProps({
    ...props,
    values,
    defaultClassName: `${SHEET_CLASS_NAME} ${SIZE_CLASS_NAMES[side]}`,
    defaultStyle: isExiting ? { ...SLIDE, ...OFFSCREEN[side] } : entered ? SLIDE : OFFSCREEN[side],
  });
  const ref = useMergedRefProp(surface, props);
  return createElement(
    "div",
    toIntrinsicProps({
      id: props.id,
      ...resolved,
      className: `${SPAN_CLASS_NAMES[side]} ${className ?? ""}`.trim(),
      "data-side": side,
      ref,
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
    omitUndefined({
      isOpen,
      defaultOpen,
      onOpenChange,
      isDismissable,
      isKeyboardDismissDisabled,
      initialFocus: props.initialFocus,
      invokerId: props.invokerId,
      exitDuration: SLIDE_MS,
      className: OVERLAY_CLASS_NAMES[props.side ?? "right"],
    }),
    createElement(SheetPanel, props),
  );
}
