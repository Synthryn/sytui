import { startTimer, type Timer } from "./runtime/timers.ts";
import { observeRejection } from "./runtime/promise-observation.ts";
import { TerminalAppError } from "./host/app-error.ts";
import type {
  InputInteractionArtifactSnapshot,
  InputInteractionHost,
  InputInteractionLifecycle,
  InputEvent as InternalInputEvent,
  NodeHostCloseReport,
  NodeHostReadReceipt,
  NodeHostWriteReceipt,
  NodeTerminalApp,
  TerminalAppRunReceipt,
  TerminalAppSnapshot,
  TerminalAppStepReceipt,
} from "./host/index.ts";
import type * as PublicTypes from "./public-types.ts";
import type { TextSelectionController } from "./controllers/index.ts";
import type {
  SytuiApp,
  SytuiOwnedProcessHooks,
  SytuiProcessFailureEvent,
  SytuiInteraction,
  SytuiInteractionDispatchResult,
  SytuiInterruptOptions,
  SytuiCompiledKeymap,
  SytuiProcessHooks,
  SytuiProcessSignal,
  SytuiRunReceipt,
  SytuiRunSignal,
} from "./index.ts";
import type { DirectInputHooks } from "./direct-events.ts";
import { afterKey, consumedKeyResult } from "./direct-key-dispatch.ts";
import { UNAVAILABLE_CLIPBOARD } from "./app-clipboard.ts";
import { bindInputBindingLifecycle } from "./input-binding-lifecycle.ts";
import { isTerminatingRunSignal } from "./run-signal-boundary.ts";
import {
  createCapabilityInspection,
  type SytuiCapabilityInspection,
  type createNativeVectorGraphicsEvidenceSource,
} from "./capabilities.ts";
import { isCtrlCInterruptKey } from "./interrupt-key.ts";
import {
  escalateProcessSignal,
  processSignals,
  requireOwnedProcessHooks,
  resolveProcessHooks,
} from "./app-process-hooks.ts";

type NativeVectorGraphicsEvidenceSource = ReturnType<
  typeof createNativeVectorGraphicsEvidenceSource
>;

const MAX_INTERRUPT_CLEANUP_FAILURES = 2;
const MAX_PENDING_INTERACTION_DISPATCHES = 64;
const MAX_INTERACTION_CALLBACK_JOIN_MS = 25;
const PROCESS_FAILURE_EVENTS: readonly SytuiProcessFailureEvent[] = Object.freeze([
  "uncaughtException",
  "unhandledRejection",
]);
function noopClose(): undefined {
  return undefined;
}

interface QueuedInteractionDispatch {
  readonly run: () => Promise<void>;
  readonly cancel: (cause: unknown) => void;
}

interface DeferredInteractionDispatch<Value> {
  readonly promise: Promise<Value>;
  readonly resolve: (value: Value | PromiseLike<Value>) => void;
  readonly reject: (cause?: unknown) => void;
}

type EnqueueInteractionDispatch = <Value>(operation: () => Promise<Value>) => Promise<Value>;

interface InteractionDispatchQueue {
  readonly enqueue: EnqueueInteractionDispatch;
  readonly tryBeginSynchronous: () => boolean;
  readonly endSynchronous: () => void;
}

export interface SytuiRunProcessBoundary {
  readonly explicit: boolean;
  readonly owned: SytuiOwnedProcessHooks | null;
}

type SytuiRunOutcomeState<Value> =
  | Readonly<{ readonly kind: "fulfilled"; readonly value: Value }>
  | Readonly<{ readonly kind: "rejected"; readonly cause: unknown }>;

export interface SytuiInteractionLifecycle extends InputInteractionLifecycle {
  readonly close: () => Promise<void>;
  readonly isClosing: () => boolean;
}

function interactionLifecycleError(): TerminalAppError {
  return new TerminalAppError(
    "SYTUI_APP_INVALID_STATE",
    "an open SyTUI interaction lifecycle",
    "the application interaction lifecycle is closing or closed",
    "await application close before dispatching more input",
  );
}

