import type { SytuiRenderContext, SytuiRenderOutput, SytuiRenderRoot } from "./facade-types.ts";
import type { UIElement } from "./public-types.ts";
import type { NativeRootCommit, NativeRootCommitSource } from "./native-root.ts";

type NativeRootListener = (commit: NativeRootCommit) => void;

function notifyNativeRoot(
  listeners: ReadonlySet<NativeRootListener>,
  commit: NativeRootCommit,
): void {
  for (const listener of listeners) listener(commit);
}

function notifyNativeRootAbort(
  listeners: ReadonlySet<NativeRootListener>,
  createCommit: (phase: NativeRootCommit["phase"], epoch: bigint) => NativeRootCommit,
  epoch: bigint,
): void {
  try {
    notifyNativeRoot(listeners, createCommit("aborted", epoch));
  } catch (cause: unknown) {
    throw cause instanceof Error
      ? cause
      : new Error("native root abort notification failed", { cause });
  }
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
        output.onPrepare?.();
        if (sequence <= committedSequence || preparedCommit !== null) return;
        commitEpoch += 1n;
        const commit = createCommit("prepared", commitEpoch);
        preparedCommit = commit;
        try {
          notifyNativeRoot(listeners, commit);
        } catch (cause: unknown) {
          preparedCommit = null;
          try {
            notifyNativeRootAbort(listeners, createCommit, commit.epoch);
          } catch (abortCause: unknown) {
            throw new AggregateError([cause, abortCause], "native root preparation aborted", {
              cause: abortCause,
            });
          }
          throw cause instanceof Error
            ? cause
            : new Error("native root preparation failed", { cause });
        }
      },
      onAbort: (): void => {
        const aborted = preparedCommit;
        preparedCommit = null;
        let failure: unknown = null;
        try {
          output.onAbort?.();
        } catch (cause: unknown) {
          failure = cause;
        }
        if (aborted !== null) {
          try {
            notifyNativeRootAbort(listeners, createCommit, aborted.epoch);
          } catch (cause: unknown) {
            failure =
              failure === null
                ? cause
                : new AggregateError([failure, cause], "native root abort notification failed", {
                    cause,
                  });
          }
        }
        if (failure !== null) {
          if (failure instanceof Error) throw failure;
          throw new Error("native root abort failed", { cause: failure });
        }
      },
      onCommit: (): void => {
        output.onCommit?.();
        if (sequence <= committedSequence) {
          const stale = preparedCommit;
          preparedCommit = null;
          if (stale !== null) notifyNativeRootAbort(listeners, createCommit, stale.epoch);
          return;
        }
        const prepared = preparedCommit;
        preparedCommit = null;
        committedSequence = sequence;
        latestRoot = root;
        const commit =
          prepared === null
            ? createCommit("committed", ++commitEpoch)
            : createCommit("committed", prepared.epoch);
        try {
          notifyNativeRoot(listeners, commit);
        } catch (cause: unknown) {
          if (prepared !== null) {
            try {
              notifyNativeRootAbort(listeners, createCommit, prepared.epoch);
            } catch (abortCause: unknown) {
              throw new AggregateError([cause, abortCause], "native root commit aborted", {
                cause: abortCause,
              });
            }
          }
          throw cause instanceof Error ? cause : new Error("native root commit failed", { cause });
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
