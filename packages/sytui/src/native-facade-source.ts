import type { NativeOrchestratorSource, NativeOrchestratorSourceCommit } from "./host/index.ts";
import type { FrameSource } from "./host-source.ts";

interface NativeFacadeSourceBoundary {
  readonly source: NativeOrchestratorSource;
  readonly notifySourceCommit: (source: string) => void;
}

export function createNativeFacadeSourceBoundary<State>(options: {
  readonly source: FrameSource<State>;
}): NativeFacadeSourceBoundary {
  let notify: ((commit: NativeOrchestratorSourceCommit) => void) | null = null;
  let unsubscribe: (() => void) | null = null;
  let revision = 0n;
  const notifySourceCommit = (source: string): void => {
    revision += 1n;
    notify?.({
      revision,
      changes: Object.freeze([{ kind: "source", source }]),
    });
  };
  const source: NativeOrchestratorSource = {
    subscribe: (listener) => {
      notify = listener;
      // Frames arrive as root commits; subscribing only keeps the source live for its observers.
      const upstreamUnsubscribe = options.source.subscribe(() => undefined);
      let active = true;
      const remove = (): void => {
        if (!active) return;
        upstreamUnsubscribe();
        active = false;
        if (unsubscribe === remove) unsubscribe = null;
        notify = null;
      };
      unsubscribe = remove;
      return remove;
    },
    whenIdle: () => options.source.whenIdle?.() ?? Promise.resolve(),
    dispose: () => {
      const remove = unsubscribe;
      if (remove === null) {
        notify = null;
        return;
      }
      remove();
    },
  };
  return { source, notifySourceCommit };
}
