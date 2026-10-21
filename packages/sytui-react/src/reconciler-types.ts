import type ReactReconciler from "react-reconciler";
import type {
  ReactHostProps,
  ReactHostRoot,
  ReactHostElement,
  ReactHostText,
  ReactPrimitiveHandle,
  ReactHostContext,
} from "./host-types.ts";

type HostConfig = ReactReconciler.HostConfig<
  string,
  ReactHostProps,
  ReactHostRoot,
  ReactHostElement,
  ReactHostText,
  never,
  never,
  never,
  ReactPrimitiveHandle,
  ReactHostContext,
  never,
  ReturnType<typeof setTimeout>,
  null,
  null
> & {
  readonly rendererPackageName: string;
  readonly rendererVersion: string;
  readonly maySuspendCommitInSyncRender: (type: string, props: ReactHostProps) => boolean;
  readonly maySuspendCommitOnUpdate: (
    type: string,
    oldProps: ReactHostProps,
    newProps: ReactHostProps,
  ) => boolean;
  readonly suspendOnActiveViewTransition: (state: unknown, rootContainer: ReactHostRoot) => void;
  readonly getSuspendedCommitReason: (state: unknown, rootContainer: ReactHostRoot) => null;
  readonly bindToConsole: (
    method: "error" | "warn",
    args: readonly unknown[],
    environmentName: string,
  ) => () => void;
  readonly applyViewTransitionName: (...args: readonly unknown[]) => void;
  readonly restoreViewTransitionName: (...args: readonly unknown[]) => void;
  readonly cancelViewTransitionName: (...args: readonly unknown[]) => void;
  readonly cancelRootViewTransitionName: (...args: readonly unknown[]) => void;
  readonly restoreRootViewTransitionName: (...args: readonly unknown[]) => void;
  readonly measureInstance: (...args: readonly unknown[]) => null;
  readonly measureClonedInstance: (...args: readonly unknown[]) => null;
  readonly wasInstanceInViewport: (...args: readonly unknown[]) => false;
  readonly hasInstanceChanged: (...args: readonly unknown[]) => false;
  readonly hasInstanceAffectedParent: (...args: readonly unknown[]) => false;
  readonly startViewTransition: (...args: readonly unknown[]) => null;
  readonly stopViewTransition: (...args: readonly unknown[]) => void;
  readonly addViewTransitionFinishedListener: (...args: readonly unknown[]) => void;
  readonly createViewTransitionInstance: (...args: readonly unknown[]) => {
    readonly name: string;
    readonly paired: false;
  };
};

export type { HostConfig };
