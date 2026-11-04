import { createElement, type ReactElement } from "react";
import { NativeSource } from "@sytui/react/_internal/host";
import { createSourceScheduler, type RenderContext, type UIElement } from "sytui";
import type { FrameSource } from "../src/host-source.ts";

/** A native PTY-child screen source with a synchronous state surface. */
export interface NativeStateSource<State> extends FrameSource<State> {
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
  // The source scheduler coalesces notifications, so a render that invalidates
  // its own source cannot starve the event loop.
  const scheduler = createSourceScheduler();
  const publish = (next: State): void => {
    if (disposed || Object.is(next, state)) return;
    state = next;
    scheduler.invalidate("source");
  };
  return {
    getSnapshot: () => state,
    render: options.render,
    subscribe(listener) {
      if (disposed) return () => undefined;
      return scheduler.subscribe(() => listener());
    },
    setState: publish,
    updateState: (updater) => publish(updater(state)),
    dispose() {
      disposed = true;
      scheduler.dispose();
    },
  };
}

/** Embed a native source as the whole React tree of `createHostedApp`. */
export function nativeScreen<State>(source: FrameSource<State>): ReactElement {
  return createElement(NativeSource<State>, { source });
}
