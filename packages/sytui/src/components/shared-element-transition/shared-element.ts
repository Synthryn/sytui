import {
  createElement,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
  type Ref,
} from "react";
import {
  focusHostOf,
  instanceOfHandle,
  type DirectHandle,
  type DirectRect,
} from "../../react/index.ts";
import type { LayoutEvent } from "../shared/events.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { useEvent, useHandleRef, useMergedRefs } from "../shared/utils.ts";
import { SharedElementContext } from "./shared-element-transition.ts";

export interface SharedElementRenderProps extends RenderValues {
  /** The element arrived from another one and has not finished moving into place. */
  isEntering: boolean;
}

export interface SharedElementProps extends RenderProps<SharedElementRenderProps> {
  /** Elements with the same name in one `SharedElementTransition` are one element that moves. */
  name: string;
  /** How long the move takes, in milliseconds. Default 200. */
  duration?: number;
  id?: string;
  ref?: Ref<DirectHandle>;
}

const DEFAULT_SHARED_ELEMENT_DURATION = 200;

/** Translate and scale: what a move animates. */
const MOVED = "translate, scale";
const SETTLED: CSSProperties = { translate: "0px 0px", scale: "1 1" };

type Phase = "rest" | "hidden" | "offset" | "settle";

/**
 * The style that puts a box at `to` back where `from` was: translate between the centres in
 * cells, scale by the size ratio (both about the centre).
 */
export function offsetStyle(from: DirectRect, to: DirectRect): CSSProperties {
  const dx = from.column + from.width / 2 - (to.column + to.width / 2);
  const dy = from.row + from.height / 2 - (to.row + to.height / 2);
  const sx = to.width === 0 ? 1 : from.width / to.width;
  const sy = to.height === 0 ? 1 : from.height / to.height;
  return { translate: `${dx}ch ${dy}lh`, scale: `${sx} ${sy}` };
}

/**
 * Where a box moving from `from` to `to` is drawn `progress` (0 to 1) of the way through its
 * ease-in-out: what a move that interrupts it starts from.
 */
export function movingRect(from: DirectRect, to: DirectRect, progress: number): DirectRect {
  const t = Math.min(1, Math.max(0, progress));
  // Smoothstep: within a hundredth of the `ease-in-out` curve's shape, without solving a Bezier.
  const eased = t * t * (3 - 2 * t);
  const at = (start: number, end: number): number => start + (end - start) * eased;
  return {
    column: at(from.column, to.column),
    row: at(from.row, to.row),
    width: at(from.width, to.width),
    height: at(from.height, to.height),
  };
}

const transition = (ms: number): CSSProperties => ({
  transitionProperty: MOVED,
  transitionDuration: `${ms}ms`,
  transitionTimingFunction: "ease-in-out",
});

/**
 * An element that glides from where a same-named one just was. It is committed three times so the
 * motion engine, which never transitions an element's first evaluation, sees each step: hidden at
 * its new place (already on its first commit when a same-named element is placed; no transition,
 * and by `visibility`, since a translucent box makes the engine draw everything behind it as one
 * image), which the host does not draw once it told the element its place; shown at the old place;
 * then, once that frame is out, back at no offset over `duration`. Cell terminals move it by whole
 * cells and ignore the scale.
 */
export function SharedElement(props: SharedElementProps): ReactElement {
  const element = useHandleRef();
  const { name, ref: outer } = props;
  const ref = useMergedRefs(outer, element);
  const duration = props.duration ?? DEFAULT_SHARED_ELEMENT_DURATION;
  const store = useContext(SharedElementContext);
  // An element that renders while a same-named one is placed is the arrival of a move: commit it hidden at once, not visible first.
  const [phase, setPhase] = useState<Phase>(() =>
    store?.placed.has(name) === true ? "hidden" : "rest",
  );
  const [offset, setOffset] = useState<CSSProperties | null>(null);
  const placed = useRef<DirectRect | null>(null);
  const origin = useRef<DirectRect | null>(null);
  // The move in progress: where it started, and when its release was committed.
  const move = useRef<{ from: DirectRect; releasedAt: number | null } | null>(null);
  const presented = useEvent((to: DirectRect): DirectRect => {
    const moving = move.current;
    if (moving === null) return to;
    const { releasedAt } = moving;
    const progress = releasedAt === null ? 0 : (performance.now() - releasedAt) / duration;
    return movingRect(moving.from, to, progress);
  });
  const arrive = useEvent((): void => {
    if (store === null) return;
    const previous = store.departed.get(name);
    if (previous === undefined) {
      setPhase("rest");
      return;
    }
    store.departed.delete(name);
    origin.current = previous;
    setPhase("hidden");
  });
  const place = useEvent((rect: DirectRect): void => {
    placed.current = rect;
    store?.placed.set(name, rect);
    const from = origin.current;
    if (from === null) return;
    origin.current = null;
    move.current = { from, releasedAt: null };
    setOffset(offsetStyle(from, rect));
    setPhase("offset");
  });
  useLayoutEffect(() => {
    if (store === null) return undefined;
    arrive();
    const instance = element.current === null ? undefined : instanceOfHandle(element.current);
    const stop =
      instance === undefined ? undefined : focusHostOf(instance)?.awaitPlace(instance, place);
    return () => {
      stop?.();
      const rect = placed.current;
      if (rect === null) return;
      if (store.placed.get(name) === rect) store.placed.delete(name);
      const left = presented(rect);
      store.departed.set(name, left);
      // A departure only counts for arrivals in the same commit.
      queueMicrotask(() => {
        if (store.departed.get(name) === left) store.departed.delete(name);
      });
    };
  }, [store, name, element, arrive, place, presented]);
  const onLayoutChange = useEvent((event: LayoutEvent): void => {
    // An element on its way is told where it is drawn, and its place is where it is going.
    const moving = move.current;
    if (moving !== null && origin.current === null) {
      const { releasedAt } = moving;
      if (releasedAt === null || performance.now() - releasedAt < duration) return;
    }
    place(event.rect);
  });
  // The engine has to see the offset by itself before the move back starts.
  useEffect(() => {
    if (phase !== "offset") return undefined;
    const instance = element.current === null ? undefined : instanceOfHandle(element.current);
    if (instance === undefined) return undefined;
    return focusHostOf(instance)?.subscribeCommit(() => {
      if (move.current !== null) move.current.releasedAt = performance.now();
      setPhase("settle");
    });
  }, [phase, element]);
  const defaultStyle: CSSProperties | undefined =
    phase === "hidden"
      ? { visibility: "hidden" }
      : phase === "offset"
        ? { visibility: "visible", ...offset, ...transition(0) }
        : phase === "settle"
          ? { visibility: "visible", ...SETTLED, ...transition(duration) }
          : undefined;
  const resolved = useRenderProps({
    className: props.className,
    style: props.style,
    children: props.children,
    values: { isEntering: phase === "hidden" || phase === "offset" },
    ...(defaultStyle === undefined ? {} : { defaultStyle }),
  });
  return createElement(
    "div",
    toIntrinsicProps({
      id: props.id,
      "aria-hidden": true,
      pointerEvents: "none",
      ...resolved,
      onLayoutChange,
      ref,
    }),
  );
}
