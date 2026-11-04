/** One immutable view of the console: its state plus a revision that moves on any change. */
export interface ConsoleSnapshot<State> {
  readonly state: State;
  /** Increments for state updates and for notifications from external controllers. */
  readonly revision: number;
}

/**
 * The store behind the console component. React reads it with
 * `useSyncExternalStore`; controller notifications call `touch` so surfaces that
 * read controller snapshots while rendering render again.
 */
export interface ConsoleStore<State> {
  getState: () => State;
  getSnapshot: () => ConsoleSnapshot<State>;
  subscribe: (listener: () => void) => () => void;
  /** Replace the state with the updater result and notify subscribers when it changed. */
  update: (updater: (current: State) => State) => void;
  /** Notify subscribers that something outside the state changed. */
  touch: () => void;
  dispose: () => void;
}

export function createConsoleStore<State>(initialState: State): ConsoleStore<State> {
  let snapshot: ConsoleSnapshot<State> = Object.freeze({ state: initialState, revision: 0 });
  let disposed = false;
  const listeners = new Set<() => void>();
  const publish = (state: State): void => {
    snapshot = Object.freeze({ state, revision: snapshot.revision + 1 });
    for (const listener of Array.from(listeners)) listener();
  };
  return {
    getState: () => snapshot.state,
    getSnapshot: () => snapshot,
    subscribe(listener) {
      if (disposed) return () => undefined;
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    update(updater) {
      if (disposed) return;
      const next = updater(snapshot.state);
      if (!Object.is(next, snapshot.state)) publish(next);
    },
    touch() {
      if (!disposed) publish(snapshot.state);
    },
    dispose() {
      disposed = true;
      listeners.clear();
    },
  };
}
