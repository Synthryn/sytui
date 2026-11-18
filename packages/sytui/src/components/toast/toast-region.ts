import {
  Fragment,
  createElement,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { ToastQueue, useToastQueue } from "react-stately/useToastState";
import type { QueuedToast } from "react-stately";
import {
  focusHostOf,
  instanceOfHandle,
  latestFocusHost,
  type DirectHandle,
} from "../../react/index.ts";
import { focusFirst } from "../../direct-focus.ts";
import type { StateEvent } from "../shared/events.ts";
import { useLocale } from "../shared/i18n.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { useMergedRefs } from "../shared/utils.ts";
import { Provider, createSlotContext, provide, useContextProps } from "../shared/slots.ts";
import { defineStrings } from "../shared/strings.ts";
import { ToastStateContext } from "./toast-state.ts";

export { ToastQueue };

export interface ToastRegionRenderProps<Content> extends RenderValues {
  /** The toasts on screen, oldest first. */
  visibleToasts: QueuedToast<Content>[];
}

export type ToastPlacement =
  | "top start"
  | "top center"
  | "top end"
  | "bottom start"
  | "bottom center"
  | "bottom end";

export interface ToastRegionProps<Content> extends Omit<
  RenderProps<ToastRegionRenderProps<Content>>,
  "children"
> {
  id?: string;
  /** The queue the region shows. */
  queue: ToastQueue<Content>;
  /** Where the stack sits in the container, one cell in. Default `"bottom end"`; start and end follow the text direction. */
  placement?: ToastPlacement;
  /** Renders one toast: `({ toast }) => <Toast toast={toast}>...</Toast>`. */
  children: (renderProps: { toast: QueuedToast<Content> }) => ReactNode;
  /** Names the region. Default `"Notifications"`, translated. */
  "aria-label"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `ToastRegion`. */
export const ToastRegionContext = createSlotContext<ToastRegionProps<never>, DirectHandle>();

/**
 * A centred stack spans the container's width so that its toasts can be centred; the region lets
 * presses through and only the stack takes them. The others hug their corner.
 */
const TOAST_REGION_CLASS_NAMES = {
  corner: "flex flex-col",
  center: "flex flex-col w-full items-center pointer-events-none",
} as const;

const TOAST_STACK_CLASS_NAME = "flex flex-col pointer-events-auto";

const regionString = defineStrings<"label">({
  en: { label: "Notifications" },
  de: { label: "Benachrichtigungen" },
  ja: { label: "通知" },
  he: { label: "התראות" },
});

/**
 * The stack of a queue's visible toasts, on the system layer above any modal and pinned to the
 * `placement` (default the bottom-end corner) of the container it is rendered in (render it directly
 * in the application root). While the pointer is over it or focus is inside it, every toast's timeout is paused.
 * It renders nothing while the queue is empty.
 */
export function ToastRegion<Content>(props: ToastRegionProps<Content>): ReactElement | null {
  const [merged, contextRef] = useContextProps(props, ToastRegionContext);
  const region = useRef<DirectHandle | null>(null);
  const ref = useMergedRefs(contextRef, region);
  const { queue } = props;
  const state = useToastQueue(queue);
  const { locale, direction } = useLocale();
  const [vertical, horizontal] = (props.placement ?? "bottom end").split(" ");
  const trailing = (horizontal === "end") !== (direction === "rtl");
  const [hovered, setHovered] = useState(false);
  const [within, setWithin] = useState(false);
  // Timers only run while resumed: pause first so a running one is not started twice. A new toast
  // (or the pointer leaving) restarts them; hover and focus inside hold them.
  const { visibleToasts } = state;
  const restartTimers = useEffectEvent(
    (held: boolean, _toasts: readonly QueuedToast<Content>[]) => {
      state.pauseAll();
      if (!held) state.resumeAll();
    },
  );
  useLayoutEffect(
    () => restartTimers(hovered || within, visibleToasts),
    [hovered, within, visibleToasts],
  );
  const shown = visibleToasts.length > 0;
  // F6 is the landmark key: from outside it moves focus into the region, from inside it returns
  // to where it came from.
  useLayoutEffect(() => {
    const handle = region.current;
    const instance = handle === null ? undefined : instanceOfHandle(handle);
    const host = (instance === undefined ? undefined : focusHostOf(instance)) ?? latestFocusHost();
    if (!shown || host === undefined) return undefined;
    let origin: DirectHandle | null = null;
    return host.subscribeKey((event) => {
      const own = region.current;
      if (own === null || event.phase === "release" || event.key.toLowerCase() !== "f6") return;
      if (event.modifiers.some((modifier) => modifier !== "shift")) return;
      const ownInstance = instanceOfHandle(own);
      let inside = false;
      for (
        let at = event.target === null ? undefined : instanceOfHandle(event.target);
        at;
        at = at.parent ?? undefined
      ) {
        if (at === ownInstance) inside = true;
      }
      if (inside) {
        if (origin === null || instanceOfHandle(origin) === undefined) return;
        origin.focus();
      } else {
        const entered = focusFirst(own);
        if (entered === null) return;
        origin = event.target;
      }
      event.consume();
    });
  }, [shown]);
  const onHoverStart = (): void => {
    setHovered(true);
  };
  const onHoverEnd = (): void => {
    setHovered(false);
  };
  // Only keyboard focus holds the timers: the host's initial focus on a close button must not.
  const onFocusWithin = (event: StateEvent): void => {
    setWithin(event.focusVisible === true);
  };
  const onBlurWithin = (): void => {
    setWithin(false);
  };
  const values: ToastRegionRenderProps<Content> = {
    visibleToasts: state.visibleToasts,
    isHovered: hovered,
    isFocusWithin: within,
  };
  const { className, style, ...attributes } = useRenderProps({
    ...merged,
    children: undefined,
    values,
    defaultClassName: TOAST_REGION_CLASS_NAMES[horizontal === "center" ? "center" : "corner"],
  });
  if (state.visibleToasts.length === 0) return null;
  const centred = horizontal === "center";
  const pointerProps = { onHoverStart, onHoverEnd, onFocusWithin, onBlurWithin };
  const toasts = state.visibleToasts.map((toast) =>
    createElement(Fragment, { key: toast.key }, props.children({ toast })),
  );
  return createElement(
    "overlay",
    toIntrinsicProps(
      {
        id: merged.id,
        className,
        style,
        ...attributes,
        ...(centred ? {} : pointerProps),
        layer: "system",
        ...(vertical === "top" ? { placementRow: 1 } : { placementBottom: 1 }),
        ...(horizontal === "center"
          ? {}
          : trailing
            ? { placementRight: 1 }
            : { placementColumn: 1 }),
        role: "region",
        "aria-label": merged["aria-label"] ?? regionString(locale, "label"),
        ref,
      },
      ["layer", "placementColumn", "placementRow", "placementRight", "placementBottom"],
    ),
    createElement(
      Provider,
      { values: [provide(ToastStateContext, state)] },
      centred
        ? createElement("div", { className: TOAST_STACK_CLASS_NAME, ...pointerProps }, ...toasts)
        : toasts,
    ),
  );
}