export function createSytuiInteractionLifecycle(
  joinTimeoutMs = MAX_INTERACTION_CALLBACK_JOIN_MS,
): SytuiInteractionLifecycle {
  const controller = new AbortController();
  let activeCallbacks = 0;
  let closing = false;
  let closeOperation: Promise<void> | null = null;
  let releaseJoin: (() => void) | null = null;

  const join = (): Promise<void> => {
    if (activeCallbacks === 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      releaseJoin = resolve;
      startTimer(() => resolve(), joinTimeoutMs);
    });
  };

  const lifecycle: SytuiInteractionLifecycle = {
    signal: controller.signal,
    beginCallback: (): (() => void) => {
      if (closing) return () => undefined;
      activeCallbacks += 1;
      let released = false;
      return (): void => {
        if (released) return;
        released = true;
        activeCallbacks -= 1;
        if (activeCallbacks === 0) releaseJoin?.();
      };
    },
    joinCallbacks: () => lifecycle.close(),
    close: (): Promise<void> => {
      if (closeOperation !== null) return closeOperation;
      closing = true;
      controller.abort();
      closeOperation = join().finally(() => {
        releaseJoin = null;
      });
      return closeOperation;
    },
    isClosing: (): boolean => closing,
  };
  return Object.freeze(lifecycle);
}

const SYNCHRONOUS_DISPATCH_BUSY_RESULT: SytuiInteractionDispatchResult = Object.freeze({
  ok: false,
  error: Object.freeze({
    code: "interaction-event-failed",
    operation: "interaction.dispatch",
    expected: Object.freeze(["no asynchronous interaction dispatch in progress"]),
    received: Object.freeze(["an asynchronous interaction dispatch is in progress"]),
    remedy: "await pending asynchronous interaction dispatches before dispatching synchronously",
    severity: "error",
    redacted: true,
  }),
});

const LIFECYCLE_CLOSED_RESULT: SytuiInteractionDispatchResult = Object.freeze({
  ok: false,
  error: Object.freeze({
    code: "interaction-event-failed",
    operation: "interaction.dispatch",
    expected: Object.freeze(["an open SyTUI interaction lifecycle"]),
    received: Object.freeze(["the application interaction lifecycle is closing or closed"]),
    remedy: "create a fresh terminal app before dispatching input",
    severity: "error",
    redacted: true,
  }),
});

/** The terminal stream owns the viewport; a dispatched resize would desynchronize it from the host. */
const RESIZE_DISPATCH_REJECTED_RESULT: SytuiInteractionDispatchResult = Object.freeze({
  ok: false,
  error: Object.freeze({
    code: "interaction-event-failed",
    operation: "interaction.dispatch.resize",
    expected: Object.freeze(["a terminal stream resize"]),
    received: Object.freeze(["a resize event dispatched through app.interaction"]),
    remedy:
      "resize the terminal stream (or call user.resize from sytui/testing); app.interaction does not accept resize events",
    severity: "error",
    redacted: true,
  }),
});

function createDeferredInteractionDispatch<Value>(): DeferredInteractionDispatch<Value> {
  let resolveOperation: ((value: Value | PromiseLike<Value>) => void) | undefined;
  let rejectOperation: ((cause?: unknown) => void) | undefined;
  const promise = new Promise<Value>((resolve, reject) => {
    resolveOperation = resolve;
    rejectOperation = reject;
  });
  if (resolveOperation === undefined || rejectOperation === undefined) {
    throw new Error("interaction dispatch deferred operation was not initialized");
  }
  // The queue owns cancellation admission. Mark its internal rejection as
  // observed before returning so a close racing the caller's await cannot
  // surface an unhandled rejection while preserving the caller's promise.
  observeRejection(promise);
  return Object.freeze({ promise, resolve: resolveOperation, reject: rejectOperation });
}

