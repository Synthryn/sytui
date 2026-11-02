import * as React from "react";
import type { ReactElement, ReactNode } from "react";
import type { RenderContext } from "@sytui/jsx";

const DEFAULT_CONTEXT: RenderContext = Object.freeze({
  viewport: Object.freeze({ columns: 80, rows: 24 }),
});

/**
 * The render context the host last rendered the root with. Components
 * re-render when the viewport changes. Other host fields, such as a measured
 * scroll reader recreated every frame, are read live from the latest context
 * so they never trigger a render of their own.
 */
export class RenderContextStore {
  #latest: RenderContext = DEFAULT_CONTEXT;
  #snapshot: RenderContext = DEFAULT_CONTEXT;
  readonly #listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly get = (): RenderContext => this.#snapshot;

  /** Record `next`; returns whether components must re-render. */
  update(next: RenderContext): boolean {
    const previous = this.#snapshot.viewport;
    this.#latest = next;
    if (previous.columns === next.viewport.columns && previous.rows === next.viewport.rows) {
      return false;
    }
    this.#snapshot = this.#liveSnapshot(next);
    for (const listener of this.#listeners) listener();
    return true;
  }

  #liveSnapshot(next: RenderContext): RenderContext {
    const snapshot: RenderContext = { viewport: next.viewport };
    for (const key of Object.keys(next)) {
      if (key === "viewport") continue;
      Object.defineProperty(snapshot, key, {
        enumerable: true,
        get: (): unknown => Reflect.get(this.#latest, key),
      });
    }
    return Object.freeze(snapshot);
  }
}

const StoreContext = React.createContext<RenderContextStore | null>(null);

export function RenderContextProvider({
  store,
  children,
}: {
  readonly store: RenderContextStore;
  readonly children?: ReactNode;
}): ReactElement {
  return React.createElement(StoreContext.Provider, { value: store }, children);
}

/**
 * The context the host renders with: the live viewport and any host-supplied
 * fields such as measured scroll. Components re-render when it changes.
 */
export function useRenderContext(): RenderContext {
  const store = React.useContext(StoreContext);
  if (store === null) throw new TypeError("useRenderContext requires a SyTUI React root");
  return React.useSyncExternalStore(store.subscribe, store.get, store.get);
}
