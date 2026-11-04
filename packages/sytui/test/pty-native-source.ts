import { createElement, type ReactElement } from "react";
import { NativeSource } from "@sytui/react";
import type { AppSource, RenderContext, UIElement } from "sytui";

/** A native PTY-child screen source with a synchronous state surface. */
export interface NativeStateSource<State> extends AppSource<State> {
  setState(next: State): void;
  updateState(updater: (current: State) => State): void;
}

/** One state value, `setState`/`updateState`, and the host's `render(state, context)`. */
export function createNativeStateSource<State>(options: {
  readonly initialState: State;
  readonly render: (state: State, context?: RenderContext) => UIElement;
}): NativeStateSource<State> {
  let state = options.initialState;
  let disposed = false;
  const listeners = new Set<() => void>();
  const publish = (next: State): void => {
    if (disposed || Object.is(next, state)) return;
    state = next;
    for (const listener of listeners) listener();
  };
  return {
    getSnapshot: () => state,
    render: options.render,
    subscribe(listener) {
      if (disposed) return () => undefined;
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    setState: publish,
    updateState: (updater) => publish(updater(state)),
    dispose() {
      disposed = true;
      listeners.clear();
    },
  };
}

/** Embed a native source as the whole React tree of `createReactApp`. */
export function nativeScreen<State>(source: AppSource<State>): ReactElement {
  return createElement(NativeSource<State>, { source });
}
