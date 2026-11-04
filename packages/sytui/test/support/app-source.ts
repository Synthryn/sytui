import type { AppSource, RenderContext, UIElement } from "@sytui/jsx";
import type {
  SytuiSourceChange,
  SytuiSourceChangeKind,
  SytuiSourceCommit,
  SytuiSourceScheduler,
  SytuiSourceTransaction,
} from "../../src/index.ts";
import { createSourceScheduler } from "../../src/source-scheduler.ts";

/**
 * Test-only native source with a synchronous state surface. Applications build
 * UI with `createReactApp`; this exists to drive the internal source host and
 * `NativeSource` embedding with a known source contract.
 */
export interface TestAppSource<State> extends AppSource<State> {
  readonly scheduler: SytuiSourceScheduler;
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

export interface TestAppSourceOptions<State> {
  readonly initialState: State;
  readonly render: (state: State, context?: RenderContext) => UIElement;
}

export function createAppSource<State>(options: TestAppSourceOptions<State>): TestAppSource<State> {
  let state = options.initialState;
  let disposed = false;
  const scheduler = createSourceScheduler();
  const source: TestAppSource<State> = {
    scheduler,
    getSnapshot: (): State => state,
    render: (snapshot: State, context?: RenderContext): UIElement =>
      options.render(snapshot, context),
    subscribe: (listener: () => void): (() => void) => {
      if (disposed) return () => undefined;
      return scheduler.subscribe(() => listener());
    },
    setState: (next: State): void => {
      if (disposed) return;
      if (Object.is(next, state)) return;
      state = next;
      scheduler.invalidate("source");
    },
    updateState: (updater: (current: State) => State): void => {
      if (disposed) return;
      const nextState = updater(state);
      if (Object.is(nextState, state)) return;
      state = nextState;
      scheduler.invalidate("source");
    },
    beginTransaction: (): SytuiSourceTransaction => {
      const previous = state;
      return scheduler.beginTransaction(() => {
        state = previous;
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
    },
  };

  return Object.freeze(source);
}

/** A static element or a viewport-aware element factory. */
export function staticSource(
  element: UIElement | ((context?: RenderContext) => UIElement),
): TestAppSource<null> {
  return createAppSource({
    initialState: null,
    render: (_state: null, context?: RenderContext): UIElement =>
      typeof element === "function" ? element(context) : element,
  });
}
