import { createElement, useContext, type ReactElement } from "react";
import {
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
import { mergeRefs } from "../shared/utils.ts";

export const MODAL_CLASS_NAME = "flex flex-col border border-border bg-background text-foreground";

export interface ModalRenderProps extends RenderValues {
  /** Reserved for enter animations; always false. */
  isEntering: boolean;
  /** Reserved for exit animations; always false. */
  isExiting: boolean;
}

export interface ModalProps
  extends RenderProps<ModalRenderProps>, Omit<ModalOverlayProps, keyof RenderProps<never>> {
  slot?: string | null;
}

function ModalSurface(props: ModalProps): ReactElement {
  const surface = useContext(ModalSurfaceContext);
  const values: ModalRenderProps = { isEntering: false, isExiting: false };
  const { children, ...resolved } = useRenderProps({
    ...props,
    values,
    defaultClassName: MODAL_CLASS_NAME,
  });
  return createElement(
    "view",
    { className: "w-full flex flex-row justify-center" },
    createElement(
      "view",
      toIntrinsicProps({ ...resolved, ref: mergeRefs(surface ?? undefined, props.ref) }),
      createElement(Provider, { values: [provide(ModalSurfaceContext, null)] }, children),
    ),
  );
}

/**
 * The surface of a modal: holds a `Dialog`, centred by its `ModalOverlay`. Used alone it makes its
 * own overlay and takes the same open and dismiss props.
 */
export function Modal(props: ModalProps): ReactElement {
  const [merged, ref] = useContextProps(props, props.ref, ModalContext);
  const inside = useContext(ModalSurfaceContext) !== null;
  const content = createElement(ModalSurface, { ...merged, ref });
  if (inside) return content;
  const { isOpen, defaultOpen, onOpenChange, isDismissable, isKeyboardDismissDisabled } = merged;
  return createElement(
    ModalOverlay,
    { isOpen, defaultOpen, onOpenChange, isDismissable, isKeyboardDismissDisabled },
    content,
  );
}
