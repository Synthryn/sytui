import type { SytuiApp, SytuiCloseReport } from "./facade-types.ts";
import type { NativeFacadeBridge } from "./native-facade.ts";
import { nativeFacadeDisposalStatus } from "./native-facade-disposal.ts";
import { isNativeError } from "./native-safe.ts";

function nativeError(value: unknown): Error {
  return isNativeError(value)
    ? value
    : new Error("native facade operation failed", { cause: value });
}

/** Attach the bridge to every public lifecycle entry without changing its shape. */
export function attachNativeFacade<State>(
  app: SytuiApp<State>,
  bridge: NativeFacadeBridge<State>,
): SytuiApp<State> {
  let activeRuns = 0;
  let runStartBarrier: Promise<void> | null = null;
  let resolveRunStart: (() => void) | null = null;
  const beginRun = (): void => {
    if (activeRuns === 0) {
      runStartBarrier = new Promise<void>((resolve) => {
        resolveRunStart = resolve;
      });
    }
    activeRuns += 1;
  };
  const completeRunStart = (): void => {
    const resolve = resolveRunStart;
    resolveRunStart = null;
    resolve?.();
  };
  const disposeBridge = bridge.dispose.bind(bridge);
  bridge.dispose = async (): Promise<void> => {
    try {
      await disposeBridge();
    } catch (cause: unknown) {
      // A process signal can close the public app while an uncancellable
      // callback is still retained by the native route. The bounded bridge
      // timeout remains observable through lastError and direct close(), but
      // must not turn the already-requested run into an untyped rejection.
      if (
        !(activeRuns > 0 && (app.snapshot.state === "closing" || app.snapshot.state === "closed"))
      ) {
        throw cause;
      }
    }
  };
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
      beginRun();
      try {
        return await runNativeFacade(app, bridge, completeRunStart);
      } finally {
        activeRuns -= 1;
        if (activeRuns === 0) {
          runStartBarrier = null;
          resolveRunStart = null;
        }
      }
    },
    close: async () => closeWithBridge(app, bridge, "close", activeRuns > 0, runStartBarrier),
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
    dispose: async () => closeWithBridge(app, bridge, "dispose", activeRuns > 0, runStartBarrier),
  });
}

async function runNativeFacade<State>(
  app: SytuiApp<State>,
  bridge: NativeFacadeBridge<State>,
  onRunStart: () => void,
): Promise<Awaited<ReturnType<SytuiApp<State>["run"]>>> {
  let receipt: Awaited<ReturnType<SytuiApp<State>["run"]>> | null = null;
  let failure: unknown = null;
  let appStarted = false;
  let closingNativeFailure = false;
  let runStarted = false;
  try {
    await app.start();
    appStarted = true;
    await bridge.start();
    const appRun = app.run();
    // Let the delegated run consume its active start before a close waiting on
    // this barrier begins public teardown.
    await Promise.resolve();
    runStarted = true;
    onRunStart();
    try {
      receipt = await Promise.race([appRun, bridge.waitForFailure()]);
    } catch (cause: unknown) {
      if (app.snapshot.state !== "closing" && app.snapshot.state !== "closed") throw cause;
      closingNativeFailure = true;
      receipt = await appRun;
    }
    const appState = app.snapshot.state;
    if (
      !closingNativeFailure &&
      bridge.lastError === null &&
      appState !== "closing" &&
      appState !== "closed"
    ) {
      await bridge.whenIdle();
    }
  } catch (cause: unknown) {
    if (!runStarted) onRunStart();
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
}

async function closeWithBridge<State>(
  app: SytuiApp<State>,
  bridge: NativeFacadeBridge<State>,
  operationName: "close" | "dispose",
  startPublicClose: boolean,
  runStart: Promise<void> | null,
): Promise<Awaited<ReturnType<SytuiApp<State>["close"]>>> {
  const failures: unknown[] = [];
  // Begin native disposal before public cleanup so the pre-close hook keeps
  // the host active until the native scheduler and its final output drain join.
  let bridgeOperation: Promise<void> | undefined;
  try {
    bridgeOperation = bridge.dispose();
  } catch (cause: unknown) {
    failures.push(cause);
  }
  let appOperation: Promise<Awaited<ReturnType<SytuiApp<State>["close"]>>> | undefined;
  const startAppClose = (): void => {
    try {
      appOperation = operationName === "close" ? app.close() : app.dispose();
    } catch (cause: unknown) {
      failures.push(cause);
    }
  };
  if (startPublicClose) {
    if (runStart !== null) await runStart;
    startAppClose();
  }
  if (!startPublicClose && bridgeOperation !== undefined) {
    try {
      await bridgeOperation;
    } catch (cause: unknown) {
      failures.push(cause);
    }
  }
  if (!startPublicClose) startAppClose();
  let report: Awaited<ReturnType<SytuiApp<State>["close"]>> | undefined;
  if (startPublicClose && bridgeOperation !== undefined) {
    try {
      await bridgeOperation;
    } catch (cause: unknown) {
      failures.push(cause);
    }
  }
  if (appOperation !== undefined) {
    try {
      report = await appOperation;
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
  if (report === undefined) throw new Error("native facade close completed without a report");
  if (failures.length === 0) return report;
  if (
    nativeFacadeDisposalStatus(bridge) === "uncertain" ||
    nativeFacadeDisposalStatus(bridge) === "pending"
  ) {
    if (failures.length === 1) throw nativeError(failures[0]);
    throw new AggregateError(failures, "native facade close failed");
  }
  return appendNativeCloseFailures(report, failures);
}

function appendNativeCloseFailures(
  report: SytuiCloseReport,
  failures: readonly unknown[],
): SytuiCloseReport {
  const issues = failures.map((error) =>
    Object.freeze({ error, outcome: "failed" as const, stage: "session" as const }),
  );
  const steps = report.steps.map((step) =>
    step.stage === "session" && step.outcome === "completed"
      ? Object.freeze({ ...step, outcome: "failed" as const })
      : step,
  );
  if (!steps.some((step) => step.stage === "session")) {
    steps.push(Object.freeze({ stage: "session" as const, outcome: "failed" as const }));
  }
  return Object.freeze({
    ...report,
    issues: Object.freeze([...report.issues, ...issues]),
    outcome: report.outcome === "uncertain" ? "uncertain" : "failed",
    steps: Object.freeze(steps),
  });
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
  let appOperation: Promise<Awaited<ReturnType<SytuiApp<State>["dispose"]>>> | undefined;
  if (cleanupApp) {
    try {
      if (app.snapshot.state !== "closed") appOperation = app.dispose();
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
