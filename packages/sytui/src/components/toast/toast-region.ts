import {
  Fragment,
  createElement,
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
  publicInstanceOf,
  type DirectHandle,
  type DirectInstance,
} from "../../react/index.ts";
import { focusFirst } from "../../direct-focus.ts";
import type { StateEvent } from "../shared/events.ts";
import { useLocale } from "../shared/i18n.ts";
import { isWithin } from "../shared/list-collection.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { useMergedRefs, useEvent } from "../shared/utils.ts";
import { Provider, createSlotContext, provide, useContextProps } from "../shared/slots.ts";
import { defineStrings } from "../shared/strings.ts";
import { ToastStateContext } from "./toast-state.ts";
import { useToastTimers } from "./toast-timers.ts";

export { ToastQueue };

export interface ToastRegionRenderProps<Content> extends RenderValues {
  /** The toasts of the queue, newest first. */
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

export const ToastRegionContext = createSlotContext<ToastRegionProps<never>, DirectHandle>();

/** A centred stack spans the width, so the region lets presses through and only the stack takes them. */
const TOAST_REGION_CLASS_NAMES = {
  corner: "flex flex-col gap-1",
  center: "flex flex-col w-full items-center pointer-events-none",
} as const;

const TOAST_STACK_CLASS_NAME = "flex flex-col gap-1 pointer-events-auto";

/** Toasts drawn at once; the rest wait, their time not running, behind a count of them. */
const MAX_TOASTS = 5;

const regionString = defineStrings("toast", {
  en: { label: "Notifications", more: "+{count} more" },
  de: { label: "Benachrichtigungen", more: "+{count} weitere" },
  ja: { label: "通知", more: "他{count}件" },
  he: { label: "התראות", more: "עוד {count}" },
});

/** The drawn toasts of a region, in the order shown. */
function toastsIn(region: DirectHandle): DirectInstance[] {
  const found: DirectInstance[] = [];
  const visit = (instance: DirectInstance): void => {
    if (instance.props["role"] === "alert") found.push(instance);
    else instance.children.forEach(visit);
  };
  const root = instanceOfHandle(region);
  if (root !== undefined) visit(root);
  return found;
}

/** Focuses `handle` if it is still mounted. */
function giveBack(handle: DirectHandle | null): boolean {
  if (handle === null || instanceOfHandle(handle) === undefined) return false;
  handle.focus();
  return true;
}

/**
 * Render it directly in the application root. Hover or focus inside pauses every toast's timeout.
 * Shows at most five toasts and counts the rest; `new ToastQueue({ maxVisibleToasts })` sets a lower cap.
 */
export function ToastRegion<Content>(props: ToastRegionProps<Content>): ReactElement | null {
  const [merged, contextRef] = useContextProps(props, ToastRegionContext);
  const region = useRef<DirectHandle | null>(null);
  const ref = useMergedRefs(contextRef, region);
  const { queue } = props;
  const state = useToastQueue(queue);
  const { locale, direction } = useLocale();
  const [vertical, horizontal] = (props.placement ?? "bottom end").split(" ");
  const centred = horizontal === "center";
  const trailing = (horizontal === "end") !== (direction === "rtl");
  const [hovered, setHovered] = useState(false);
  const [within, setWithin] = useState(false);
  const { visibleToasts } = state;
  const toastsOnScreen = visibleToasts.slice(0, MAX_TOASTS);
  const held = hovered || within;
  useToastTimers(toastsOnScreen, held, (key) => state.close(key));
  /** Where F6 came from. */
  const origin = useRef<DirectHandle | null>(null);
  /** The position of the toast that holds focus, so that closing it hands focus on. */
  const focusedAt = useRef<number | null>(null);
  useLayoutEffect(() => {
    const at = focusedAt.current;
    const own = region.current;
    if (at === null || own === null || visibleToasts.length === 0) {
      // The last toast took the region with it.
      if (at !== null) giveBack(origin.current);
      focusedAt.current = null;
      return;
    }
    const toasts = toastsIn(own);
    const next = toasts[Math.min(at, toasts.length - 1)];
    if (next !== undefined) focusFirst(publicInstanceOf(next));
  }, [visibleToasts]);
  const shown = visibleToasts.length > 0;
  // F6 is the landmark key: from outside it moves focus into the region, from inside it returns
  // to where it came from.
  useLayoutEffect(() => {
    const handle = region.current;
    const instance = handle === null ? undefined : instanceOfHandle(handle);
    const host = (instance === undefined ? undefined : focusHostOf(instance)) ?? latestFocusHost();
    if (!shown || host === undefined) return undefined;
    return host.subscribeKey((event) => {
      const own = region.current;
      if (own === null || event.phase === "release" || event.key.toLowerCase() !== "f6") return;
      if (event.modifiers.some((modifier) => modifier !== "shift")) return;
      if (isWithin(event.target, own)) {
        if (!giveBack(origin.current)) return;
      } else {
        const entered = focusFirst(own);
        if (entered === null) return;
        origin.current = event.target;
      }
      event.consume();
    });
  }, [shown]);
  const onHoverStart = useEvent((): void => {
    setHovered(true);
  });
  const onHoverEnd = useEvent((): void => {
    setHovered(false);
  });
  // Only keyboard focus holds the timers: the host's initial focus on a close button must not.
  const onFocusWithin = useEvent((event: StateEvent): void => {
    const own = region.current;
    const inside = event.target;
    const at =
      own === null
        ? -1
        : toastsIn(own).findIndex((toast) => isWithin(inside, publicInstanceOf(toast)));
    focusedAt.current = at === -1 ? null : at;
    setWithin(event.focusVisible === true);
  });
  const onBlurWithin = useEvent((event: StateEvent): void => {
    // A toast that is being closed loses focus too; only focus that moved elsewhere forgets it.
    if (instanceOfHandle(event.target) !== undefined) focusedAt.current = null;
    setWithin(false);
  });
  const values: ToastRegionRenderProps<Content> = {
    visibleToasts: state.visibleToasts,
    isHovered: hovered,
    isFocusWithin: within,
  };
  const { className, style, ...attributes } = useRenderProps({
    ...merged,
    children: undefined,
    values,
    defaultClassName: TOAST_REGION_CLASS_NAMES[centred ? "center" : "corner"],
  });
  if (state.visibleToasts.length === 0) return null;
  const pointerProps = { onHoverStart, onHoverEnd, onFocusWithin, onBlurWithin };
  const toasts: ReactElement[] = toastsOnScreen.map((toast) =>
    createElement(Fragment, { key: toast.key }, props.children({ toast })),
  );
  const more = visibleToasts.length - toastsOnScreen.length;
  if (more > 0) {
    const label = regionString(locale, "more").replace("{count}", String(more));
    toasts.push(createElement("span", { key: "more", className: "text-muted-foreground" }, label));
  }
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
        ...(centred ? {} : trailing ? { placementRight: 1 } : { placementColumn: 1 }),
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
