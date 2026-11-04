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
 * so they never trigger a render of their own, with one exception: a field
 * read outside a host frame comes from the previous frame's context, so the
 * components that read it render again in the next frame, against that
 * frame's context. A host whose lookups resolve against its latest state (the
 * facade's `measuredScrollFor`) makes that eager read current; a host whose
 * lookups are frame-bound relies on the re-render.
 */
type RenderMode = "idle" | "frame" | "eager";

export class RenderContextStore {
  #latest: RenderContext = DEFAULT_CONTEXT;
  #snapshot: RenderContext = DEFAULT_CONTEXT;
  #fields = "";
  #mode: RenderMode = "idle";
  #staleRead = false;
  readonly #listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly get = (): RenderContext => this.#snapshot;

  /**
   * Run React's `render` as part of a host frame (the context last recorded by
   * `update`) or as an eager render outside any frame. Host fields read by an
   * eager render are the previous frame's.
   */
  runRender(mode: "frame" | "eager", render: () => void): void {
    const previous = this.#mode;
    if (mode === "eager" && previous !== "idle") {
      render();
      return;
    }
    this.#mode = mode;
    try {
      render();
    } finally {
      this.#mode = previous;
    }
  }

  /** Record `next`; returns whether components must re-render. */
  update(next: RenderContext): boolean {
    const previous = this.#snapshot.viewport;
    this.#latest = next;
    // A host field appearing or disappearing needs a new snapshot, since the
    // snapshot exposes only the fields of the context it was built from.
    const fields = Object.keys(next).toSorted().join();
    const stale = this.#staleRead;
    this.#staleRead = false;
    if (
      previous.columns === next.viewport.columns &&
      previous.rows === next.viewport.rows &&
      fields === this.#fields &&
      !stale
    ) {
      return false;
    }
    this.#fields = fields;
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
        get: (): unknown => {
          if (this.#mode === "eager") this.#staleRead = true;
          return Reflect.get(this.#latest, key);
        },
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
 *
 * The root is host-neutral, so the default type is the `@sytui/jsx` context.
 * An app running under the `sytui` facade names the precise host type once,
 * `useRenderContext<RenderContext>()` with `RenderContext` from `sytui`,
 * instead of casting the result; the facade renders the root with that type.
 */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the caller names the host context the root renders with
export function useRenderContext<Context extends RenderContext = RenderContext>(): Context {
  const store = React.useContext(StoreContext);
  if (store === null) throw new TypeError("useRenderContext requires a SyTUI React root");
  // The store holds whatever context the owning host rendered with; the caller
  // names the host's context type, which must extend the jsx context.
  return React.useSyncExternalStore(store.subscribe, store.get, store.get) as Context;
}

/**
 * Request keyboard focus for a node, such as the field a search result names.
 * The host applies the request when the next frame commits, if the node is
 * eligible then (an open modal excludes nodes outside it) and the user has not
 * moved focus since the call. It is safe during render and in effects, and the
 * host renders a frame for it. `nodeId` is the explicit `id` of the element or
 * the canonical decimal id from an action context.
 */
export function useFocusRequest(): (nodeId: bigint | string) => void {
  const context = useRenderContext();
  return React.useCallback(
    (nodeId) => {
      const request = context.requestFocus;
      if (request === undefined) {
        throw new TypeError("this host does not accept focus requests");
      }
      request(typeof nodeId === "bigint" ? nodeId : BigInt(nodeId));
    },
    [context],
  );
}
