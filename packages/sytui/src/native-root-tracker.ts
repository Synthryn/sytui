import type { SytuiRenderContext, SytuiRenderOutput, SytuiRenderRoot } from "./facade-types.ts";
import type { UIElement } from "./public-types.ts";
import type { NativeRootCommit, NativeRootCommitSource } from "./native-root.ts";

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
    let prepared = false;
    return Object.freeze({
      ...output,
      onPrepare: (): void => {
        output.onPrepare?.();
        if (sequence <= committedSequence || prepared) return;
        prepared = true;
        const commit = Object.freeze({
          artifacts: output.artifacts,
          epoch: commitEpoch + 1n,
          phase: "prepared" as const,
          frameId: output.frame.frameId,
          root,
          viewport: context.interaction.viewport,
        });
        for (const listener of listeners) listener(commit);
      },
      onAbort: (): void => {
        try {
          output.onAbort?.();
        } finally {
          prepared = false;
        }
      },
      onCommit: (): void => {
        output.onCommit?.();
        if (sequence <= committedSequence) return;
        committedSequence = sequence;
        prepared = false;
        latestRoot = root;
        commitEpoch += 1n;
        const commit = Object.freeze({
          artifacts: output.artifacts,
          epoch: commitEpoch,
          phase: "committed" as const,
          frameId: output.frame.frameId,
          root,
          viewport: context.interaction.viewport,
        });
        for (const listener of listeners) listener(commit);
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
