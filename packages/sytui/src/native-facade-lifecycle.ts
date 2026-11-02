import { NativeInputIdleError } from "@sytui/host-node/_private/native-input-publication";
import type {
  SytuiApp,
  SytuiClipboard,
  SytuiClipboardWriteReceipt,
  SytuiCloseReport,
} from "./facade-types.ts";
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
  let reportedNativeFailure: unknown = null;
  const observeNativeFailure = <Value>(operation: Promise<Value>): Promise<Value> =>
    observeNativeOperation(
      operation,
      () => bridge.lastError,
      (failure) => {
        reportedNativeFailure = failure;
      },
    );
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
  bridge.dispose = createNativeFacadeDisposer(bridge, app, () => activeRuns);
  return Object.freeze({
    get snapshot() {
      return app.snapshot;
    },
    interaction: app.interaction,
    textSelection: app.textSelection,
    capabilities: app.capabilities,
    clipboard: nativeClipboard(bridge),
    keymap: app.keymap,
    get styleEnvironment() {
      return app.styleEnvironment;
    },
    get lastError() {
      return bridge.lastError ?? app.lastError;
    },
    start: async () => {
      try {
        bridge.prepare();
        const snapshot = await app.start();
        await bridge.start();
        return snapshot;
      } catch (cause: unknown) {
        return observeNativeFailure(closeAfterFailure(app, bridge, cause));
      }
    },
    step: async () => {
      try {
        bridge.prepare();
        await app.start();
        await bridge.start();
        const receipt = await app.step();
        await bridge.flush();
        return receipt;
      } catch (cause: unknown) {
        return observeNativeFailure(closeAfterFailure(app, bridge, cause));
      }
    },
    run: async () => {
      beginRun();
      try {
        try {
          bridge.prepare();
        } catch (cause: unknown) {
          return observeNativeFailure(closeAfterFailure(app, bridge, cause));
        }
        return await observeNativeFailure(runNativeFacade(app, bridge, completeRunStart));
      } finally {
        activeRuns -= 1;
        if (activeRuns === 0) {
          runStartBarrier = null;
          resolveRunStart = null;
        }
      }
    },
    close: async () =>
      closeWithBridge(app, bridge, "close", activeRuns > 0, runStartBarrier, reportedNativeFailure),
    invalidate: async () => {
      try {
        bridge.prepare();
        const receipt = await app.invalidate();
        await bridge.flush();
        return receipt;
      } catch (cause: unknown) {
        return observeNativeFailure(closeAfterFailure(app, bridge, cause));
      }
    },
    whenIdle: async () => {
      try {
        await app.whenIdle();
        await bridge.whenIdle();
      } catch (cause: unknown) {
        if (cause instanceof NativeInputIdleError) throw cause;
        return observeNativeFailure(closeAfterFailure(app, bridge, cause));
      }
    },
    dispose: async () =>
      closeWithBridge(
        app,
        bridge,
        "dispose",
        activeRuns > 0,
        runStartBarrier,
        reportedNativeFailure,
      ),
  });
}

function createNativeFacadeDisposer<State>(
  bridge: NativeFacadeBridge<State>,
  app: SytuiApp<State>,
  activeRuns: () => number,
): () => Promise<void> {
  const disposeBridge = bridge.dispose.bind(bridge);
  return async (): Promise<void> => {
    try {
      await disposeBridge();
    } catch (cause: unknown) {
      // A process signal can close the public app while an uncancellable
      // callback is still retained by the native route. The bounded bridge
      // timeout remains observable through lastError and direct close(), but
      // must not turn the already-requested run into an untyped rejection.
      if (
        !(
          activeRuns() > 0 &&
          (app.snapshot.state === "closing" || app.snapshot.state === "closed") &&
          disposalFailureIsObservable(bridge)
        )
      ) {
        throw cause;
      }
    }
  };
}

