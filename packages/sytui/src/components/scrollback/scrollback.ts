import {
  createElement,
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { instanceOfHandle } from "../../react/direct/public-instance.ts";
import {
  useInlineBridge,
  type DirectHandle,
  type ScrollbackEntry,
  type ScrollbackMark,
  type ScrollbackSource,
  type ScrollbackTarget,
} from "../../react/index.ts";
import { createParent } from "../shared/create-parent.ts";

export interface ScrollbackProps<T> {
  /**
   * The finished items. Append-only: an item that is already in the terminal's scrollback is never
   * repainted, so changing or removing an earlier item has no effect. Give the component a new
   * `key` (after `useApp().clearScrollback()`) to start a new history. With
   * `advanced.resizeScrollback: "rebuild"` the most recent items stay mounted so a width change can
   * lay them out again.
   */
  items: readonly T[];
  /** Renders one item; it sees the app's context. Called until the item has been written out. */
  children: (item: T, index: number) => ReactNode;
  /**
   * The shell integration mark of an item, put on its first row, so the terminal can jump between
   * prompts and select a command's output. Used in split-footer with `advanced.shellIntegration`.
   */
  mark?: (item: T, index: number) => ScrollbackMark | undefined;
}

/**
 * Items mounted past the written ones at any moment. A long backlog is written in batches, so it
 * never holds the whole history in one element tree (which has a fixed element limit).
 */
const BATCH_ITEMS = 64;

function targetOf(handle: DirectHandle | undefined): ScrollbackTarget | null {
  const native = handle === undefined ? undefined : instanceOfHandle(handle)?.handle;
  if (native === undefined) return null;
  return {
    session: native.session.toString(),
    node: native.node.toString(),
    generation: native.generation.toString(),
  };
}

/**
 * Finished output that belongs to the terminal's scrollback rather than the live screen.
 *
 * In `screenMode: "split-footer"` each item is laid out once at the full terminal width, written
 * above the footer in order, and then leaves the live tree. In any other screen mode the items
 * render in normal flow.
 *
 * For a reply that grows in the footer, add it to `items` in the same state update that takes it
 * out of the footer. It is printed in one write with the smaller footer, so it never disappears.
 */
export function Scrollback<T>({ items, children, mark }: ScrollbackProps<T>): ReactElement {
  const bridge = useInlineBridge();
  const split = bridge?.active === true;
  const [emitted, setEmitted] = useState(0);
  const [floorState, setFloor] = useState(0);
  const retain = bridge?.retain ?? 0;
  const [handles] = useState(() => new Map<number, DirectHandle>());
  const claimed = useRef(0);
  const floor = useRef(0);
  const count = useRef(items.length);
  const end = Math.min(items.length, emitted + BATCH_ITEMS);
  const marks = useRef({ items, mark });
  // The host reads the count after a commit, so it is written by the commit that mounted the items.
  useLayoutEffect(() => {
    marks.current = { items, mark };
    count.current = split ? end : items.length;
  });

  useEffect(() => {
    if (bridge === null || !split) return undefined;
    const entry = (index: number): ScrollbackEntry => {
      const { items: current, mark: markOf } = marks.current;
      const item = current[index];
      return {
        index,
        target: targetOf(handles.get(index)),
        mark: item === undefined ? undefined : markOf?.(item, index),
      };
    };
    const source: ScrollbackSource = {
      rendered: () => marks.current.items.length,
      pending: () =>
        Array.from({ length: Math.max(0, count.current - claimed.current) }, (_, offset) =>
          entry(claimed.current + offset),
        ),
      claim: (upTo) => {
        claimed.current = Math.max(claimed.current, upTo);
      },
      retained: () => {
        const from = Math.max(floor.current, claimed.current - retain);
        return Array.from({ length: Math.max(0, claimed.current - from) }, (_, offset) =>
          entry(from + offset),
        );
      },
      reset: () => {
        floor.current = claimed.current;
        setFloor(claimed.current);
      },
      emitted: (upTo) => {
        if (retain === 0) {
          for (const index of handles.keys()) {
            if (index < upTo) handles.delete(index);
          }
        }
        setEmitted((current) => Math.max(current, upTo));
      },
    };
    return bridge.register(source);
  }, [bridge, split, retain, handles]);

  const start = retain === 0 ? emitted : Math.max(emitted - retain, floorState);
  if (!split) {
    return createParent(
      Fragment,
      null,
      items.map((item, index) => createElement(Fragment, { key: index }, children(item, index))),
    );
  }
  return createElement(
    Fragment,
    null,
    ...items.slice(start, end).map((item, offset) => {
      const index = start + offset;
      return createElement(
        "view",
        {
          key: index,
          detached: true,
          className: "flex flex-col",
          ref: (handle: DirectHandle | null) => {
            if (handle === null) handles.delete(index);
            else handles.set(index, handle);
          },
        },
        children(item, index),
      );
    }),
  );
}
