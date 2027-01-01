import { omitUndefined } from "./runtime/optional.ts";
import type { NativeInteractionRouteBridge } from "./host/index.ts";
import {
  detachNativeFacadeResources,
  disposeNativeFacadeSession,
  type NativeFacadeDisposalStatus,
} from "./native-facade-disposal.ts";

interface NativeFacadeDetachedDisposalOptions {
  readonly routeBridge: NativeInteractionRouteBridge;
  readonly disposeOrchestrator?: () => Promise<void>;
  readonly disposeSource: () => void;
  readonly disposeReconciler: () => void;
  readonly disposeSession: () => Promise<boolean>;
  readonly onError: (error: unknown) => void;
  readonly onFailure: (routeSettled: boolean) => void;
  readonly onRouteSettled?: (error: unknown) => void;
  readonly onStatus: (status: Extract<NativeFacadeDisposalStatus, "complete" | "failed">) => void;
  readonly release: () => void;
}

interface NativeFacadeDetachedSession {
  readonly isDisposed: () => boolean;
  readonly dispose: () => void;
}

interface NativeFacadeDetachedOrchestrator {
  readonly disposeAsync: () => Promise<void>;
}

interface NativeFacadeDetachedReconciler {
  readonly dispose: () => void;
}

export interface NativeFacadeDetachedBridgeOptions {
  readonly routeBridge: NativeInteractionRouteBridge;
  readonly orchestrator: NativeFacadeDetachedOrchestrator | null;
  readonly reconciler: NativeFacadeDetachedReconciler | null;
  readonly session: NativeFacadeDetachedSession | null;
  readonly disposeSource: () => void;
  readonly onError: (error: unknown) => void;
  readonly onFailure: (routeSettled: boolean) => void;
  readonly onRouteSettled?: (error: unknown) => void;
  readonly onStatus: (status: Extract<NativeFacadeDisposalStatus, "complete" | "failed">) => void;
  readonly clearOrchestratorIfCurrent: (orchestrator: NativeFacadeDetachedOrchestrator) => void;
  readonly clearReconcilerIfCurrent: (reconciler: NativeFacadeDetachedReconciler) => void;
  readonly clearSessionIfCurrent: (session: NativeFacadeDetachedSession) => void;
  readonly release: () => void;
}

export function detachNativeFacadeBridgeResources(
  options: NativeFacadeDetachedBridgeOptions,
): Promise<void> {
  const { orchestrator, reconciler, session } = options;
  return detachNativeFacadeResourcesWithStatus(
    omitUndefined({
      routeBridge: options.routeBridge,
      ...(orchestrator === null
        ? {}
        : {
            disposeOrchestrator: async () => {
              await orchestrator.disposeAsync();
              options.clearOrchestratorIfCurrent(orchestrator);
            },
          }),
      disposeSource: options.disposeSource,
      disposeReconciler: () => {
        reconciler?.dispose();
        if (reconciler !== null) options.clearReconcilerIfCurrent(reconciler);
      },
      disposeSession: async () => {
        let reportedFailure = false;
        const disposed = await disposeNativeFacadeSession(session, (error: unknown) => {
          reportedFailure = true;
          options.onError(error);
        });
        if (disposed && !reportedFailure && session !== null) {
          options.clearSessionIfCurrent(session);
        }
        return disposed && !reportedFailure;
      },
      onError: options.onError,
      onFailure: options.onFailure,
      onRouteSettled: options.onRouteSettled,
      onStatus: options.onStatus,
      release: options.release,
    }),
  );
}

function detachNativeFacadeResourcesWithStatus(
  options: NativeFacadeDetachedDisposalOptions,
): Promise<void> {
  let routeSettled = false;
  let detachedComplete = false;
  let detachedFailure = false;
  const markFailure = (): void => {
    detachedFailure = true;
    options.onFailure(routeSettled);
  };
  const updateStatus = (): void => {
    if (!routeSettled || !detachedComplete) return;
    try {
      options.onStatus(detachedFailure ? "failed" : "complete");
    } catch (error: unknown) {
      markFailure();
      try {
        options.onError(error);
      } catch {
        // Error observers cannot prevent detached cleanup from settling.
      }
    }
  };
  const routeSettledCallback = (error: unknown): void => {
    routeSettled = true;
    if (error !== null) markFailure();
    options.onRouteSettled?.(error);
    updateStatus();
  };
  const operation = detachNativeFacadeResources({
    routeBridge: options.routeBridge,
    ...(options.disposeOrchestrator === undefined
      ? {}
      : { disposeOrchestrator: options.disposeOrchestrator }),
    disposeSource: options.disposeSource,
    disposeReconciler: options.disposeReconciler,
    disposeSession: async () => {
      if (!(await options.disposeSession())) markFailure();
    },
    onError: options.onError,
    onFailure: markFailure,
    onRouteSettled: routeSettledCallback,
    release: options.release,
  });
  void operation.then(
    () => {
      detachedComplete = true;
      updateStatus();
      return undefined;
    },
    () => {
      detachedComplete = true;
      markFailure();
      updateStatus();
      return undefined;
    },
  );
  return operation;
}
