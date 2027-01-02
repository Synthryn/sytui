import type { Key } from "react-stately";
import type { DirectFocusHost, PointerPoint } from "../../../react/index.ts";
import type { Timer } from "../../../runtime/timers.ts";
import type { CollectionDnd } from "./collection-dnd.ts";
import type { DragItem, DropTarget } from "./types.ts";

export type DragMode = "pointer" | "keyboard";

/** A drag under way. */
export interface Session {
  readonly source: CollectionDnd;
  readonly keys: ReadonlySet<Key>;
  readonly items: readonly DragItem[];
  readonly mode: DragMode;
  over: { readonly dnd: CollectionDnd; readonly target: DropTarget } | null;
  point: PointerPoint;
  /** The collections left while the pointer rests, null for none; null before the first pick there. */
  left: Set<CollectionDnd | null> | null;
  /** The app the drag is in. */
  readonly host: DirectFocusHost | undefined;
  readonly unsubscribe: () => void;
  /** Scrolls on while the pointer is held at an edge of a collection. */
  edge: Timer | null;
}

/**
 * The one drag an app can have at a time, shared by its source and drop targets. Each app has its
 * own, however many run in one process.
 */
export class DragState {
  readonly host: DirectFocusHost | undefined;
  session: Session | null = null;
  announcement: { readonly owner: CollectionDnd; readonly text: string } | null = null;
  readonly droppables = new Set<CollectionDnd>();
  /** The target is about to be picked again. */
  repicking = false;
  readonly #listeners = new Set<() => void>();

  constructor(host: DirectFocusHost | undefined) {
    this.host = host;
  }

  emit(): void {
    for (const listener of Array.from(this.#listeners)) listener();
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };
}

const states = new WeakMap<DirectFocusHost, DragState>();

/** The drag of an app; a collection outside any app has one to itself. */
export function dragsOf(host: DirectFocusHost | undefined): DragState {
  const known = host === undefined ? undefined : states.get(host);
  if (known !== undefined) return known;
  const state = new DragState(host);
  if (host !== undefined) states.set(host, state);
  return state;
}
