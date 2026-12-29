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
import { usePixelRoute } from "../shared/route.ts";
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

const OVERLAY_CLASS_NAMES: Readonly<Record<SheetSide, string>> = {
  left: "w-full h-full flex flex-row justify-start",
  right: "w-full h-full flex flex-row justify-end",
  top: "w-full h-full flex flex-col justify-start",
  bottom: "w-full h-full flex flex-col justify-end",
};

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
 * and released a turn later. A cell terminal ignores translate: the panel just appears.
 */
/** The default of `--motion-dialog-out`: how long the closed panel stays mounted to slide away. */
const EXIT_MS = 150;

const SLIDE_IN: CSSProperties = {
  translate: "0px 0px",
  transitionProperty: "translate",
  transitionDuration: "var(--motion-dialog-in)",
  transitionTimingFunction: "var(--ease-enter)",
};

const SLIDE_OUT: CSSProperties = {
  ...SLIDE_IN,
  transitionDuration: "var(--motion-dialog-out)",
  transitionTimingFunction: "var(--ease-exit)",
};

const SHEET_CLASS_NAME = "flex flex-col overflow-y-auto border-border bg-card text-foreground";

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
    defaultClassName: `${SHEET_CLASS_NAME} ${SIZE_CLASS_NAMES[side]} ${EDGE_CLASS_NAMES[side]}`,
    defaultStyle: isExiting
      ? { ...SLIDE_OUT, ...OFFSCREEN[side] }
      : entered
        ? SLIDE_IN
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
      ref,
    }),
    createElement(Provider, { values: [provide(ModalSurfaceContext, null)] }, children),
  );
}

/** A `ModalOverlay` with a panel of its own, docked to one edge and half as deep by default. */
export function Sheet(props: SheetProps): ReactElement | null {
  const { isOpen, defaultOpen, onOpenChange, isDismissable, isKeyboardDismissDisabled } = props;
  const pixel = usePixelRoute();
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
      // Cells ignore translate, so there is no slide to wait for.
      exitDuration: pixel ? EXIT_MS : 0,
      className: OVERLAY_CLASS_NAMES[props.side ?? "right"],
    }),
    createElement(SheetPanel, props),
  );
}
