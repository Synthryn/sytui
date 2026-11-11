import {
  Fragment,
  createElement,
  useLayoutEffect,
  useMemo,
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
import { mergeRefs } from "../shared/utils.ts";
import { Provider, createSlotContext, provide, useContextProps } from "../shared/slots.ts";
import { defineStrings } from "../shared/strings.ts";
import { ToastStateContext } from "./toast-state.ts";

export { ToastQueue };

export interface ToastRegionRenderProps<Content> extends RenderValues {
  /** The toasts on screen, oldest first. */
  visibleToasts: QueuedToast<Content>[];
}

export interface ToastRegionProps<Content> extends Omit<
  RenderProps<ToastRegionRenderProps<Content>>,
  "children"
> {
  id?: string;
  /** The queue the region shows. */
  queue: ToastQueue<Content>;
  /** Renders one toast: `({ toast }) => <Toast toast={toast}>...</Toast>`. */
  children: (renderProps: { toast: QueuedToast<Content> }) => ReactNode;
  /** Names the region. Default `"Notifications"`, translated. */
  "aria-label"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `ToastRegion`. */
export const ToastRegionContext = createSlotContext<ToastRegionProps<never>, DirectHandle>();

/** Bottom-right of the container it is rendered in, one cell in; the toasts stack upwards. */
export const TOAST_REGION_CLASS_NAME = "flex flex-col";

const regionString = defineStrings<"label">({
  en: { label: "Notifications" },
  de: { label: "Benachrichtigungen" },
  ja: { label: "通知" },
  he: { label: "התראות" },
});

/**
 * The stack of a queue's visible toasts, on the system layer above any modal and pinned to the
 * bottom-right corner of the container it is rendered in (render it directly in the application
 * root). While the pointer is over it or focus is inside it, every toast's timeout is paused.
 * It renders nothing while the queue is empty.
 */
export function ToastRegion<Content>(props: ToastRegionProps<Content>): ReactElement | null {
  const [merged, contextRef] = useContextProps(props, props.ref, ToastRegionContext);
  const region = useRef<DirectHandle | null>(null);
  const ref = useMemo(() => mergeRefs(contextRef, region), [contextRef]);
  const { queue } = props;
  const state = useToastQueue(queue);
  const { locale } = useLocale();
  const [hovered, setHovered] = useState(false);
  const [within, setWithin] = useState(false);
  // Timers only run while resumed: pause first so a running one is not started twice. A new toast
  // (or the pointer leaving) restarts them; hover and focus inside hold them.
  const { visibleToasts } = state;
  useLayoutEffect(() => {
    state.pauseAll();
    if (!hovered && !within) state.resumeAll();
    // pauseAll/resumeAll are stable methods of the queue state; the toasts changing is the trigger.
  }, [state, visibleToasts, hovered, within]);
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
    defaultClassName: TOAST_REGION_CLASS_NAME,
  });
  if (state.visibleToasts.length === 0) return null;
  return createElement(
    "overlay",
    toIntrinsicProps(
      {
        id: merged.id,
        className,
        style,
        ...attributes,
        onHoverStart,
        onHoverEnd,
        onFocusWithin,
        onBlurWithin,
        layer: "system",
        placementRight: 1,
        placementBottom: 1,
        role: "region",
        "aria-label": merged["aria-label"] ?? regionString(locale, "label"),
        ref,
      },
      ["layer", "placementRight", "placementBottom"],
    ),
    createElement(
      Provider,
      { values: [provide(ToastStateContext, state)] },
      ...state.visibleToasts.map((toast) =>
        createElement(Fragment, { key: toast.key }, props.children({ toast })),
      ),
    ),
  );
}