async function runNativeFacade<State>(
  app: SytuiApp<State>,
  bridge: NativeFacadeBridge<State>,
  onRunStart: () => void,
): Promise<Awaited<ReturnType<SytuiApp<State>["run"]>>> {
  let receipt: Awaited<ReturnType<SytuiApp<State>["run"]>> | null = null;
  let failure: unknown = null;
  let closingNativeFailure = false;
  let runStarted = false;
  try {
    await app.start();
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
  if (app.snapshot.state === "closed") bridge.hostClosed();
  let disposeFailure: unknown = null;
  try {
    await bridge.dispose();
  } catch (cause: unknown) {
    disposeFailure = cause;
  }
  if (failure !== null) {
    return closeAfterFailure(app, bridge, failure, disposeFailure);
  }
  if (receipt === null) throw new Error("native facade run completed without a receipt");
  return reconcileNativeRunReceipt(receipt, bridge, disposeFailure);
}

async function closeWithBridge<State>(
  app: SytuiApp<State>,
  bridge: NativeFacadeBridge<State>,
  operationName: "close" | "dispose",
  startPublicClose: boolean,
  runStart: Promise<void> | null,
  reportedNativeFailure: unknown = null,
): Promise<Awaited<ReturnType<SytuiApp<State>["close"]>>> {
  const failures: unknown[] = [];
  // Startup still needs native output to publish its initial frame.
  if (startPublicClose && runStart !== null) await runStart;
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
  if (app.snapshot.state === "closed") bridge.hostClosed();
  const disposalStatus = nativeFacadeDisposalStatus(bridge);
  if (
    bridge.lastError !== null &&
    bridge.lastError !== reportedNativeFailure &&
    !containsFailure(failures, bridge.lastError)
  ) {
    failures.push(bridge.lastError);
  }
  if (report === undefined) throw new Error("native facade close completed without a report");
  if (failures.length === 0) return report;
  if (disposalStatus === "uncertain" || disposalStatus === "pending") {
    if (failures.length === 1) throw nativeError(failures[0]);
    throw new AggregateError(failures, "native facade close failed");
  }
  return appendNativeCloseFailures(report, failures);
}

function appendNativeCloseFailures(
  report: SytuiCloseReport,
  failures: readonly unknown[],
  status: ReturnType<typeof nativeFacadeDisposalStatus> = "failed",
): SytuiCloseReport {
  const uncertain = status === "pending" || status === "uncertain";
  const issueOutcome = uncertain ? ("uncertain" as const) : ("failed" as const);
  const issues = failures.map((error) =>
    Object.freeze({ error, outcome: issueOutcome, stage: "session" as const }),
  );
  const steps = report.steps.map((step) =>
    step.stage === "session" && step.outcome === "completed"
      ? Object.freeze({ ...step, outcome: issueOutcome })
      : step,
  );
  if (!steps.some((step) => step.stage === "session")) {
    steps.push(Object.freeze({ stage: "session" as const, outcome: issueOutcome }));
  }
  return Object.freeze({
    ...report,
    issues: Object.freeze([...report.issues, ...issues]),
    outcome: uncertain || report.outcome === "uncertain" ? "uncertain" : "failed",
    steps: Object.freeze(steps),
  });
}

function disposalFailureIsObservable<State>(bridge: NativeFacadeBridge<State>): boolean {
  const status = nativeFacadeDisposalStatus(bridge);
  return status === "failed" || status === "uncertain" || bridge.lastError !== null;
}

function reconcileNativeRunReceipt<State>(
  receipt: Awaited<ReturnType<SytuiApp<State>["run"]>>,
  bridge: NativeFacadeBridge<State>,
  disposalFailure: unknown,
): Awaited<ReturnType<SytuiApp<State>["run"]>> {
  const failures: unknown[] = [];
  if (disposalFailure !== null && disposalFailure !== undefined) failures.push(disposalFailure);
  const disposalStatus = nativeFacadeDisposalStatus(bridge);
  if (
    disposalStatus !== "complete" &&
    bridge.lastError !== null &&
    !failures.includes(bridge.lastError)
  ) {
    failures.push(bridge.lastError);
  }
  if (failures.length === 0 && disposalStatus !== "idle" && disposalStatus !== "complete") {
    failures.push(new Error(`native facade disposal remains ${disposalStatus}`));
  }
  if (failures.length === 0) return receipt;
  return Object.freeze({
    ...receipt,
    close: appendNativeCloseFailures(receipt.close, failures, disposalStatus),
  });
}

function containsFailure(failures: readonly unknown[], target: unknown): boolean {
  return failures.some(
    (failure) =>
      containsFailureValue(failure, target, new Set<object>()) ||
      containsFailureValue(target, failure, new Set<object>()),
  );
}

function containsFailureValue(value: unknown, target: unknown, seen: Set<object>): boolean {
  if (value === target) return true;
  if (!isNativeError(value) || seen.has(value)) return false;
  seen.add(value);
  try {
    if (
      value instanceof AggregateError &&
      value.errors.some((error) => containsFailureValue(error, target, seen))
    ) {
      return true;
    }
    return "cause" in value && containsFailureValue(value.cause, target, seen);
  } catch {
    return false;
  }
}

async function closeAfterFailure<State>(
  app: SytuiApp<State>,
  bridge: NativeFacadeBridge<State>,
  primary: unknown,
  priorCleanupFailure?: unknown,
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
  try {
    if (app.snapshot.state !== "closed") appOperation = app.dispose();
  } catch (cause: unknown) {
    failures.push(cause);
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
  if (app.snapshot.state === "closed") bridge.hostClosed();
  if (failures.length === 1) throw nativeError(failures[0]);
  throw new AggregateError(failures, "native facade failed");
}

function observeNativeOperation<Value>(
  operation: Promise<Value>,
  getBridgeFailure: () => unknown,
  rememberFailure: (failure: unknown) => void,
): Promise<Value> {
  return operation.catch((cause: unknown) => {
    const bridgeFailure = getBridgeFailure();
    if (bridgeFailure !== null && containsFailure([cause], bridgeFailure)) {
      rememberFailure(bridgeFailure);
    }
    throw cause;
  });
}

/** Write through the bridge's current native session, serialized with frames. */
function nativeClipboard<State>(bridge: NativeFacadeBridge<State>): SytuiClipboard {
  return Object.freeze({
    write: async (text: string): Promise<SytuiClipboardWriteReceipt> => {
      const write = bridge.session?.writeClipboardText;
      if (write === undefined) {
        return Object.freeze({
          ok: false,
          code: "SYTUI_CLIPBOARD_UNAVAILABLE",
          message: "clipboard writes need a native physical terminal",
        });
      }
      try {
        await write.call(bridge.session, text);
        return Object.freeze({ ok: true, transport: "osc52", acceptance: "unconfirmed" });
      } catch (cause: unknown) {
        return Object.freeze({
          ok: false,
          code: "SYTUI_CLIPBOARD_WRITE_FAILED",
          message: cause instanceof Error ? cause.message : "native clipboard write failed",
        });
      }
    },
  });
}
