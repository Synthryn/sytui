import { appTerminalLoan, shareAppTerminalLoan } from "./app-terminal-loan.ts";
import { SytuiAppError } from "./errors.ts";
import { settlesWithin } from "./runtime/settle-within.ts";
import { ReentrantQueueWaitError } from "./host/interaction-handlers.ts";
import { NativeInputIdleError } from "./host/native-input-publication-private.ts";
import { nativeClipboard } from "./terminal-services/clipboard.ts";
import { detectTerminalEnvironment } from "./terminal-services/environment.ts";
import { nativeNotify } from "./terminal-services/notify.ts";
import { nativeProgramStatusSupport } from "./terminal-services/program-status.ts";
import { nativeTerminalProgress } from "./terminal-services/progress.ts";
import { nativeTerminalColors } from "./terminal-services/terminal-colors.ts";
import { nativeTerminalTitle } from "./terminal-services/title.ts";
import { nativeWriteSequence } from "./terminal-services/write-sequence.ts";
import type { SequenceSessionSource } from "./terminal-services/send.ts";
import type { SytuiApp, SytuiCloseReport, SytuiInteraction } from "./facade-types.ts";
import { interactionLifecycleError } from "./app-lifecycle.ts";
import type { SytuiEnvironment } from "./capabilities.ts";
import type { NativeFacadeBridge } from "./native-facade.ts";
import { nativeFacadeDisposalStatus } from "./native-facade-disposal.ts";
import { isNativeError, nativeFailure } from "./runtime/native-safe.ts";
import { observeRejection } from "./runtime/promise-observation.ts";

/** The members that send the terminal a sequence, some of which wait for its reply. */
function terminalServices(
  terminal: SequenceSessionSource,
  environment: () => SytuiEnvironment,
  appName: () => string | undefined,
  { terminalFocus, variables }: Pick<NativeFacadeBridge<unknown>, "terminalFocus" | "variables">,
) {
  return {
    clipboard: nativeClipboard(terminal, environment, undefined, appName, variables !== undefined),
    notify: nativeNotify(terminal, environment, terminalFocus),
    programStatusSupport: nativeProgramStatusSupport(terminal, environment),
    terminalColors: nativeTerminalColors(terminal, environment),
    writeSequence: nativeWriteSequence(terminal, environment),
  };
}

/** The window title and progress, which the app takes back off the terminal when it closes. */
function terminalMarks(terminal: SequenceSessionSource, environment: () => SytuiEnvironment) {
  const title = nativeTerminalTitle(terminal, environment);
  const progress = nativeTerminalProgress(terminal, environment);
  // The title the app gives its window is the name a clipboard permission prompt shows.
  let windowTitle: string | undefined;
  return {
    members: {
      terminalProgress: progress.terminalProgress,
      terminalTitle: (text: string | null) => {
        windowTitle = text ?? undefined;
        return title.terminalTitle(text);
      },
    },
    windowTitle: (): string | undefined => windowTitle,
    restore: async (): Promise<void> => {
      await progress.restore();
      await title.restore();
    },
  };
}

/** The bridge's current session, with writes held while `app` has lent the terminal. */
function gatedTerminal<State>(
  app: SytuiApp<State>,
  bridge: NativeFacadeBridge<State>,
): SequenceSessionSource {
  return {
    get session() {
      return bridge.session;
    },
    gate: appTerminalLoan(app),
  };
}

/** The runtime commands that rewrite terminal modes. The native facade owns the mouse. */
function terminalCommands<State>(app: SytuiApp<State>, bridge: NativeFacadeBridge<State>) {
  return {
    suspend: (): void => app.suspend(),
    repaint: (): void => app.repaint(),
    withTerminal: <Result>(work: () => Promise<Result> | Result): Promise<Result> =>
      app.withTerminal(work),
    setMouseReporting: (reporting: boolean): void => {
      const loan = appTerminalLoan(app);
      if (loan?.lent !== true) {
        bridge.setMouseReporting(reporting);
        return;
      }
      const apply = (): Promise<void> =>
        Promise.resolve().then(() => bridge.setMouseReporting(reporting));
      observeRejection(loan.write(apply, undefined, undefined));
    },
  };
}

/**
 * Settles once the output the app has finished is on the terminal. `draw` renders what React has
 * not drawn yet; an app that failed cannot draw.
 */
export type FinishOutput = (draw?: () => Promise<unknown>) => Promise<void>;

