import type { NativeScreenSource, RenderContext, UIElement } from "sytui";

/** A native screen source owning one immutable state value. */
export interface StateSource<State> extends NativeScreenSource<State> {
  /** Replace the state with the updater result and notify subscribers. */
  updateState(updater: (current: State) => State): void;
}

/**
 * Create the state store behind a native screen. React applications embed the
 * result with `NativeSource`; controller sources wrap it for batched updates.
 */
export function createStateSource<State>(options: {
  readonly initialState: State;
  readonly render: (state: State, context?: RenderContext) => UIElement;
}): StateSource<State> {
  let state = options.initialState;
  let disposed = false;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => state,
    render: (snapshot, context) => options.render(snapshot, context),
    subscribe(listener) {
      if (disposed) return () => undefined;
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    updateState(updater) {
      if (disposed) return;
      const next = updater(state);
      if (Object.is(next, state)) return;
      state = next;
      for (const listener of listeners) listener();
    },
    dispose() {
      disposed = true;
      listeners.clear();
    },
  };
}
