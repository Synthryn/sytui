import type { NativeOrchestratorSource, NativeOrchestratorSourceCommit } from "@sytui/host-node";
import type { NativeRootCommitSource } from "./native-root.ts";
import type { FrameSource } from "./frame-producer.ts";

interface SourceWithIdle<State> extends FrameSource<State> {
  readonly whenIdle?: () => Promise<void>;
}

interface NativeFacadeSourceBoundaryOptions<State> {
  readonly source: SourceWithIdle<State>;
  readonly rootCommitSource: NativeRootCommitSource | undefined;
  readonly isDisposed: () => boolean;
  readonly requestBackgroundDrain: () => void;
}

interface NativeFacadeSourceBoundary {
  readonly source: NativeOrchestratorSource;
  readonly notifySourceCommit: (source: string) => void;
}

export function createNativeFacadeSourceBoundary<State>(
  options: NativeFacadeSourceBoundaryOptions<State>,
): NativeFacadeSourceBoundary {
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
      const upstreamUnsubscribe = options.source.subscribe(() => {
        if (options.isDisposed()) return;
        if (options.rootCommitSource === undefined) {
          notifySourceCommit("public");
          options.requestBackgroundDrain();
        }
      });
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