function createInteractionDispatchQueue(
  lifecycle: SytuiInteractionLifecycle,
): InteractionDispatchQueue {
  const pending: QueuedInteractionDispatch[] = [];
  let draining = false;
  let synchronous = false;

  const rejectOnClose = <Value>(operation: Promise<Value>): Promise<Value> =>
    new Promise<Value>((resolve, reject) => {
      let settled = false;
      const settle = (callback: () => void): void => {
        if (settled) return;
        settled = true;
        lifecycle.signal.removeEventListener("abort", onAbort);
        callback();
      };
      const onAbort = (): void => settle(() => reject(interactionLifecycleError()));
      void operation.then(
        (value) => settle(() => resolve(value)),
        (cause: unknown) => settle(() => reject(cause)),
      );
      if (lifecycle.signal.aborted) onAbort();
      else lifecycle.signal.addEventListener("abort", onAbort, { once: true });
    });

  const drain = async (): Promise<void> => {
    if (draining) return;
    draining = true;
    try {
      while (pending.length > 0) {
        if (lifecycle.isClosing()) break;
        const task = pending.shift();
        if (task === undefined) break;
        await task.run();
      }
    } finally {
      draining = false;
      if (pending.length > 0) void drain();
    }
  };

  const enqueue: EnqueueInteractionDispatch = <Value>(
    operation: () => Promise<Value>,
  ): Promise<Value> => {
    if (lifecycle.isClosing()) return Promise.reject(interactionLifecycleError());
    if (pending.length + (draining ? 1 : 0) >= MAX_PENDING_INTERACTION_DISPATCHES) {
      return Promise.reject(
        new TerminalAppError(
          "SYTUI_APP_INPUT_FAILURE",
          "an interaction dispatch queue with available capacity",
          "interaction dispatch queue capacity exceeded",
          "await pending interaction dispatches before sending more input",
        ),
      );
    }
    const result = createDeferredInteractionDispatch<Value>();
    pending.push({
      run: async (): Promise<void> => {
        try {
          const guarded = rejectOnClose(Promise.resolve().then(operation));
          result.resolve(await guarded);
        } catch (cause: unknown) {
          result.reject(cause);
        }
      },
      cancel: (cause: unknown): void => result.reject(cause),
    });
    void drain();
    return result.promise;
  };

  const queue = Object.freeze({
    enqueue,
    tryBeginSynchronous: (): boolean => {
      if (lifecycle.isClosing() || synchronous || draining || pending.length > 0) return false;
      synchronous = true;
      return true;
    },
    endSynchronous: (): void => {
      synchronous = false;
    },
  });
  lifecycle.signal.addEventListener(
    "abort",
    () => {
      const cause = interactionLifecycleError();
      while (pending.length > 0) pending.shift()?.cancel(cause);
    },
    { once: true },
  );
  return queue;
}

/**
 * How long cleanup may take after a terminating signal before the process ends anyway. An
 * interactive interrupt is not bounded: the app may be asking the user to confirm.
 */
export const SHUTDOWN_WATCHDOG_MS = 3_000;
const SHUTDOWN_WATCHDOG_SIGNALS: ReadonlySet<SytuiProcessSignal> = new Set([
  "SIGTERM",
  "SIGHUP",
  "SIGQUIT",
  "SIGABRT",
  "SIGPIPE",
]);

function createInterruptCloser(close: () => Promise<unknown> | undefined): () => void {
  let closeOperation: Promise<unknown> | null = null;
  return (): void => {
    if (closeOperation !== null) return;
    const operation = close();
    if (operation === undefined) return;
    closeOperation = operation;
    observeRejection(operation);
  };
}

function interruptSignal(events: readonly InternalInputEvent[]): SytuiRunSignal | null {
  for (const event of events) {
    if (event.type === "key" && isCtrlCInterruptKey(event)) {
      return "interrupt";
    }
    if (event.type === "signal" && (event.signal === "interrupt" || event.signal === "terminate")) {
      return event.signal;
    }
  }
  return null;
}

export function createReadHandler(
  interrupts: SytuiInterruptOptions | undefined,
  onRead: ((receipt: NodeHostReadReceipt) => void) | undefined,
  onInterrupt: (signal: SytuiRunSignal) => void,
): ((receipt: NodeHostReadReceipt) => void) | undefined {
  if (interrupts?.enabled === false && onRead === undefined) return undefined;
  return (receipt: NodeHostReadReceipt): void => {
    if (interrupts?.enabled !== false) {
      const signal = interruptSignal(receipt.events);
      if (signal !== null) onInterrupt(signal);
    }
    onRead?.(receipt);
  };
}

