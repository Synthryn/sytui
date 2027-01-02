import { startTimer } from "./runtime/timers.ts";
import { observeRejection } from "./runtime/promise-observation.ts";
import { TerminalAppError } from "./host/app-error.ts";
import type {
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
import type { PublicKeymapControl } from "./keymap.ts";
import type * as PublicTypes from "./public-types.ts";
import type { TextSelectionController } from "./controllers/index.ts";
import type {
  SytuiApp,
  SytuiInteraction,
  SytuiInteractionDispatchResult,
  SytuiInterruptOptions,
  SytuiCompiledKeymap,
  SytuiRunReceipt,
  SytuiRunSignal,
} from "./index.ts";
import type { DirectInputHooks } from "./direct-event-types.ts";
import { afterKey, consumedKeyResult } from "./direct-key-dispatch.ts";
import { UNAVAILABLE_CLIPBOARD } from "./terminal-services/clipboard.ts";
import { UNAVAILABLE_NOTIFY } from "./terminal-services/notify.ts";
import { UNAVAILABLE_PROGRAM_STATUS_SUPPORT } from "./terminal-services/program-status.ts";
import { UNAVAILABLE_TERMINAL_PROGRESS } from "./terminal-services/progress.ts";
import { UNAVAILABLE_TERMINAL_COLORS } from "./terminal-services/terminal-colors.ts";
import { UNAVAILABLE_TERMINAL_TITLE } from "./terminal-services/title.ts";
import { UNAVAILABLE_WRITE_SEQUENCE } from "./terminal-services/write-sequence.ts";
import { AppTerminalLoan, registerAppTerminalLoan } from "./app-terminal-loan.ts";
import type { InterruptDecision } from "./host/terminal-loan.ts";
import { bindInputBindingLifecycle } from "./input-binding-lifecycle.ts";
import { isTerminatingRunSignal } from "./run-signal-boundary.ts";
import {
  createCapabilityInspection,
  unsupportedImageRecord,
  type SytuiCapabilityInspection,
  type createNativeVectorGraphicsEvidenceSource,
} from "./capabilities.ts";
import { absoluteArtifacts, type AbsoluteArtifactSnapshot } from "./host/absolute-artifacts.ts";
import { isCtrlCInterruptKey } from "./host/interrupt-key.ts";

type NativeVectorGraphicsEvidenceSource = ReturnType<
  typeof createNativeVectorGraphicsEvidenceSource
>;

const MAX_PENDING_INTERACTION_DISPATCHES = 64;
const MAX_INTERACTION_CALLBACK_JOIN_MS = 25;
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

export interface SytuiInteractionLifecycle extends InputInteractionLifecycle {
  readonly close: () => Promise<void>;
  readonly isClosing: () => boolean;
}

export function interactionLifecycleError(): TerminalAppError {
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
  let abandoned = false;
  let closeOperation: Promise<void> | null = null;
  let releaseJoin: (() => void) | null = null;

  const join = (): Promise<void> => {
    if (activeCallbacks === 0 || abandoned) return Promise.resolve();
    const { promise, resolve } = Promise.withResolvers<void>();
    releaseJoin = resolve;
    startTimer(resolve, joinTimeoutMs);
    return promise;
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
    abandonCallbacks: () => {
      abandoned = true;
      releaseJoin?.();
    },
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
      "resize the terminal stream (or call user.resize from @synthryn/sytui/testing); app.interaction does not accept resize events",
    severity: "error",
    redacted: true,
  }),
});

