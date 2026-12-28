import { omitUndefined } from "../../runtime/optional.ts";
import { createElement, useContext, useEffect, useState, type ReactElement } from "react";
import { startTimer } from "../../runtime/timers.ts";
import {
  ModalExitingContext,
  ModalSurfaceContext,
  ModalContext,
  ModalOverlay,
  type ModalOverlayProps,
} from "./modal-overlay.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { Provider, provide, useContextProps } from "../shared/slots.ts";
import { useMergedRefProp } from "../shared/utils.ts";

const MODAL_CLASS_NAME = "flex flex-col border border-border rounded-lg bg-card text-foreground";

export interface ModalRenderProps extends RenderValues {
  /** True on the first render, to start an enter transition from. */
  isEntering: boolean;
  /** Closed, and kept for `exitDuration` milliseconds. */
  isExiting: boolean;
}

export interface ModalProps
  extends RenderProps<ModalRenderProps>, Omit<ModalOverlayProps, keyof RenderProps<never>> {
  slot?: string | null;
}

function ModalSurface(props: ModalProps): ReactElement {
  const surface = useContext(ModalSurfaceContext);
  const isExiting = useContext(ModalExitingContext);
  const [isEntering, setEntering] = useState(true);
  useEffect(() => {
    const timer = startTimer(() => setEntering(false), 0);
    return () => timer.cancel();
  }, []);
  const values: ModalRenderProps = { isEntering, isExiting };
  const { children, ...resolved } = useRenderProps({
    ...props,
    values,
    defaultClassName: MODAL_CLASS_NAME,
  });
  const ref = useMergedRefProp(surface, props);
  return createElement(
    "div",
    toIntrinsicProps({ ...resolved, ref }),
    createElement(Provider, { values: [provide(ModalSurfaceContext, null)] }, children),
  );
}

/**
 * The surface of a modal: holds a `Dialog`, centred by its `ModalOverlay`. Used alone it makes its
 * own overlay and takes the same open and dismiss props.
 */
export function Modal(props: ModalProps): ReactElement {
  const [merged, ref] = useContextProps(props, ModalContext);
  const inside = useContext(ModalSurfaceContext) !== null;
  const content = createElement(ModalSurface, omitUndefined({ ...merged, ref }));
  if (inside) return content;
  const { isOpen, defaultOpen, onOpenChange, isDismissable, isKeyboardDismissDisabled } = merged;
  const { initialFocus, exitDuration } = merged;
  return createElement(
    ModalOverlay,
    omitUndefined({
      isOpen,
      defaultOpen,
      onOpenChange,
      isDismissable,
      isKeyboardDismissDisabled,
      initialFocus,
      exitDuration,
    }),
    content,
  );
}