export function installInterruptHandlers<State>(
  app: Pick<SytuiApp<State>, "close">,
  options: SytuiInterruptOptions | undefined,
  onSignal?: (signal: SytuiProcessSignal) => void,
  ownedProcessHooks?: SytuiOwnedProcessHooks,
): () => void {
  if (options?.enabled === false || options?.signalPolicy === "caller") {
    return () => undefined;
  }
  const processHooks = ownedProcessHooks ?? requireOwnedProcessHooks(resolveProcessHooks(options));
  const signals = processSignals(processHooks);
  if (signals.length === 0) {
    throw new TerminalAppError(
      "SYTUI_APP_INVALID_STATE",
      "a process boundary with at least one supported signal",
      "no supported process signals",
      "declare a supported signal or use caller-owned signal policy",
    );
  }
  const closeOnInterrupt = createInterruptCloser(() => app.close());
  const installed: Array<readonly [SytuiProcessSignal, () => void]> = [];
  let removed = false;
  let pendingSignal: SytuiProcessSignal | null = null;
  let watchdog: Timer | null = null;
  const armWatchdog = (signal: SytuiProcessSignal): void => {
    if (!SHUTDOWN_WATCHDOG_SIGNALS.has(signal)) return;
    pendingSignal = escalateProcessSignal(pendingSignal, signal);
    watchdog ??= startTimer(
      (): void => {
        // Cleanup did not finish: stop waiting and let the signal end the process.
        const strongest = pendingSignal ?? signal;
        removed = true;
        try {
          removeInterruptHandlers(processHooks, installed);
        } finally {
          processHooks.raise(strongest);
        }
      },
      SHUTDOWN_WATCHDOG_MS,
      { unref: true },
    );
  };
  const listeners: readonly (readonly [SytuiProcessSignal, () => void])[] = signals.map(
    (signal): readonly [SytuiProcessSignal, () => void] => [
      signal,
      (): void => {
        onSignal?.(signal);
        armWatchdog(signal);
        closeOnInterrupt();
      },
    ],
  );
  try {
    for (const [signal, listener] of listeners) {
      processHooks.on(signal, listener);
      installed.push([signal, listener]);
    }
  } catch (cause: unknown) {
    let failure: unknown = cause;
    try {
      removeInterruptHandlers(processHooks, installed);
    } catch (cleanupCause: unknown) {
      failure = combineInterruptCleanupFailure(failure, cleanupCause);
    }
    throw failure;
  }
  return (): void => {
    watchdog?.cancel();
    watchdog = null;
    if (removed) return;
    removeInterruptHandlers(processHooks, installed);
    removed = true;
  };
}

export function installProcessFailureHandlers<State>(
  app: SytuiApp<State>,
  options: SytuiInterruptOptions | undefined,
  notifyFailure?: (event: SytuiProcessFailureEvent, cause: unknown) => void,
  ownedProcessHooks?: SytuiOwnedProcessHooks,
): () => void {
  if (options?.enabled === false || options?.signalPolicy === "caller") {
    return () => undefined;
  }
  const processHooks = ownedProcessHooks ?? requireOwnedProcessHooks(resolveProcessHooks(options));
  const closeOnFailure = createInterruptCloser(() => app.close());
  const listeners: readonly (readonly [SytuiProcessFailureEvent, (cause: unknown) => void])[] =
    PROCESS_FAILURE_EVENTS.map(
      (event): readonly [SytuiProcessFailureEvent, (cause: unknown) => void] => [
        event,
        (cause: unknown): void => {
          notifyFailure?.(event, cause);
          closeOnFailure();
        },
      ],
    );
  const installed: Array<readonly [SytuiProcessFailureEvent, (cause: unknown) => void]> = [];
  try {
    for (const [event, listener] of listeners) {
      processHooks.onFailure(event, listener);
      installed.push([event, listener]);
    }
  } catch (cause: unknown) {
    let failure: unknown = cause;
    try {
      removeProcessFailureHandlers(processHooks, installed);
    } catch (cleanupCause: unknown) {
      failure = combineInterruptCleanupFailure(failure, cleanupCause);
    }
    throw failure;
  }
  let removed = false;
  return (): void => {
    if (removed) return;
    removeProcessFailureHandlers(processHooks, installed);
    removed = true;
  };
}

