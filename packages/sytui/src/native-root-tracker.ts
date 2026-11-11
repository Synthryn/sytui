import type { SytuiRenderContext, SytuiRenderOutput, SytuiRenderRoot } from "./facade-types.ts";
import type { UIElement } from "./public-types.ts";
import type { NativeRootCommit, NativeRootCommitSource } from "./native-root.ts";
import { createNativeRootLifecycleOutput } from "./native-root-lifecycle.ts";

export function trackNativeRoot(renderRoot: SytuiRenderRoot): Readonly<{
  readonly renderRoot: SytuiRenderRoot;
  readonly subscribe: NativeRootCommitSource["subscribe"];
}> {
  let renderSequence = 0;
  let committedSequence = 0;
  let commitEpoch = 0n;
  const listeners = new Set<(commit: NativeRootCommit) => void>();
  const trackedRoot = (root: UIElement, context: SytuiRenderContext): SytuiRenderOutput => {
    const sequence = ++renderSequence;
    const output = renderRoot(root, context);
    return createNativeRootLifecycleOutput({
      committedSequence: () => committedSequence,
      commitEpoch: () => commitEpoch,
      context,
      listeners,
      output,
      root,
      sequence,
      setCommitEpoch: (epoch) => {
        commitEpoch = epoch;
      },
      setCommittedSequence: (nextSequence) => {
        committedSequence = nextSequence;
      },
    });
  };
  return Object.freeze({
    renderRoot: trackedRoot,
    subscribe: (listener): (() => void) => {
      listeners.add(listener);
      return (): void => {
        listeners.delete(listener);
      };
    },
  });
}
