import type { ReactNode } from "react";
import type { UIActionRegistry } from "../../src/jsx/index.ts";
import { createDirectAppAssembly } from "../../src/direct-app-assembly.ts";
import type { FrameSource } from "../../src/host-source.ts";

// Direct source with a synchronous state surface: every state change renders the React tree again.
export interface TestFrameSource<State> extends FrameSource<State> {
  // Pass as the app's `actions`.
  readonly actions: UIActionRegistry;
  setState(next: State): void;
  updateState(updater: (current: State) => State): void;
  invalidate(): void;
}

export interface TestFrameSourceOptions<State> {
  readonly initialState: State;
  readonly render: (state: State) => ReactNode;
}

export function createTestFrameSource<State>(
  options: TestFrameSourceOptions<State>,
): TestFrameSource<State> {
  let state = options.initialState;
  let disposed = false;
  const listeners = new Set<() => void>();
  const assembly = createDirectAppAssembly({});
  const draw = (): void => assembly.render(options.render(state));
  const invalidate = (): void => {
    for (const listener of new Set(listeners)) listener();
  };
  draw();
  const setState = (next: State): void => {
    if (disposed || Object.is(next, state)) return;
    state = next;
    draw();
    invalidate();
  };
  return Object.freeze({
    ...assembly.source,
    render: (_state, context) => assembly.source.render(null, context),
    actions: assembly.actionRegistry,
    getSnapshot: (): State => state,
    subscribe: (listener: () => void): (() => void) => {
      if (disposed) return () => undefined;
      const unsubscribeDirect = assembly.source.subscribe(listener);
      listeners.add(listener);
      return () => {
        unsubscribeDirect();
        listeners.delete(listener);
      };
    },
    setState,
    updateState: (updater: (current: State) => State): void => {
      if (!disposed) setState(updater(state));
    },
    invalidate,
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      listeners.clear();
      assembly.source.dispose();
    },
  } satisfies TestFrameSource<State>);
}

export function staticSource(element: ReactNode): TestFrameSource<null> {
  return createTestFrameSource({ initialState: null, render: () => element });
}