export function createSytuiInteractionSurface(
  host: InputInteractionHost,
  lifecycle?: SytuiInteractionLifecycle,
): SytuiInteraction;
export function createSytuiInteractionSurface(
  host: InputInteractionHost,
  onInterrupt?: (signal: SytuiRunSignal) => void,
  lifecycle?: SytuiInteractionLifecycle,
  directKeys?: DirectInputHooks,
): SytuiInteraction;
export function createSytuiInteractionSurface(
  host: InputInteractionHost,
  onInterruptOrLifecycle?: ((signal: SytuiRunSignal) => void) | SytuiInteractionLifecycle,
  maybeLifecycle?: SytuiInteractionLifecycle,
  directKeys?: DirectInputHooks,
): SytuiInteraction {
  const onInterrupt =
    typeof onInterruptOrLifecycle === "function" ? onInterruptOrLifecycle : undefined;
  const lifecycle =
    typeof onInterruptOrLifecycle === "function"
      ? (maybeLifecycle ?? createSytuiInteractionLifecycle())
      : (onInterruptOrLifecycle ?? maybeLifecycle ?? createSytuiInteractionLifecycle());
  const enqueue = createInteractionDispatchQueue(lifecycle);
  const notifyInterrupt = (events: readonly InternalInputEvent[]): void => {
    const signal = interruptSignal(events);
    if (signal === null) return;
    // Programmatic key dispatch is an input-routing probe, not the terminal
    // read boundary that owns raw Ctrl-C teardown. Signal events still close
    // immediately; terminal parser reads use createReadHandler below.
    if (signal === "interrupt" && !events.some((event) => event.type === "signal")) return;
    onInterrupt?.(signal);
  };
  const routeKey = (
    event: InternalInputEvent,
    dispatch: () => ReturnType<InputInteractionHost["dispatch"]>,
  ): ReturnType<InputInteractionHost["dispatch"]> => {
    if (directKeys === undefined || event.type !== "key") return dispatch();
    return directKeys.preRouteKey(event)
      ? consumedKeyResult(host, event)
      : afterKey(directKeys, event, dispatch());
  };
  const routeKeyAsync = async (
    event: InternalInputEvent,
    dispatch: () => ReturnType<InputInteractionHost["dispatchAsync"]>,
  ): ReturnType<InputInteractionHost["dispatchAsync"]> => {
    if (directKeys === undefined || event.type !== "key") return dispatch();
    return directKeys.preRouteKey(event)
      ? consumedKeyResult(host, event)
      : afterKey(directKeys, event, await dispatch());
  };
  return Object.freeze({
    get artifacts(): InputInteractionArtifactSnapshot | null {
      return host.artifacts;
    },
    get snapshot(): InputInteractionHost["snapshot"] {
      return host.snapshot;
    },
    dispatch: (event: InternalInputEvent): SytuiInteractionDispatchResult => {
      if (event.type === "resize") return RESIZE_DISPATCH_REJECTED_RESULT;
      if (lifecycle.isClosing()) return LIFECYCLE_CLOSED_RESULT;
      if (!enqueue.tryBeginSynchronous()) {
        notifyInterrupt([event]);
        return SYNCHRONOUS_DISPATCH_BUSY_RESULT;
      }
      try {
        // Dispatch first so a terminating signal can return its typed receipt
        // before the interrupt closer tears down the host lifecycle.
        const result = routeKey(event, () => host.dispatch(event));
        notifyInterrupt([event]);
        return result;
      } finally {
        enqueue.endSynchronous();
      }
    },
    dispatchAsync: (event: InternalInputEvent): Promise<SytuiInteractionDispatchResult> => {
      // Signals close the run immediately: a callback that is itself occupying
      // the dispatch queue must not wait behind its own slot to request close.
      notifyInterrupt([event]);
      if (event.type === "resize") return Promise.resolve(RESIZE_DISPATCH_REJECTED_RESULT);
      return enqueue.enqueue(() => routeKeyAsync(event, () => host.dispatchAsync(event)));
    },
    dispatchBatchAsync: (
      events: readonly InternalInputEvent[],
    ): Promise<readonly SytuiInteractionDispatchResult[]> => {
      notifyInterrupt(events);
      return enqueue.enqueue(async () => {
        if (!events.some((event) => event.type === "resize"))
          return host.dispatchBatchAsync(events);
        const accepted = (
          await host.dispatchBatchAsync(events.filter((event) => event.type !== "resize"))
        ).values();
        return events.map((event) =>
          event.type === "resize"
            ? RESIZE_DISPATCH_REJECTED_RESULT
            : (accepted.next().value ?? LIFECYCLE_CLOSED_RESULT),
        );
      });
    },
    focus: (nodeId: bigint) => host.requestFocus(nodeId),
    focusOnPublish: (nodeId: bigint) => host.requestFocusOnPublication(nodeId),
  });
}

export function resolveRunProcessBoundary(
  options: SytuiInterruptOptions | undefined,
): SytuiRunProcessBoundary {
  const configured = options?.process;
  const explicit = configured !== undefined;
  if (options?.enabled === false || options?.signalPolicy === "caller") {
    return Object.freeze({ explicit, owned: null });
  }
  return Object.freeze({
    explicit,
    owned: requireOwnedProcessHooks(configured ?? resolveProcessHooks(undefined)),
  });
}