/** Draws a frame with the state React had not drawn yet, while the app can still draw. */
function drawPending<State>(
  app: SytuiApp<State>,
  bridge: NativeFacadeBridge<State>,
): (() => Promise<void>) | undefined {
  if (app.snapshot.state !== "active") return undefined;
  return async () => {
    await app.invalidate();
    await bridge.flush();
  };
}

export function attachNativeFacade<State>(
  app: SytuiApp<State>,
  bridge: NativeFacadeBridge<State>,
  finishOutput?: FinishOutput,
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
  const runStart = createRunStartBarrier(() => activeRuns === 0);
  const beginRun = (): void => {
    runStart.open();
    activeRuns += 1;
  };
  // Aborted by the request itself: the teardown's own steps take as long as the terminal does.
  const closeRequested = new AbortController();
  const closeAs = async (kind: "close" | "dispose") => {
    closeRequested.abort();
    if (activeRuns > 0) await finishOutput?.(drawPending(app, bridge));
    return closeWithBridge(
      app,
      bridge,
      kind,
      activeRuns > 0,
      runStart.pending(),
      reportedNativeFailure,
    );
  };
  const environment = () => detectTerminalEnvironment(bridge.variables, app.capabilities);
  const terminal = gatedTerminal(app, bridge);
  const marks = terminalMarks(terminal, environment);
  bridge.dispose = createNativeFacadeDisposer(bridge, app, () => activeRuns, marks.restore);
  const facade: SytuiApp<State> = Object.freeze({
    get snapshot() {
      return app.snapshot;
    },
    interaction: refusedOnceClosing(app.interaction, closeRequested.signal),
    ...(app.textSelection === undefined ? {} : { textSelection: app.textSelection }),
    capabilities: app.capabilities,
    ...marks.members,
    ...terminalServices(terminal, environment, marks.windowTitle, bridge),
    get keymap() {
      return app.keymap;
    },
    setKeymap: (keymap) => app.setKeymap(keymap),
    get styleEnvironment() {
      return app.styleEnvironment;
    },
    get lastError() {
      return bridge.lastError ?? app.lastError;
    },
    ...terminalCommands(app, bridge),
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
      // Before anything else: the failure path below would close the app that is running.
      if (activeRuns > 0) throw secondRun();
      beginRun();
      try {
        try {
          bridge.prepare();
        } catch (cause: unknown) {
          return observeNativeFailure(closeAfterFailure(app, bridge, cause));
        }
        return await observeNativeFailure(
          runNativeFacade(app, bridge, runStart.complete, finishOutput),
        );
      } finally {
        activeRuns -= 1;
        if (activeRuns === 0) runStart.clear();
      }
    },
    close: async () => closeAs("close"),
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
        await whenStartedAndIdle(app, runStart.pending);
        await bridge.whenIdle();
      } catch (cause: unknown) {
        if (isRefusedWait(cause)) throw cause;
        await observeNativeFailure(closeAfterFailure(app, bridge, cause));
      }
    },
    dispose: async () => closeAs("dispose"),
  });
  return shareAppTerminalLoan(app, facade);
}

/**
 * An asynchronous dispatch that finishes after a close was asked for, such as the one whose
 * callback asked, settles as a dispatch into a closed app: it rejects.
 */
function refusedOnceClosing(
  interaction: SytuiInteraction,
  closeRequested: AbortSignal,
): SytuiInteraction {
  const settle = async <Value>(dispatch: Promise<Value>): Promise<Value> => {
    const value = await dispatch;
    if (closeRequested.aborted) throw interactionLifecycleError();
    return value;
  };
  return Object.freeze({
    get artifacts() {
      return interaction.artifacts;
    },
    get snapshot() {
      return interaction.snapshot;
    },
    dispatch: (event) => interaction.dispatch(event),
    dispatchAsync: (event) => settle(interaction.dispatchAsync(event)),
    dispatchBatchAsync: (events) => settle(interaction.dispatchBatchAsync(events)),
    focus: (nodeId) => interaction.focus(nodeId),
    focusOnPublish: (nodeId) => interaction.focusOnPublish(nodeId),
  } satisfies SytuiInteraction);
}

/** Held from the first run's admission until that run has started, so a close can wait for it. */
/** A handler cannot wait for its own end. Only its call is refused: the app goes on. */
function isRefusedWait(cause: unknown): boolean {
  return cause instanceof NativeInputIdleError || cause instanceof ReentrantQueueWaitError;
}

