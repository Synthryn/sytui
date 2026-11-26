import { createElement, useContext, useId, type ReactElement, type Ref } from "react";
import type { QueuedToast } from "react-stately";
import type { DirectHandle } from "../../react/index.ts";
import { ButtonContext } from "../button/button.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import {
  DEFAULT_SLOT,
  Provider,
  createSlotContext,
  provide,
  useContextProps,
} from "../shared/slots.ts";
import { TextContext } from "../text/text.ts";
import { ToastStateContext } from "./toast-state.ts";
import { useRefProp } from "../shared/utils.ts";

export interface ToastRenderProps<Content> extends RenderValues {
  toast: QueuedToast<Content>;
}

export interface ToastProps<Content> extends RenderProps<ToastRenderProps<Content>> {
  id?: string;
  /** The queued toast this renders; the region's render function hands it over. */
  toast: QueuedToast<Content>;
  "aria-label"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `Toast`. */
export const ToastContext = createSlotContext<ToastProps<never>, DirectHandle>();

const TOAST_CLASS_NAME =
  "flex flex-row items-center gap-4 px-4 py-[8px] min-w-[32ch] border border-border rounded-lg bg-card text-foreground";

/**
 * One notification: an `alert` named by its `Text slot="title"` and described by
 * `Text slot="description"`. A `Button slot="close"` inside dismisses it. Render inside a
 * `ToastRegion`.
 */
export function Toast<Content>(props: ToastProps<Content>): ReactElement {
  const [merged, ref] = useContextProps(props, ToastContext);
  const state = useContext(ToastStateContext);
  const titleId = useId();
  const descriptionId = useId();
  const { toast } = props;
  const values: ToastRenderProps<Content> = { toast };
  const { children, ...resolved } = useRenderProps({
    ...merged,
    values,
    defaultClassName: TOAST_CLASS_NAME,
  });
  return createElement(
    "div",
    toIntrinsicProps({
      id: merged.id,
      "aria-label": merged["aria-label"],
      "aria-labelledby": merged["aria-label"] === undefined ? titleId : undefined,
      "aria-describedby": descriptionId,
      "aria-live": "polite",
      ...resolved,
      role: "alert",
      ref,
    }),
    createElement(
      Provider,
      {
        values: [
          provide(TextContext, {
            slots: {
              [DEFAULT_SLOT]: {},
              title: { id: titleId, className: "font-bold" },
              description: { id: descriptionId, className: "text-muted-foreground" },
            },
          }),
          provide(ButtonContext, {
            slots: {
              [DEFAULT_SLOT]: {},
              close: { variant: "quiet", size: "sm", onPress: () => state?.close(toast.key) },
            },
          }),
        ],
      },
      children,
    ),
  );
}

export interface ToastContentProps extends RenderProps<RenderValues> {
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

const TOAST_CONTENT_CLASS_NAME = "flex flex-col grow";

/** The text column of a `Toast`: holds the title and description, beside the close button. */
export function ToastContent(props: ToastContentProps): ReactElement {
  const refProp = useRefProp(props);
  const resolved = useRenderProps({
    ...props,
    values: {},
    defaultClassName: TOAST_CONTENT_CLASS_NAME,
  });
  const { children, ...rest } = resolved;
  return createElement("div", toIntrinsicProps({ ...rest, ...refProp }), children);
}