export function cleanupRunHandlers<Value>(
  outcome: SytuiRunOutcomeState<Value> | null,
  removeSignals: (() => void) | null,
  removeProcessFailures: (() => void) | null,
): SytuiRunOutcomeState<Value> | null {
  return applyRunHandlerCleanup(
    applyRunHandlerCleanup(outcome, removeSignals),
    removeProcessFailures,
  );
}

function applyRunHandlerCleanup<Value>(
  outcome: SytuiRunOutcomeState<Value> | null,
  remove: (() => void) | null,
): SytuiRunOutcomeState<Value> | null {
  if (remove === null) return outcome;
  try {
    remove();
    return outcome;
  } catch (cause: unknown) {
    return outcome?.kind === "rejected"
      ? Object.freeze({
          kind: "rejected",
          cause: combineInterruptCleanupFailure(outcome.cause, cause),
        })
      : Object.freeze({ kind: "rejected", cause });
  }
}

function exposeLifecycle<State>(
  facade: {
    readonly app: {
      step(): Promise<TerminalAppStepReceipt>;
    };
    readonly snapshot: TerminalAppSnapshot;
    readonly lastError: unknown;
    readonly styleEnvironment: Readonly<PublicTypes.StyleEnvironment>;
    start(): Promise<TerminalAppSnapshot>;
    run(): Promise<TerminalAppRunReceipt>;
    close(): Promise<NodeHostCloseReport>;
    invalidate(): Promise<NodeHostWriteReceipt | null>;
    whenIdle(): Promise<void>;
  },
  interaction: SytuiInteraction,
  keymap: SytuiCompiledKeymap | null,
  capabilities: SytuiCapabilityInspection,
  runSignal: () => SytuiRunSignal | null,
  interactionLifecycle: SytuiInteractionLifecycle,
  textSelection: TextSelectionController,
  ownsTextSelection = false,
): SytuiApp<State> {
  const disposeOwnedTextSelection = (): void => {
    if (ownsTextSelection) textSelection.dispose();
  };
  return Object.freeze({
    get snapshot(): TerminalAppSnapshot {
      return facade.snapshot;
    },
    interaction,
    textSelection,
    clipboard: UNAVAILABLE_CLIPBOARD,
    keymap,
    capabilities,
    get styleEnvironment(): Readonly<PublicTypes.StyleEnvironment> {
      return facade.styleEnvironment;
    },
    get lastError(): unknown {
      return facade.lastError;
    },
    start: (): Promise<TerminalAppSnapshot> => facade.start(),
    step: (): Promise<TerminalAppStepReceipt> => facade.app.step(),
    run: async (): Promise<SytuiRunReceipt> => {
      try {
        const receipt = await facade.run();
        await interactionLifecycle.close();
        assertFacadeHealthy(facade);
        return createSytuiRunReceipt(receipt, runSignal());
      } finally {
        disposeOwnedTextSelection();
      }
    },
    close: async (): Promise<NodeHostCloseReport> => {
      try {
        const closing = facade.close();
        await interactionLifecycle.close();
        return await closing;
      } finally {
        disposeOwnedTextSelection();
      }
    },
    invalidate: (): Promise<NodeHostWriteReceipt | null> => facade.invalidate(),
    whenIdle: (): Promise<void> => facade.whenIdle(),
    dispose: async (): Promise<NodeHostCloseReport> => {
      try {
        const closing = facade.close();
        await interactionLifecycle.close();
        return await closing;
      } finally {
        disposeOwnedTextSelection();
      }
    },
  });
}

function createSytuiRunReceipt(
  receipt: TerminalAppRunReceipt,
  signal: SytuiRunSignal | null,
): SytuiRunReceipt {
  const outcome = isTerminatingRunSignal(signal)
    ? "terminated"
    : signal === null
      ? receipt.outcome
      : "closed";
  return Object.freeze({ ...receipt, outcome, signal });
}

export function applySytuiRunSignal(
  receipt: SytuiRunReceipt,
  signal: SytuiRunSignal | null,
): SytuiRunReceipt {
  if (signal === null) return receipt;
  const outcome = isTerminatingRunSignal(signal) ? "terminated" : "closed";
  return Object.freeze({ ...receipt, outcome, signal });
}

