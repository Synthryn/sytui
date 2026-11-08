import type { SytuiRenderContext, SytuiRenderOutput } from "./facade-types.ts";
import type { UIElement } from "./public-types.ts";
import type { NativeRootCommit } from "./native-root.ts";
import { isNativeError } from "./native-safe.ts";

type NativeRootListener = (commit: NativeRootCommit) => void;

export interface NativeRootLifecycleOptions {
  readonly committedSequence: () => number;
  readonly commitEpoch: () => bigint;
  readonly context: SytuiRenderContext;
  readonly listeners: ReadonlySet<NativeRootListener>;
  readonly output: SytuiRenderOutput;
  readonly root: UIElement;
  readonly sequence: number;
  readonly setCommitEpoch: (epoch: bigint) => void;
  readonly setCommittedSequence: (sequence: number) => void;
  readonly setLatestRoot: (root: UIElement) => void;
}

export function createNativeRootLifecycleOutput(
  options: NativeRootLifecycleOptions,
): SytuiRenderOutput {
  const { context, listeners, output, root, sequence } = options;
  let preparedCommit: NativeRootCommit | null = null;
  let lifecycle: "new" | "prepared" | "stale" | "committed" | "aborted" = "new";
  let prepareCalled = false;
  let commitStarted = false;
  const createCommit = (phase: NativeRootCommit["phase"], epoch: bigint): NativeRootCommit =>
    Object.freeze({
      artifacts: output.artifacts,
      epoch,
      phase,
      ...(output.frame === undefined
        ? output.nativeFrameId === undefined
          ? {}
          : { frameId: output.nativeFrameId }
        : { frameId: output.frame.frameId }),
      ...(output.nativeRoot === undefined ? {} : { nativeRoot: output.nativeRoot }),
      ...(output.direct === undefined ? {} : { direct: output.direct }),
      ...nativeRootCommitMetadata(output),
      root,
      ...(output.targetIdentities === undefined
        ? {}
        : { targetIdentities: output.targetIdentities }),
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
      if (sequence <= options.committedSequence()) {
        lifecycle = "stale";
        return;
      }
      const epoch = options.commitEpoch() + 1n;
      options.setCommitEpoch(epoch);
      const commit = createCommit("prepared", epoch);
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
      if (sequence <= options.committedSequence()) return;
      options.setCommittedSequence(sequence);
      options.setLatestRoot(root);
      const commit =
        prepared === null
          ? createCommit("committed", options.commitEpoch() + 1n)
          : createCommit("committed", prepared.epoch);
      if (prepared === null) options.setCommitEpoch(commit.epoch);
      const failures = notifyNativeRoot(listeners, commit);
      if (failures.length > 0) {
        // The wrapped render has already committed. A listener failure is
        // fatal to the observer, but must not roll back the published root.
        throwFailures("native root commit notification failed", failures);
      }
    },
  });
}

function nativeRootCommitMetadata(
  output: SytuiRenderOutput,
): Pick<NativeRootCommit, "scene" | "syntheticNodeIds"> {
  return Object.freeze({
    ...(output.scene === undefined ? {} : { scene: output.scene }),
    ...(output.syntheticNodeIds === undefined ? {} : { syntheticNodeIds: output.syntheticNodeIds }),
  });
}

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
    if (isNativeError(failure)) throw failure;
    throw new Error(message, { cause: failure });
  }
  throw new AggregateError(failures, message);
}
