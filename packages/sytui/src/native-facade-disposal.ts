interface DetachedNativeFacadeResources {
  readonly routeBridge: NativeFacadeRouteBridge;
  readonly disposeOrchestrator?: () => Promise<void>;
  readonly disposeSource: () => void;
  readonly disposeReconciler: () => void;
  readonly disposeSession: () => void;
  readonly onError: (error: unknown) => void;
  readonly release: () => void;
}

interface NativeFacadeRouteBridge {
  readonly whenClosed: () => Promise<void>;
  readonly whenSettled: () => Promise<void>;
}

interface NativeFacadeSession {
  readonly isDisposed: () => boolean;
  readonly dispose: () => void;
}

export async function observeNativeFacadeCleanup(
  operation: () => Promise<void>,
  failures: unknown[],
  onError: (error: unknown) => void,
): Promise<void> {
  try {
    await operation();
  } catch (error: unknown) {
    failures.push(error);
    onError(error);
  }
}

export async function awaitNativeFacadeRoute(
  routeBridge: NativeFacadeRouteBridge,
  onError: (error: unknown) => void,
): Promise<boolean> {
  try {
    await routeBridge.whenClosed();
  } catch (error: unknown) {
    onError(error);
    return false;
  }
  try {
    await routeBridge.whenSettled();
  } catch (error: unknown) {
    onError(error);
  }
  return true;
}

export function disposeNativeFacadeSession(
  session: NativeFacadeSession | null,
  onError: (error: unknown) => void,
): void {
  if (session === null) return;
  let disposed = false;
  try {
    disposed = session.isDisposed();
  } catch (error: unknown) {
    onError(error);
  }
  if (disposed) return;
  try {
    session.dispose();
  } catch (error: unknown) {
    onError(error);
  }
}

/** Retain callback-owned resources until an uncancellable route callback settles. */
export function detachNativeFacadeResources(
  resources: DetachedNativeFacadeResources,
): Promise<void> {
  return (async (): Promise<void> => {
    try {
      await resources.routeBridge.whenSettled();
    } catch (error: unknown) {
      resources.onError(error);
    }
    try {
      await resources.disposeOrchestrator?.();
    } catch (error: unknown) {
      resources.onError(error);
    }
    for (const dispose of [
      resources.disposeSource,
      resources.disposeReconciler,
      resources.disposeSession,
    ]) {
      try {
        dispose();
      } catch (error: unknown) {
        resources.onError(error);
      }
    }
    resources.release();
  })();
}
