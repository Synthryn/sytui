import type { SytuiApp } from "./facade-types.ts";
import type { NativeFacadeBridge } from "./native-facade.ts";

function nativeError(value: unknown): Error {
  return value instanceof Error
    ? value
    : new Error("native facade operation failed", { cause: value });
}

/** Attach the bridge to every public lifecycle entry without changing its shape. */
export function attachNativeFacade<State>(
  app: SytuiApp<State>,
  bridge: NativeFacadeBridge<State>,
): SytuiApp<State> {
  return Object.freeze({
    get snapshot() {
      return app.snapshot;
    },
    interaction: app.interaction,
    capabilities: app.capabilities,
    keymap: app.keymap,
    styleEnvironment: app.styleEnvironment,
    get lastError() {
      return bridge.lastError ?? app.lastError;
    },
    start: async () => {
      let appStarted = false;
      try {
        const snapshot = await app.start();
        appStarted = true;
        await bridge.start();
        return snapshot;
      } catch (cause: unknown) {
        return closeAfterFailure(app, bridge, cause, undefined, appStarted);
      }
    },
    step: async () => {
      let appStarted = false;
      try {
        await app.start();
        appStarted = true;
        await bridge.start();
        const receipt = await app.step();
        await bridge.flush();
        return receipt;
      } catch (cause: unknown) {
        return closeAfterFailure(app, bridge, cause, undefined, appStarted);
      }
    },
    run: async () => {
      let receipt: Awaited<ReturnType<SytuiApp<State>["run"]>> | null = null;
      let failure: unknown = null;
      let appStarted = false;
      try {
        await app.start();
        appStarted = true;
        await bridge.start();
        const appRun = app.run();
        receipt = await Promise.race([appRun, bridge.waitForFailure()]);
        await bridge.whenIdle();
      } catch (cause: unknown) {
        failure = cause;
      }
      let disposeFailure: unknown = null;
      try {
        await bridge.dispose();
      } catch (cause: unknown) {
        disposeFailure = cause;
      }
      if (failure !== null) {
        return closeAfterFailure(app, bridge, failure, disposeFailure, appStarted);
      }
      if (disposeFailure !== null) throw nativeError(disposeFailure);
      if (receipt === null) throw new Error("native facade run completed without a receipt");
      return receipt;
    },
    close: async () => closeWithBridge(app, bridge, "close"),
    invalidate: async () => {
      let appStarted = false;
      try {
        const receipt = await app.invalidate();
        appStarted = true;
        await bridge.flush();
        return receipt;
      } catch (cause: unknown) {
        return closeAfterFailure(app, bridge, cause, undefined, appStarted);
      }
    },
    whenIdle: async () => {
      try {
        await app.whenIdle();
        await bridge.whenIdle();
      } catch (cause: unknown) {
        return closeAfterFailure(app, bridge, cause, undefined, true);
      }
    },
    dispose: async () => closeWithBridge(app, bridge, "dispose"),
  });
}

async function closeWithBridge<State>(
  app: SytuiApp<State>,
  bridge: NativeFacadeBridge<State>,
  operationName: "close" | "dispose",
): Promise<Awaited<ReturnType<SytuiApp<State>["close"]>>> {
  const failures: unknown[] = [];
  let appOperation: Promise<Awaited<ReturnType<SytuiApp<State>["close"]>>> | undefined;
  try {
    // Close the public lifecycle in the same turn as the native bridge. This
    // stops new interaction admissions while both sides join callbacks and
    // scheduler work, avoiding a teardown gap between the two owners.
    appOperation = operationName === "close" ? app.close() : app.dispose();
  } catch (cause: unknown) {
    failures.push(cause);
  }
  let bridgeOperation: Promise<void> | undefined;
  try {
    bridgeOperation = bridge.dispose();
  } catch (cause: unknown) {
    failures.push(cause);
  }
  let report: Awaited<ReturnType<SytuiApp<State>["close"]>> | undefined;
  if (appOperation !== undefined) {
    try {
      report = await appOperation;
    } catch (cause: unknown) {
      failures.push(cause);
    }
  }
  if (bridgeOperation !== undefined) {
    try {
      await bridgeOperation;
    } catch (cause: unknown) {
      failures.push(cause);
    }
  }
  if (bridge.lastError !== null && !failures.includes(bridge.lastError)) {
    failures.push(bridge.lastError);
  }
  if (report === undefined && failures.length === 0) {
    throw new Error("native facade close completed without a report");
  }
  if (failures.length === 1) throw nativeError(failures[0]);
  if (failures.length > 1) throw new AggregateError(failures, "native facade close failed");
  if (report === undefined) throw new Error("native facade close completed without a report");
  return report;
}

async function closeAfterFailure<State>(
  app: SytuiApp<State>,
  bridge: NativeFacadeBridge<State>,
  primary: unknown,
  priorCleanupFailure?: unknown,
  cleanupApp = false,
): Promise<never> {
  const failures: unknown[] = [primary];
  if (priorCleanupFailure !== undefined && priorCleanupFailure !== null) {
    failures.push(priorCleanupFailure);
  }
  let appOperation: Promise<Awaited<ReturnType<SytuiApp<State>["dispose"]>>> | undefined;
  if (cleanupApp) {
    try {
      if (app.snapshot.state !== "closed") {
        // Begin public cleanup before awaiting native teardown so its lifecycle
        // signal can cancel callbacks that the native route is joining.
        appOperation = app.dispose();
      }
    } catch (cause: unknown) {
      failures.push(cause);
    }
  }
  let bridgeOperation: Promise<void> | undefined;
  try {
    bridgeOperation = bridge.dispose();
  } catch (cause: unknown) {
    failures.push(cause);
  }
  if (bridgeOperation !== undefined) {
    try {
      await bridgeOperation;
    } catch (cause: unknown) {
      failures.push(cause);
    }
  }
  if (appOperation !== undefined) {
    try {
      const report = await appOperation;
      if (report.outcome !== "closed") {
        failures.push(new Error(`native facade app cleanup ended ${report.outcome}`));
      }
    } catch (cause: unknown) {
      failures.push(cause);
    }
  }
  if (failures.length === 1) throw nativeError(failures[0]);
  throw new AggregateError(failures, "native facade failed");
}