export function createInterruptLifecycle(enabled: boolean): {
  readonly attach: (close: () => Promise<unknown> | undefined) => void;
  readonly requestClose: (signal: SytuiRunSignal) => void;
  readonly signal: () => SytuiRunSignal | null;
} {
  let signal: SytuiRunSignal | null = null;
  let closeApp: () => Promise<unknown> | undefined = noopClose;
  const close = createInterruptCloser(() => closeApp());
  return Object.freeze({
    attach: (nextClose: () => Promise<unknown> | undefined): void => {
      closeApp = nextClose;
    },
    requestClose: (nextSignal: SytuiRunSignal): void => {
      if (!enabled) return;
      signal ??= nextSignal;
      close();
    },
    signal: (): SytuiRunSignal | null => signal,
  });
}

export function bindAssembledPublicApp<State>(
  assembled: NodeTerminalApp<State, PublicTypes.UIElement>,
  interaction: SytuiInteraction,
  keymap: PublicTypes.SytuiCompiledKeymap | null,
  runSignal: () => SytuiRunSignal | null,
  interactionOptions: object | undefined,
  interactionLifecycle: SytuiInteractionLifecycle,
  textSelection: TextSelectionController,
  nativeVectorGraphicsEvidence: NativeVectorGraphicsEvidenceSource,
  ownsTextSelection = false,
): SytuiApp<State> {
  return bindInputBindingLifecycle(
    exposeLifecycle(
      assembled.app,
      interaction,
      keymap,
      createCapabilityInspection(assembled.capabilities, (snapshot) =>
        nativeVectorGraphicsEvidence.record(
          snapshot,
          assembled.selection.route !== "ssh" &&
            assembled.app.snapshot.state === "active" &&
            assembled.app.lastError === null &&
            assembled.app.styleEnvironment.noColor !== true,
        ),
      ),
      runSignal,
      interactionLifecycle,
      textSelection,
      ownsTextSelection,
    ),
    interactionOptions,
  );
}

function assertFacadeHealthy(facade: { readonly lastError: unknown }): void {
  const failure = facade.lastError;
  if (failure === null) return;
  if (failure instanceof Error) throw failure;
  throw new TerminalAppError(
    "SYTUI_APP_INVALID_STATE",
    "a facade without an unobserved lifecycle failure",
    "a non-Error source or facade lifecycle failure",
    "repair the source lifecycle callback and create a fresh terminal app",
  );
}

function removeInterruptHandlers(
  processHooks: SytuiProcessHooks,
  listeners: readonly (readonly [SytuiProcessSignal, () => void])[],
): void {
  const failures: unknown[] = [];
  for (const [signal, listener] of listeners) {
    try {
      processHooks.removeListener(signal, listener);
    } catch (cause: unknown) {
      failures.push(cause);
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(
      failures.slice(0, MAX_INTERRUPT_CLEANUP_FAILURES),
      "SyTUI interrupt handler cleanup failed",
    );
  }
}

function removeProcessFailureHandlers(
  processHooks: SytuiProcessHooks,
  listeners: readonly (readonly [SytuiProcessFailureEvent, (cause: unknown) => void])[],
): void {
  const removeFailureListener = processHooks.removeFailureListener;
  if (removeFailureListener === undefined) {
    throw new TerminalAppError(
      "SYTUI_APP_INVALID_STATE",
      "a process boundary with a failure cleanup hook",
      "missing removeFailureListener",
      "provide paired process failure hooks or use caller-owned policy",
    );
  }
  const failures: unknown[] = [];
  for (const [event, listener] of listeners) {
    try {
      removeFailureListener.call(processHooks, event, listener);
    } catch (cause: unknown) {
      failures.push(cause);
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(
      failures.slice(0, MAX_INTERRUPT_CLEANUP_FAILURES),
      "SyTUI process failure handler cleanup failed",
    );
  }
}

export function combineInterruptCleanupFailure(primary: unknown, cleanup: unknown): AggregateError {
  return new AggregateError(
    [primary, cleanup].slice(0, MAX_INTERRUPT_CLEANUP_FAILURES),
    "SyTUI application and interrupt handler cleanup failed",
  );
}

export function bindJobControlCallbacks(app: {
  readonly suspendForJobControl: () => void;
  readonly resumeFromJobControl: () => void;
}): readonly [() => void, () => void] {
  return [() => app.suspendForJobControl(), () => app.resumeFromJobControl()];
}
