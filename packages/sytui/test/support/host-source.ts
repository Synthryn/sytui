import type { ReactNode } from "react";
import type { UIActionRegistry } from "../../src/jsx/index.ts";
import { createDirectAppAssembly } from "../../src/direct-app-assembly.ts";
import type {
  SytuiSourceChange,
  SytuiSourceChangeKind,
  SytuiSourceCommit,
  SytuiSourceScheduler,
  SytuiSourceTransaction,
} from "../../src/index.ts";
import type { FrameSource } from "../../src/host-source.ts";
import { createSourceScheduler } from "../../src/source-scheduler.ts";

/**
 * Test-only direct source with a synchronous state surface: every state change
 * renders the React tree again. Applications build UI with `run`; this drives
 * the internal source host with a known source contract.
 */
export interface TestFrameSource<State> extends FrameSource<State> {
  readonly scheduler: SytuiSourceScheduler;
  /** The action registry of the React root; pass it as the app's `actions`. */
  readonly actions: UIActionRegistry;
  setState(next: State): void;
  updateState(updater: (current: State) => State): void;
  beginTransaction(): SytuiSourceTransaction;
  transaction<Value>(run: () => Value): Value;
  runTransaction<Value>(run: () => Value): Value;
  batch<Value>(run: () => Value): Value;
  invalidate(change?: SytuiSourceChange | SytuiSourceChangeKind): void;
  flush(): SytuiSourceCommit | null;
  whenIdle(): Promise<void>;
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
  const scheduler = createSourceScheduler();
  const assembly = createDirectAppAssembly({});
  const draw = (): void => assembly.render(options.render(state));
  draw();
  const source: TestFrameSource<State> = {
    ...assembly.source,
    render: (_state, context) => assembly.source.render(null, context),
    scheduler,
    actions: assembly.actionRegistry,
    getSnapshot: (): State => state,
    subscribe: (listener: () => void): (() => void) => {
      if (disposed) return () => undefined;
      const unsubscribeDirect = assembly.source.subscribe(listener);
      const unsubscribeScheduler = scheduler.subscribe(() => listener());
      return () => {
        unsubscribeDirect();
        unsubscribeScheduler();
      };
    },
    setState: (next: State): void => {
      if (disposed) return;
      if (Object.is(next, state)) return;
      state = next;
      draw();
      scheduler.invalidate("source");
    },
    updateState: (updater: (current: State) => State): void => {
      if (disposed) return;
      const nextState = updater(state);
      if (Object.is(nextState, state)) return;
      state = nextState;
      draw();
      scheduler.invalidate("source");
    },
    beginTransaction: (): SytuiSourceTransaction => {
      const previous = state;
      return scheduler.beginTransaction(() => {
        state = previous;
        draw();
      });
    },
    transaction: <Value>(run: () => Value): Value => {
      const transaction = source.beginTransaction();
      try {
        const value = run();
        transaction.commit();
        return value;
      } catch (cause: unknown) {
        if (transaction.active) transaction.rollback();
        throw cause;
      }
    },
    batch: <Value>(run: () => Value): Value => source.transaction(run),
    runTransaction: <Value>(run: () => Value): Value => source.transaction(run),
    invalidate: (change): void => scheduler.invalidate(change),
    flush: (): SytuiSourceCommit | null => scheduler.flush(),
    whenIdle: (): Promise<void> => scheduler.whenIdle(),
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      scheduler.dispose();
      assembly.source.dispose();
    },
  };

  return Object.freeze(source);
}

/** A static React tree. */
export function staticSource(element: ReactNode): TestFrameSource<null> {
  return createTestFrameSource({ initialState: null, render: () => element });
}

/**
 * Invalidate `source` whenever any controller notifies, the way a React
 * component subscribed with `useSyncExternalStore` renders again. Disposing the
 * returned source also releases the controller subscriptions.
 */
export function connectControllers<State>(
  source: TestFrameSource<State>,
  controllers: Readonly<Record<string, { subscribe(listener: () => void): () => void }>>,
): TestFrameSource<State> {
  const unsubscribers = Object.values(controllers).map((controller) =>
    controller.subscribe(() => source.invalidate("controller")),
  );
  return Object.freeze({
    ...source,
    dispose: (): void => {
      for (const unsubscribe of unsubscribers) unsubscribe();
      source.dispose();
    },
  });
}