function createDeferredInteractionDispatch<Value>(): DeferredInteractionDispatch<Value> {
  const { promise, resolve, reject } = Promise.withResolvers<Value>();
  // A close racing the caller's await must not surface as an unhandled rejection.
  observeRejection(promise);
  return Object.freeze({ promise, resolve, reject });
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

export function createInterruptCloser(close: () => Promise<unknown> | undefined): () => void {
  let closeOperation: Promise<unknown> | null = null;
  return (): void => {
    if (closeOperation !== null) return;
    const operation = close();
    if (operation === undefined) return;
    closeOperation = operation;
    observeRejection(operation);
  };
}

function interruptSignal(
  events: readonly InternalInputEvent[],
  keysInterrupt = true,
): SytuiRunSignal | null {
  for (const event of events) {
    if (keysInterrupt && event.type === "key" && isCtrlCInterruptKey(event)) {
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
  captured: () => boolean = () => false,
): ((receipt: NodeHostReadReceipt) => void) | undefined {
  if (interrupts?.enabled === false && onRead === undefined) return undefined;
  return (receipt: NodeHostReadReceipt): void => {
    if (interrupts?.enabled !== false) {
      // A focused terminal pane hands the Ctrl+C key to its child; signals still end the app.
      const signal = interruptSignal(receipt.events, !captured());
      if (signal !== null) onInterrupt(signal);
    }
    onRead?.(receipt);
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
    // Programmatic key dispatch only probes input routing; raw Ctrl-C teardown belongs to the
    // terminal read (createReadHandler). Signal events still close immediately.
    if (signal === "interrupt" && !events.some((event) => event.type === "signal")) return;
    onInterrupt?.(signal);
  };
  const routeKey = (
    event: InternalInputEvent,
    dispatch: () => ReturnType<InputInteractionHost["dispatch"]>,
  ): ReturnType<InputInteractionHost["dispatch"]> => {
    if (event.type === "text" || event.type === "paste") directKeys?.revealByText();
    if (directKeys === undefined || event.type !== "key") return dispatch();
    return directKeys.preRouteKey(event)
      ? consumedKeyResult(host, event)
      : afterKey(directKeys, event, dispatch());
  };
  const routeKeyAsync = async (
    event: InternalInputEvent,
    dispatch: () => ReturnType<InputInteractionHost["dispatchAsync"]>,
  ): ReturnType<InputInteractionHost["dispatchAsync"]> => {
    if (event.type === "text" || event.type === "paste") directKeys?.revealByText();
    if (directKeys === undefined || event.type !== "key") return dispatch();
    return directKeys.preRouteKey(event)
      ? consumedKeyResult(host, event)
      : afterKey(directKeys, event, await dispatch());
  };
  return Object.freeze({
    get artifacts(): AbsoluteArtifactSnapshot | null {
      return host.artifacts === null ? null : absoluteArtifacts(host.artifacts);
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
  keymap: PublicKeymapControl,
  capabilities: SytuiCapabilityInspection,
  runSignal: () => SytuiRunSignal | null,
  interactionLifecycle: SytuiInteractionLifecycle,
  textSelection: TextSelectionController,
  suspend: () => void,
  repaint: () => void,
  loan: AppTerminalLoan,
  ownsTextSelection = false,
): SytuiApp<State> {
  const disposeOwnedTextSelection = (): void => {
    if (ownsTextSelection) textSelection.dispose();
  };
  const close = async (): Promise<NodeHostCloseReport> => {
    loan.close();
    try {
      const closing = facade.close();
      await interactionLifecycle.close();
      return await closing;
    } finally {
      disposeOwnedTextSelection();
    }
  };
  return Object.freeze({
    get snapshot(): TerminalAppSnapshot {
      return facade.snapshot;
    },
    interaction,
    textSelection,
    clipboard: UNAVAILABLE_CLIPBOARD,
    notify: UNAVAILABLE_NOTIFY,
    terminalTitle: UNAVAILABLE_TERMINAL_TITLE,
    writeSequence: UNAVAILABLE_WRITE_SEQUENCE,
    programStatusSupport: UNAVAILABLE_PROGRAM_STATUS_SUPPORT,
    terminalProgress: UNAVAILABLE_TERMINAL_PROGRESS,
    terminalColors: UNAVAILABLE_TERMINAL_COLORS,
    get keymap(): SytuiCompiledKeymap | null {
      return keymap.current();
    },
    setKeymap: keymap.replace,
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
    close,
    invalidate: (): Promise<NodeHostWriteReceipt | null> => facade.invalidate(),
    whenIdle: (): Promise<void> => facade.whenIdle(),
    suspend,
    // A loan ends with a complete frame of its own.
    repaint: () => {
      if (!loan.lent) repaint();
    },
    withTerminal: (work) => loan.withTerminal(work),
    // The native facade owns the mouse and answers this.
    setMouseReporting: () => undefined,
    dispose: close,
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
  keymap: PublicKeymapControl,
  interrupts: {
    readonly interrupt: InterruptDecision;
    readonly lifecycle: { readonly signal: () => SytuiRunSignal | null };
  },
  interactionOptions: object | undefined,
  interactionLifecycle: SytuiInteractionLifecycle,
  textSelection: TextSelectionController,
  nativeVectorGraphicsEvidence: NativeVectorGraphicsEvidenceSource,
  suspend: () => void,
  repaint: () => void,
  ownsTextSelection: boolean,
  /** Who writes the terminal; `preview` is a test's text frames of the pixel route. */
  output: "native" | "host" | "preview",
): SytuiApp<State> {
  const host = assembled.app;
  const loan = new AppTerminalLoan(assembled.lender, {
    get snapshot(): TerminalAppSnapshot {
      return host.snapshot;
    },
    holdFrames: () => host.app.holdFrames(),
    releaseFrames: () => host.app.releaseFrames(),
    repaintInFull: () => host.repaintInFull(),
    interrupt: interrupts.interrupt,
  });
  const app = bindInputBindingLifecycle(
    exposeLifecycle<State>(
      host,
      interaction,
      keymap,
      createCapabilityInspection(
        assembled.capabilities,
        (snapshot) =>
          // Without colour the app is drawn in cells: that is an answer, not an open question.
          assembled.app.styleEnvironment.noColor === true
            ? unsupportedImageRecord(snapshot)
            : nativeVectorGraphicsEvidence.record(
                snapshot,
                // A proof can be announced while the app is still opening, and only once.
                (assembled.app.snapshot.state === "active" ||
                  assembled.app.snapshot.state === "opening") &&
                  assembled.app.lastError === null,
              ),
        nativeVectorGraphicsEvidence.subscribe,
        nativeVectorGraphicsEvidence.replies,
        // Only a terminal the engine owns gets pixels; the host writer draws cells.
        () => {
          if (output === "host" || assembled.app.styleEnvironment.noColor === true) return "cells";
          return output === "preview" ? "pixels" : nativeVectorGraphicsEvidence.drawn();
        },
      ),
      interrupts.lifecycle.signal,
      interactionLifecycle,
      textSelection,
      suspend,
      repaint,
      loan,
      ownsTextSelection,
    ),
    interactionOptions,
  );
  registerAppTerminalLoan(app, loan);
  return app;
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

export function bindJobControlCallbacks(app: {
  readonly suspendForJobControl: () => void;
  readonly resumeFromJobControl: () => void;
}): readonly [() => void, () => void] {
  return [() => app.suspendForJobControl(), () => app.resumeFromJobControl()];
}
