import type { SytuiRenderContext, SytuiRenderOutput, SytuiRenderRoot } from "./facade-types.ts";
import type { UIElement } from "./public-types.ts";
import type { NativeRootCommit, NativeRootCommitSource } from "./native-root.ts";

type NativeRootListener = (commit: NativeRootCommit) => void;

function notifyNativeRoot(
  listeners: ReadonlySet<NativeRootListener>,
  commit: NativeRootCommit,
): unknown[] {
  const failures: unknown[] = [];
  for (const listener of listeners) {
    try {
      listener(commit);
    } catch (cause: unknown) {
      failures.push(cause);
    }
  }
  return failures;
}

function notifyNativeRootAbort(
  listeners: ReadonlySet<NativeRootListener>,
  createCommit: (phase: NativeRootCommit["phase"], epoch: bigint) => NativeRootCommit,
  epoch: bigint,
): unknown[] {
  return notifyNativeRoot(listeners, createCommit("aborted", epoch));
}

function throwFailures(message: string, failures: readonly unknown[]): never {
  if (failures.length === 1) {
    const [failure] = failures;
    if (failure instanceof Error) throw failure;
    throw new Error(message, { cause: failure });
  }
  throw new AggregateError(failures, message);
}

export function trackNativeRoot(renderRoot: SytuiRenderRoot): Readonly<{
  readonly renderRoot: SytuiRenderRoot;
  readonly rootProvider: () => UIElement | null;
  readonly subscribe: NativeRootCommitSource["subscribe"];
}> {
  let latestRoot: UIElement | null = null;
  let renderSequence = 0;
  let committedSequence = 0;
  let commitEpoch = 0n;
  const listeners = new Set<(commit: NativeRootCommit) => void>();
  const trackedRoot = (root: UIElement, context: SytuiRenderContext): SytuiRenderOutput => {
    const sequence = ++renderSequence;
    const output = renderRoot(root, context);
    let preparedCommit: NativeRootCommit | null = null;
    let lifecycle: "new" | "prepared" | "stale" | "committed" | "aborted" = "new";
    let prepareCalled = false;
    let commitStarted = false;
    const createCommit = (phase: NativeRootCommit["phase"], epoch: bigint): NativeRootCommit =>
      Object.freeze({
        artifacts: output.artifacts,
        epoch,
        phase,
        frameId: output.frame.frameId,
        root,
        viewport: context.interaction.viewport,
      });
    return Object.freeze({
      ...output,
      onPrepare: (): void => {
        if (prepareCalled || lifecycle !== "new") return;
        prepareCalled = true;
        try {
          output.onPrepare?.();
        } catch (cause: unknown) {
          lifecycle = "aborted";
          const failures: unknown[] = [cause];
          try {
            output.onAbort?.();
          } catch (abortCause: unknown) {
            failures.push(abortCause);
          }
          throwFailures("native root preparation failed", failures);
        }
        if (lifecycle !== "new") return;
        if (sequence <= committedSequence) {
          lifecycle = "stale";
          return;
        }
        commitEpoch += 1n;
        const commit = createCommit("prepared", commitEpoch);
        preparedCommit = commit;
        lifecycle = "prepared";
        const failures = notifyNativeRoot(listeners, commit);
        if (failures.length === 0) return;
        preparedCommit = null;
        lifecycle = "aborted";
        try {
          output.onAbort?.();
        } catch (abortCause: unknown) {
          failures.push(abortCause);
        }
        failures.push(...notifyNativeRootAbort(listeners, createCommit, commit.epoch));
        throwFailures("native root preparation aborted", failures);
      },
      onAbort: (): void => {
        if (lifecycle === "aborted" || lifecycle === "committed" || commitStarted) return;
        const aborted = preparedCommit;
        preparedCommit = null;
        lifecycle = "aborted";
        const failures: unknown[] = [];
        try {
          output.onAbort?.();
        } catch (cause: unknown) {
          failures.push(cause);
        }
        if (aborted !== null) {
          failures.push(...notifyNativeRootAbort(listeners, createCommit, aborted.epoch));
        }
        if (failures.length > 0) throwFailures("native root abort failed", failures);
      },
      onCommit: (): void => {
        if (lifecycle === "aborted" || lifecycle === "committed" || commitStarted) return;
        commitStarted = true;
        try {
          output.onCommit?.();
        } catch (cause: unknown) {
          const failures: unknown[] = [cause];
          const prepared = preparedCommit;
          preparedCommit = null;
          lifecycle = "aborted";
          try {
            output.onAbort?.();
          } catch (abortCause: unknown) {
            failures.push(abortCause);
          }
          if (prepared !== null) {
            failures.push(...notifyNativeRootAbort(listeners, createCommit, prepared.epoch));
          }
          throwFailures("native root commit failed", failures);
        }
        const prepared = preparedCommit;
        preparedCommit = null;
        lifecycle = "committed";
        if (sequence <= committedSequence) return;
        committedSequence = sequence;
        latestRoot = root;
        const commit =
          prepared === null
            ? createCommit("committed", ++commitEpoch)
            : createCommit("committed", prepared.epoch);
        const failures = notifyNativeRoot(listeners, commit);
        if (failures.length > 0) {
          // The wrapped render has already committed. A listener failure is
          // fatal to the observer, but must not roll back the published root.
          throwFailures("native root commit notification failed", failures);
        }
      },
    });
  };
  return Object.freeze({
    renderRoot: trackedRoot,
    rootProvider: () => latestRoot,
    subscribe: (listener): (() => void) => {
      listeners.add(listener);
      return (): void => {
        listeners.delete(listener);
      };
    },
  });
}
