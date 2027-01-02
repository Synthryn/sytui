import {
  Fragment,
  createElement,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { ToastQueue, useToastQueue } from "react-stately/useToastState";
import type { QueuedToast } from "react-stately";
import {
  focusHostOf,
  instanceOfHandle,
  useRenderContext,
  publicInstanceOf,
  type DirectHandle,
  type DirectInstance,
} from "../../react/index.ts";
import type { DirectFocusOptions } from "../../react/direct/public-instance.ts";
import { FocusHostContext, focusFirst } from "../../direct-focus.ts";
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
/** A toast not yet measured is taken to be small: it is then drawn, measured, and hidden if need be. */
const ASSUMED_TOAST_ROWS = 3;

/** How many of `toasts` fit in `rows`, one row apart, with the count of the rest under them. */
function fitting(
  toasts: readonly { readonly key: string }[],
  heights: ReadonlyMap<string, number>,
  rows: number,
): number {
  // The row the region keeps free between itself and the edge.
  let left = rows - 1;
  const most = Math.min(toasts.length, MAX_TOASTS);
  for (let count = 0; count < most; count += 1) {
    const height = heights.get(toasts[count]?.key ?? "") ?? ASSUMED_TOAST_ROWS;
    left -= count === 0 ? height : height + 1;
    // The line that counts the rest takes a row and a gap, unless none are left.
    if (left < (count + 1 < toasts.length ? 2 : 0)) return Math.max(1, count);
  }
  return most;
}

/** The measured rows of the toasts on screen, by key; `drawn` lists their keys top down. */
function useToastHeights(region: RefObject<DirectHandle | null>) {
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(() => new Map());
  const measure = useEvent((drawn: readonly { readonly key: string }[]): void => {
    const own = region.current;
    if (own === null) return;
    let next: Map<string, number> | null = null;
    for (const [at, toast] of toastsIn(own).entries()) {
      const key = drawn[at]?.key;
      const height = publicInstanceOf(toast).getRect()?.height;
      if (key === undefined || height === undefined || height === heights.get(key)) continue;
      next ??= new Map(heights);
      next.set(key, height);
    }
    if (next !== null) setHeights(next);
  });
  return { heights, measure };
}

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
function giveBack(handle: DirectHandle | null, options?: DirectFocusOptions): boolean {
  if (handle === null || instanceOfHandle(handle) === undefined) return false;
  handle.focus(options);
  return true;
}

/**
 * The focus of a region: the toast that holds it, and the way back out. Closing the focused toast
 * hands focus on to the next, and after the last one to where it came from.
 */
function useToastFocus<Content>(
  region: RefObject<DirectHandle | null>,
  visibleToasts: readonly QueuedToast<Content>[],
  drawn: number,
) {
  /** Where the focus came into the region from: by F6, Tab or a press. */
  const origin = useRef<DirectHandle | null>(null);
  /** The toast that holds focus, by key, and where it stood: closing it hands focus on. */
  const focused = useRef<{ key: string; at: number } | null>(null);
  useLayoutEffect(() => {
    const held = focused.current;
    if (held === null) return;
    const own = region.current;
    if (own === null || visibleToasts.length === 0) {
      // The last toast took the region with it.
      focused.current = null;
      giveBack(origin.current, { preventScroll: true });
      return;
    }
    // A new toast leaves the focus where it is.
    if (visibleToasts.slice(0, drawn).some((toast) => toast.key === held.key)) return;
    const toasts = toastsIn(own);
    const next = toasts[Math.min(held.at, toasts.length - 1)];
    if (next !== undefined) focusFirst(publicInstanceOf(next));
  }, [region, visibleToasts, drawn]);
  const shown = visibleToasts.length > 0;
  const app = useContext(FocusHostContext);
  // F6 is the landmark key: from outside it moves focus into the region, from inside it returns
  // to where it came from. After each frame and before each key, what holds focus outside the
  // region is kept as that place, however the focus then gets in.
  useLayoutEffect(() => {
    const handle = region.current;
    const instance = handle === null ? undefined : instanceOfHandle(handle);
    const host = (instance === undefined ? undefined : focusHostOf(instance)) ?? app;
    if (!shown || host === undefined) return undefined;
    const remember = (): void => {
      const own = region.current;
      const at = host.focused();
      if (own === null || at === undefined) return;
      const target = publicInstanceOf(at);
      if (!isWithin(target, own)) origin.current = target;
    };
    remember();
    const stopCommits = host.subscribeCommit(remember);
    const stopKeys = host.subscribeKey((event) => {
      if (event.phase === "release") return;
      remember();
      const own = region.current;
      if (own === null || event.key.toLowerCase() !== "f6") return;
      if (event.modifiers.some((modifier) => modifier !== "shift")) return;
      if (isWithin(event.target, own)) {
        if (!giveBack(origin.current)) return;
      } else if (focusFirst(own) === null) return;
      event.consume();
    });
    return () => {
      stopCommits();
      stopKeys();
    };
  }, [region, shown, app]);
  /** `inside` took focus: keeps which toast it is in. */
  const track = (inside: DirectHandle): void => {
    const own = region.current;
    const at =
      own === null
        ? -1
        : toastsIn(own).findIndex((toast) => isWithin(inside, publicInstanceOf(toast)));
    // The drawn toasts stand in the order of the list.
    const key = visibleToasts[at]?.key;
    focused.current = key === undefined ? null : { key, at };
  };
  /** `left` lost focus. A toast that is being closed does too; only focus that moved on forgets it. */
  const forget = (left: DirectHandle): void => {
    if (instanceOfHandle(left) !== undefined) focused.current = null;
  };
  return { track, forget };
}

/**
 * Render it directly in the application root. Hover or focus inside pauses every toast's timeout.
 * Shows at most five toasts, fewer where the window has no room for them, and counts the rest;
 * `new ToastQueue({ maxVisibleToasts })` sets a lower cap.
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
  const { heights, measure } = useToastHeights(region);
  const fits = fitting(visibleToasts, heights, useRenderContext().viewport.rows);
  const toastsOnScreen = visibleToasts.slice(0, fits);
  const held = hovered || within;
  useToastTimers(toastsOnScreen, held, (key) => state.close(key));
  const { track, forget } = useToastFocus(region, visibleToasts, fits);
  const onHoverStart = useEvent((): void => {
    setHovered(true);
  });
  const onHoverEnd = useEvent((): void => {
    setHovered(false);
  });
  // Only keyboard focus holds the timers: the host's initial focus on a close button must not.
  const onFocusWithin = useEvent((event: StateEvent): void => {
    track(event.target);
    setWithin(event.focusVisible === true);
  });
  const onBlurWithin = useEvent((event: StateEvent): void => {
    forget(event.target);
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
        onLayoutChange: () => measure(toastsOnScreen),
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
