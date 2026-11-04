import { createElement } from "react";
import { NativeSource } from "@sytui/react/_internal/host";

/**
 * A native screen owning one state value, embedded as the whole React tree of
 * a `runReactApp` run. `view(state, context)` returns a `sytui/ui` element.
 */
export function createNativeScreen({ initialState, view }) {
  let state = initialState;
  const listeners = new Set();
  const source = {
    getSnapshot: () => state,
    render: view,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    updateState(updater) {
      state = updater(state);
      for (const listener of listeners) listener();
    },
    dispose: () => listeners.clear(),
  };
  return {
    element: createElement(NativeSource, { source }),
    updateState: (updater) => source.updateState(updater),
  };
}
