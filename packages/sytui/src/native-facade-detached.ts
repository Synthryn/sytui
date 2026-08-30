import type { NativeInteractionRouteBridge } from "@sytui/host-node";
import {
  detachNativeFacadeResources,
  type NativeFacadeDisposalStatus,
} from "./native-facade-disposal.ts";

export interface NativeFacadeDetachedDisposalOptions {
  readonly routeBridge: NativeInteractionRouteBridge;
  readonly disposeOrchestrator?: () => Promise<void>;
  readonly disposeSource: () => void;
  readonly disposeReconciler: () => void;
  readonly disposeSession: () => boolean;
  readonly onError: (error: unknown) => void;
  readonly onFailure: (routeSettled: boolean) => void;
  readonly onRouteSettled?: (error: unknown) => void;
  readonly onStatus: (status: Extract<NativeFacadeDisposalStatus, "complete" | "failed">) => void;
  readonly release: () => void;
}

export function detachNativeFacadeResourcesWithStatus(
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
    disposeSession: () => {
      if (!options.disposeSession()) markFailure();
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