async function whenStartedAndIdle<State>(
  app: SytuiApp<State>,
  pendingStart: () => Promise<void> | null,
): Promise<void> {
  await app.whenIdle();
  const starting = pendingStart();
  if (starting === null) return;
  // Nothing is queued before the first frame, which is not idle: the run is still starting.
  await starting;
  await app.whenIdle();
}

function createRunStartBarrier(idle: () => boolean): {
  readonly open: () => void;
  readonly complete: () => void;
  readonly clear: () => void;
  readonly pending: () => Promise<void> | null;
} {
  let barrier: Promise<void> | null = null;
  let resolve: (() => void) | null = null;
  return {
    open: () => {
      if (!idle()) return;
      const next = Promise.withResolvers<void>();
      barrier = next.promise;
      resolve = next.resolve;
    },
    complete: () => {
      resolve?.();
      resolve = null;
    },
    clear: () => {
      barrier = null;
      resolve = null;
    },
    pending: () => barrier,
  };
}

/** A title write queues behind the frame being written, which a stalled terminal never takes. */
const TITLE_RESTORE_WAIT_MS = 500;

function createNativeFacadeDisposer<State>(
  bridge: NativeFacadeBridge<State>,
  app: SytuiApp<State>,
  activeRuns: () => number,
  restoreTitle: () => Promise<void>,
): () => Promise<void> {
  const disposeBridge = bridge.dispose.bind(bridge);
  return async (): Promise<void> => {
    await settlesWithin(restoreTitle(), TITLE_RESTORE_WAIT_MS);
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
  finishOutput: FinishOutput | undefined,
): Promise<Awaited<ReturnType<SytuiApp<State>["run"]>>> {
  let receipt: Awaited<ReturnType<SytuiApp<State>["run"]>> | null = null;
  let failure: unknown = null;
  let closingNativeFailure = false;
  let runStarted = false;
  try {
    // Without its start the run ends as every closed one does.
    const givenUp = await Promise.race([
      app
        .start()
        .then(() => bridge.start())
        .then(() => false),
      bridge.startGivenUp.then(() => true),
    ]);
    const appRun = app.run();
    // Let the delegated run consume its active start before a close waiting on
    // this barrier begins public teardown.
    await Promise.resolve();
    runStarted = true;
    onRunStart();
    try {
      receipt = await Promise.race([appRun, bridge.waitForFailure()]);
    } catch (cause: unknown) {
      const { state } = app.snapshot;
      if (!givenUp && state !== "closing" && state !== "closed") throw cause;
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
    await finishOutput?.();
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
  reportedNativeFailure: unknown,
): Promise<Awaited<ReturnType<SytuiApp<State>["close"]>>> {
  const failures: unknown[] = [];
  if (startPublicClose && runStart !== null) await bridge.joinStart(runStart);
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
  if (startPublicClose) startAppClose();
  let report: Awaited<ReturnType<SytuiApp<State>["close"]>> | undefined;
  if (bridgeOperation !== undefined) {
    try {
      await bridgeOperation;
    } catch (cause: unknown) {
      failures.push(cause);
    }
  }
  if (!startPublicClose) startAppClose();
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
    failures.unshift(bridge.lastError);
  }
  if (report === undefined) {
    // The public close rejected: surface its failures instead of masking them.
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, "native facade close failed");
    throw new Error("native facade close completed without a report");
  }
  if (failures.length === 0) return report;
  if (disposalStatus === "uncertain" || disposalStatus === "pending") {
    if (failures.length === 1) throw nativeFailure(failures[0]);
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
    // An unreadable error graph does not contain the target.
    return false;
  }
}

function secondRun(): SytuiAppError {
  return new SytuiAppError({
    code: "SYTUI_APP_INVALID_STATE",
    message: "an app is already running",
    remedy: "await the first run() or close() the app before calling run() again",
  });
}

/**
 * The bridge records the first failure. One raised while the run unwinds, such as a call on the
 * already disposed session, must not lead it.
 */
function putFirstFailureFirst(failures: unknown[], first: unknown): void {
  if (first !== null && !containsFailure(failures, first)) failures.unshift(first);
}

async function closeAfterFailure<State>(
  app: SytuiApp<State>,
  bridge: NativeFacadeBridge<State>,
  primary: unknown,
  priorCleanupFailure?: unknown,
): Promise<never> {
  const failures: unknown[] = [primary];
  putFirstFailureFirst(failures, bridge.lastError);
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
  if (failures.length === 1) throw nativeFailure(failures[0]);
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
