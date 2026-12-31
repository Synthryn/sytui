import { startTimer, type Timer } from "./runtime/timers.ts";
import { terminalLent } from "./host/held-output.ts";
import { failNativeRenderLayout } from "./host/render-publication-private.ts";
import { NativeMutationTransactionAllocator } from "./host/native-motion-transaction.ts";
import { nativeSessionOptionalInputCapabilities } from "./host/native.ts";
import type {
  InputInteractionHost,
  InputArrivalRange,
  NativeCommitEvidence,
  NativeAppliedCommit,
  NativeInteractionRouteBridge,
  NativeOrchestrator,
  NativeOrchestratorSource,
  NativeOutputWatermark,
  NativeSessionHandle,
  NativeSessionOwnership,
  NativeTextSelection,
  NodeTerminalNativeInputResult,
} from "./host/index.ts";
import { type StyleEnvironment, type StyleTheme } from "./core/style-types.ts";
import type { FrameSource } from "./host-source.ts";
import type { NativeRootCommit, NativeRootCommitSource } from "./native-root.ts";
import type { NativeInputIngressHost } from "./native-facade-options.ts";
import type { NativeFacadeInputCallbacks } from "./native-facade-input-callbacks.ts";
import { type NativeOutputHandler } from "./native-output-boundary.ts";
import {
  createNativeFacadeCommitAdmission,
  type NativeFacadeCommitAuthority,
} from "./native-facade-authority.ts";
import { createNativeFacadeReconciler } from "./native-facade-reconciler.ts";
import {
  createNativeFacadeCommitAdmissionHandler,
  handleNativeFacadeCommitAcknowledged,
  type NativeFacadePendingCommit,
  type NativeFacadePendingPublication,
} from "./native-facade-commit.ts";
import { createNativeFacadeOrchestrator } from "./native-facade-orchestrator.ts";
import {
  createNativeFacadeResizeAcknowledgementHandler,
  createNativeFacadeRouteBridge,
} from "./native-facade-routing.ts";
import { handleNativeFacadeCommitFailure } from "./native-facade-recovery.ts";
import { assertNativeFacadeHealthy, scheduleNativeFacadeDisposal } from "./native-facade-error.ts";
import { assertNativeOutputAuthority } from "./native-output-authority.ts";
import {
  establishNativeSessionLease,
  nativeMouseModeRestoreConfirmed,
} from "./native-session-lease.ts";
import { isNativeBackpressure, nativeBackpressureWait } from "./host/native-backpressure.ts";
import { isStaleGenerationRefusal } from "./host/native-stale-generation.ts";
import { isStaleCommitRefusal } from "./host/native-stale-commit.ts";
import type { nativeOutputContext } from "./native-facade-context.ts";
import type { NativeFacadeOutputQueue } from "./native-facade-output-queue.ts";
import type { NativeMouseReporting } from "./native-mouse-reporting.ts";
import { omitUndefinedFor } from "./runtime/optional.ts";
import { nativeFailure } from "./runtime/native-safe.ts";

type NativeMouseModeLeaseOutcome =
  | Readonly<{ readonly kind: "not-required" }>
  | Readonly<{ readonly kind: "unavailable" }>
  | Readonly<{
      readonly kind: "required";
      readonly submit: (operation: "acquire" | "release") => Promise<void>;
      readonly release: () => Promise<void>;
    }>;
const NATIVE_MOUSE_MODE_RELEASE_ACK_TIMEOUT_MS = 5_000;
const MAX_NATIVE_INPUT_OFFSET = (1n << 64n) - 1n;

interface PointerArrivalGate {
  /** Counts fed bytes; the returned function takes them back when the feed is refused. */
  readonly record: (
    bytes: Uint8Array,
    ranges: readonly InputArrivalRange[] | undefined,
  ) => () => void;
  /** Open the gate to bytes that arrive after `watermark`, the last one before the lease request. */
  readonly open: (watermark: bigint | null) => void;
  readonly admit: (offset: string | null | undefined) => boolean;
}

/**
 * Counts every byte fed to the native input stream from the start, so record
 * offsets stay aligned, but admits pointer records only from bytes that
 * arrived after the mouse lease was requested. The terminal reports the mouse
 * as soon as the mode is written, which can be before the acknowledgement is read.
 */
function createPointerArrivalGate(): PointerArrivalGate {
  let openedAfter: bigint | null = null;
  let nextOffset = 0n;
  let firstAllowedOffset: bigint | null = null;
  let lastArrival = 0n;
  let unknown = false;
  return {
    open: (watermark) => {
      if (watermark === null) unknown = true;
      else openedAfter = watermark;
    },
    record: (bytes, ranges) => {
      const before = { nextOffset, firstAllowedOffset, lastArrival, unknown };
      const takeBack = (): void => {
        ({ nextOffset, firstAllowedOffset, lastArrival, unknown } = before);
      };
      if (bytes.byteLength === 0 || unknown) return takeBack;
      let end = 0;
      for (const range of ranges ?? []) {
        if (
          range.start !== end ||
          !Number.isSafeInteger(range.end) ||
          range.end <= end ||
          range.end > bytes.byteLength ||
          range.sequenceStartArrival < lastArrival ||
          range.sequenceStartArrival <= 0n ||
          (firstAllowedOffset !== null &&
            openedAfter !== null &&
            range.sequenceStartArrival <= openedAfter)
        ) {
          unknown = true;
          return takeBack;
        }
        if (
          firstAllowedOffset === null &&
          openedAfter !== null &&
          range.sequenceStartArrival > openedAfter
        ) {
          firstAllowedOffset = nextOffset + BigInt(range.start);
        }
        lastArrival = range.sequenceStartArrival;
        end = range.end;
      }
      if (end !== bytes.byteLength || nextOffset + BigInt(end) > MAX_NATIVE_INPUT_OFFSET) {
        unknown = true;
        return takeBack;
      }
      nextOffset += BigInt(end);
      return takeBack;
    },
    admit: (offset) =>
      !unknown &&
      firstAllowedOffset !== null &&
      typeof offset === "string" &&
      /^(0|[1-9][0-9]*)$/u.test(offset) &&
      BigInt(offset) >= firstAllowedOffset &&
      BigInt(offset) < nextOffset,
  };
}

interface NativeFacadeStartContext<State> {
  readonly source: FrameSource<State>;
  readonly sourceBoundary: NativeOrchestratorSource;
  readonly viewport: { columns: number; rows: number };
  readonly committedViewport: { columns: number; rows: number };
  readonly committedViewportEpoch: () => bigint;
  readonly committedRootCommit: () => NativeRootCommit | null;
  readonly preparedRootCommit: () => NativeRootCommit | null;
  readonly rootCommitSource: NativeRootCommitSource;
  readonly rootEpoch: () => bigint;
  readonly routeGeneration: string | undefined;
  readonly nativeRootEpoch: () => bigint;
  readonly nativeViewportEpoch: () => bigint;
  readonly setNativeRootEpoch: (epoch: bigint) => void;
  readonly setNativeViewportEpoch: (epoch: bigint) => void;
  readonly interaction: InputInteractionHost | undefined;
  readonly theme: StyleTheme;
  readonly styleEnvironment: StyleEnvironment;
  readonly sessionFactory: () => NativeSessionHandle;
  readonly sessionOwnership: NativeSessionOwnership;
  readonly onSessionLease: ((session: NativeSessionHandle) => void) | undefined;
  readonly onSessionLeaseFailure: (() => void) | undefined;
  readonly nativeOutputOwnership: "host" | "native";
  readonly nativeOutputAuthority: boolean;
  readonly onOutput: NativeOutputHandler | undefined;
  readonly onNativeOutputReady: (() => void) | undefined;
  readonly output: NativeFacadeOutputQueue;
  readonly outputContext: ReturnType<typeof nativeOutputContext>;
  readonly nativeInputCallbacks: NativeFacadeInputCallbacks;
  readonly inputIngressHost: NativeInputIngressHost | undefined;
  readonly selection: (() => NativeTextSelection | undefined) | undefined;
  readonly pendingCommitQueue: NativeFacadePendingCommit[];
  readonly pendingCommits: Map<string, NativeFacadePendingCommit>;
  readonly nativeRecovery: Set<string>;
  readonly abortedRecovery: Set<string>;
  readonly abortedRootEpochs: Set<string>;
  readonly pendingNativePublications: NativeFacadePendingPublication[];
  readonly onNativeRootAborted:
    | ((correlation: { readonly frame: string; readonly rootEpoch: string }) => void)
    | undefined;
  readonly onNativeOutputCorrelation: ((watermark: NativeOutputWatermark) => void) | undefined;
  readonly cancelledCorrelations: Set<string>;
  readonly getNativeCommitAuthority: () => NativeFacadeCommitAuthority;
  readonly abortStaleRoot: (rootEpoch: string) => boolean;
  readonly forceFullFrameAfterNextRoot: () => void;
  readonly resizeNativeInput: (
    columns: number,
    rows: number,
  ) => Promise<NodeTerminalNativeInputResult | void>;
  readonly isStarting: () => boolean;
  readonly isDisposed: () => boolean;
  readonly getFailure: () => unknown;
  readonly getNativeReconciler: () => ReturnType<typeof createNativeFacadeReconciler> | null;
  readonly getNativeRouteBridge: () => NativeInteractionRouteBridge | null;
  readonly recoverableOutputFailure: () => unknown;
  readonly clearRecoverableOutputFailure: () => void;
  readonly setLastNativeCommit: (commit: NativeCommitEvidence) => void;
  readonly onAcceptedAppliedCommit: ((commit: NativeAppliedCommit | null) => void) | undefined;
  readonly onAcceptedMotionCommit: ((commit: NativeAppliedCommit) => void) | undefined;
  readonly onNativeWake: (() => void) | undefined;
  readonly setSessionLease: (release: () => void, session: NativeSessionHandle) => void;
  readonly hasSessionLease: () => boolean;
  readonly setNativePointerInputAdmission: (
    admitted: boolean,
    suppressHostParsedPointers?: boolean,
  ) => void;
  readonly setNativeMouseModeLeaseRelease: (release: (() => Promise<void>) | null) => void;
  readonly mouseReporting: NativeMouseReporting;
  readonly setNativeRouteBridge: (bridge: NativeInteractionRouteBridge | null) => void;
  readonly setNativeReconciler: (
    reconciler: ReturnType<typeof createNativeFacadeReconciler>,
  ) => void;
  readonly setOrchestrator: (orchestrator: NativeOrchestrator) => void;
  readonly setRemoveInputIngress: (remove: (() => void) | null) => void;
  readonly requestReconcile: (source: string) => void;
  readonly recordError: (error: unknown) => void;
  readonly recordRecoverableOutputError: (error: unknown) => void;
  readonly disposeNow: () => Promise<void>;
  readonly disposeRequested: () => boolean;
  readonly takeTerminalDisposalPending: () => boolean;
  readonly markTerminalDisposalPending: () => void;
  readonly setStarted: (started: boolean) => void;
}

function prepareNativePresentation(session: NativeSessionHandle): void {
  if (session.deferPresentation !== undefined && session.presentCommit !== undefined) {
    session.deferPresentation();
  } else if (session.headless === false) {
    throw new Error(
      "physical native output requires Rust prepared presentation; rebuild the native artifact",
    );
  }
}

export async function startNativeFacade<State>(
  context: NativeFacadeStartContext<State>,
): Promise<void> {
  try {
    context.setNativePointerInputAdmission(context.nativeOutputOwnership !== "native", false);
    const session = context.sessionFactory();
    if (!context.hasSessionLease()) {
      establishNativeSessionLease(
        session,
        context.setSessionLease,
        context.onSessionLease,
        context.onSessionLeaseFailure,
      );
    }
    if (context.nativeOutputAuthority)
      assertNativeOutputAuthority(session, context.onOutput, context.nativeOutputOwnership);
    prepareNativePresentation(session);
    // A direct React source already stamped its mutation transactions from this allocator.
    const transactionAllocator =
      context.source.direct.transactionAllocator ?? new NativeMutationTransactionAllocator();
    const routeBridge = createNativeFacadeRouteBridge(
      context.interaction,
      context.routeGeneration,
      context.preparedRootCommit()?.artifacts,
    );
    context.setNativeRouteBridge(routeBridge);
    const reconciler = createNativeFacadeReconciler({
      committedRootCommit: context.committedRootCommit,
      committedViewport: context.committedViewport,
      committedViewportEpoch: context.committedViewportEpoch,
      currentAuthority: context.getNativeCommitAuthority,
      interaction: context.interaction,
      selection: context.selection,
      nativeRootEpoch: context.nativeRootEpoch,
      nativeViewportEpoch: context.nativeViewportEpoch,
      pendingCommitQueue: context.pendingCommitQueue,
      ...context.outputContext,
      preparedRootCommit: context.preparedRootCommit,
      rootCommitSource: context.rootCommitSource,
      rootEpoch: context.rootEpoch,
      setNativeRootEpoch: context.setNativeRootEpoch,
      setNativeViewportEpoch: context.setNativeViewportEpoch,
      requestReconcile: context.requestReconcile,
      source: context.source,
      styleEnvironment: context.styleEnvironment,
      theme: context.theme,
      viewport: context.viewport,
    });
    context.setNativeReconciler(reconciler);
    const orchestrator = createNativeFacadeStartOrchestrator(
      context,
      session,
      routeBridge,
      reconciler,
      transactionAllocator,
    );
    context.setOrchestrator(orchestrator);
    context.nativeInputCallbacks.setRouteIdentity(routeBridge);
    const inputCapabilities = nativeSessionOptionalInputCapabilities(session);
    const mouseModeLease = createNativeMouseModeLease(context, session, routeBridge);
    const hasMouseModeLease = mouseModeLease.kind === "required";
    setNativePointerAdmissionForLease(context, mouseModeLease);
    if (hasMouseModeLease) context.nativeInputCallbacks.setPointerRecordAdmission(() => false);
    // Probe replies must be read before the first commit so graphics proof can settle;
    // pointer records stay fenced until the lease is requested.
    const arrivalGate = hasMouseModeLease ? createPointerArrivalGate() : undefined;
    if (mouseModeLease.kind !== "unavailable") {
      attachNativeInputIngress(context, inputCapabilities, arrivalGate);
    }
    assertNativeFacadeStarting(context, hasMouseModeLease);
    await orchestrator.flush();
    assertNativeFacadeStarting(context, hasMouseModeLease);
    await context.output.queueAndSettle();
    assertNativeFacadeStarting(context, hasMouseModeLease);
    if (mouseModeLease.kind === "required") {
      context.setNativeMouseModeLeaseRelease(mouseModeLease.release);
      if (arrivalGate !== undefined) {
        arrivalGate.open(context.inputIngressHost?.inputArrivalWatermark?.() ?? null);
        context.nativeInputCallbacks.setPointerRecordAdmission(arrivalGate.admit);
        // Host-parsed pointers stay suppressed until the worker answers.
        context.setNativePointerInputAdmission(true, true);
      }
      const { submit } = mouseModeLease;
      await context.mouseReporting.bind(async (reporting) => {
        if (!reporting) {
          context.nativeInputCallbacks.setPointerRecordAdmission(() => false);
          context.setNativePointerInputAdmission(false, true);
          context.source.direct.events.releasePointers();
          context.interaction?.cancelPointer();
          await submit("release");
          return;
        }
        if (arrivalGate !== undefined) {
          context.nativeInputCallbacks.setPointerRecordAdmission(arrivalGate.admit);
        }
        await submit("acquire");
        if (context.isDisposed() || context.disposeRequested()) return;
        if (context.mouseReporting.wanted) context.setNativePointerInputAdmission(true, false);
      });
      if (context.isDisposed() || context.disposeRequested()) throw disposedDuringStartup(context);
    }
    context.onNativeOutputReady?.();
    assertNativeFacadeStarting(context, hasMouseModeLease);
    assertNativeFacadeHealthy(context.getFailure(), orchestrator.lastError);
    context.setStarted(true);
  } catch (error: unknown) {
    context.recordError(error);
    const terminalDisposalPending = context.takeTerminalDisposalPending();
    try {
      if (!context.disposeRequested() || terminalDisposalPending) await context.disposeNow();
    } catch (cleanupError: unknown) {
      throw new AggregateError([error, cleanupError], "native facade startup failed", {
        cause: cleanupError,
      });
    }
    throw nativeFailure(error);
  }
}

function assertNativeFacadeStarting<State>(
  context: NativeFacadeStartContext<State>,
  hasMouseModeLease: boolean,
): void {
  if (context.isDisposed() || (hasMouseModeLease && context.disposeRequested())) {
    throw disposedDuringStartup(context);
  }
}

/** A failure that tore the bridge down is the reason startup ended; only a bare disposal says so itself. */
function disposedDuringStartup<State>(context: NativeFacadeStartContext<State>): Error {
  const failure = context.getFailure();
  return failure === null
    ? new Error("native facade bridge was disposed during startup")
    : nativeFailure(failure);
}

function createNativeMouseModeLease<State>(
  context: NativeFacadeStartContext<State>,
  session: NativeSessionHandle,
  routeBridge: NativeInteractionRouteBridge | null,
): NativeMouseModeLeaseOutcome {
  if (
    context.nativeOutputOwnership !== "native" ||
    context.outputContext.modes?.mouse !== true ||
    context.inputIngressHost === undefined ||
    session.headless === true ||
    routeBridge === null
  ) {
    return Object.freeze({ kind: "not-required" });
  }
  const observation = session.terminalObservation?.call(session);
  if (
    observation === undefined ||
    observation === null ||
    !Object.is(observation.headless, false) ||
    !Object.is(observation.inputIsTerminal, true) ||
    !Object.is(observation.outputIsTerminal, true)
  ) {
    return Object.freeze({ kind: "not-required" });
  }
  const setMouseModeLease = session.setMouseModeLease;
  if (typeof setMouseModeLease !== "function") return Object.freeze({ kind: "unavailable" });
  // Frames may still be on their way, and a large one can fill the queue: it drains.
  const request = async (operation: "acquire" | "release"): Promise<void> => {
    const backpressure = nativeBackpressureWait();
    for (;;) {
      try {
        await setMouseModeLease.call(session, { operation });
        return;
      } catch (cause: unknown) {
        if (!isNativeBackpressure(cause) || backpressure.expired()) throw cause;
      }
      await backpressure.wait();
    }
  };
  let releaseOperation: Promise<void> | null = null;
  let restorationConfirmed = false;
  const confirmRestoration = (): void => {
    restorationConfirmed = true;
    context.setNativeMouseModeLeaseRelease(null);
  };
  const release = (): Promise<void> => {
    context.nativeInputCallbacks.setPointerRecordAdmission(() => false);
    context.setNativePointerInputAdmission(false, true);
    // A lent terminal had its modes restored when it was lent, and takes no write until it is back.
    if (restorationConfirmed || terminalLent() || nativeMouseModeRestoreConfirmed(session)) {
      confirmRestoration();
      return Promise.resolve();
    }
    if (releaseOperation === null) {
      const released = Promise.resolve().then(() => request("release"));
      releaseOperation = released.then(
        () => {
          confirmRestoration();
          return undefined;
        },
        (cause: unknown) => {
          if (nativeMouseModeRestoreConfirmed(session)) {
            confirmRestoration();
            return undefined;
          }
          releaseOperation = null;
          throw nativeMouseModeRestorationUnknown(cause);
        },
      );
    }
    return awaitNativeMouseModeRelease(session, releaseOperation, confirmRestoration);
  };
  return Object.freeze({
    kind: "required",
    submit: async (operation): Promise<void> => {
      // A resize admitted while the command waits for the worker moves the terminal generation,
      // and the worker then refuses the command. The terminal is the same one: ask again.
      for (;;) {
        try {
          await request(operation);
          return;
        } catch (cause: unknown) {
          // A later call asked for the opposite: repeating this one would undo it.
          if (context.mouseReporting.wanted !== (operation === "acquire")) return;
          if (
            context.isDisposed() ||
            context.disposeRequested() ||
            !isStaleGenerationRefusal(cause)
          )
            throw cause;
        }
      }
    },
    release,
  });
}

function setNativePointerAdmissionForLease<State>(
  context: NativeFacadeStartContext<State>,
  lease: NativeMouseModeLeaseOutcome,
): void {
  const fenceHostParsedPointers =
    context.nativeOutputOwnership === "native" &&
    (lease.kind === "required" || lease.kind === "unavailable");
  context.setNativePointerInputAdmission(
    context.nativeOutputOwnership !== "native",
    fenceHostParsedPointers,
  );
}

function nativeMouseModeRestorationUnknown(cause: unknown): Error {
  return new Error(
    "native mouse mode restoration is unknown; retry facade disposal while the session is live or restore terminal mouse reporting before reusing it",
    { cause },
  );
}

function awaitNativeMouseModeRelease(
  session: NativeSessionHandle,
  operation: Promise<void>,
  confirmRestoration: () => void,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let timer: Timer;
    const finish = (settle: () => void): void => {
      if (settled) return;
      settled = true;
      timer.cancel();
      settle();
    };
    timer = startTimer(() => {
      if (nativeMouseModeRestoreConfirmed(session)) {
        confirmRestoration();
        finish(resolve);
      } else {
        finish(() =>
          reject(
            nativeMouseModeRestorationUnknown(
              new Error("native mouse mode release acknowledgement timed out"),
            ),
          ),
        );
      }
    }, NATIVE_MOUSE_MODE_RELEASE_ACK_TIMEOUT_MS);
    void operation.then(
      () => finish(resolve),
      (cause: unknown) => finish(() => reject(cause)),
    );
  });
}

function attachNativeInputIngress<State>(
  context: NativeFacadeStartContext<State>,
  inputCapabilities: ReturnType<typeof nativeSessionOptionalInputCapabilities>,
  arrivalGate?: PointerArrivalGate,
): void {
  const host = context.inputIngressHost;
  context.setRemoveInputIngress(
    host?.attachNativeInputIngress({
      feedInput: (bytes, ranges) => {
        const refused = arrivalGate?.record(bytes, ranges);
        try {
          return context.nativeInputCallbacks.feedNativeInput(bytes, ranges);
        } catch (error: unknown) {
          refused?.();
          throw error;
        }
      },
      ...(inputCapabilities.pendingInputDeadline === undefined
        ? {}
        : { pendingDeadline: context.nativeInputCallbacks.pendingDeadlineNativeInput }),
      ...(inputCapabilities.advanceInput === undefined
        ? {}
        : { advanceInput: context.nativeInputCallbacks.advanceNativeInput }),
      resize: context.resizeNativeInput,
      ...(inputCapabilities.eof === undefined
        ? {}
        : { eof: context.nativeInputCallbacks.eofNativeInput }),
      ...(inputCapabilities.signal === undefined
        ? {}
        : { signal: context.nativeInputCallbacks.signalNativeInput }),
      ...(inputCapabilities.composition === undefined
        ? {}
        : { composition: context.nativeInputCallbacks.compositionNativeInput }),
    }) ?? null,
  );
  // A terminal answers probes during the first commit; read before it so those replies are not left unread.
  host?.primeInputRead?.();
}

function failTerminally<State>(context: NativeFacadeStartContext<State>, error: unknown): void {
  const startup = context.isStarting();
  if (startup) context.markTerminalDisposalPending();
  context.recordError(error);
  if (!startup) scheduleNativeFacadeDisposal(context.disposeNow, context.recordError);
}

/** A dropped full frame still owes the screen its repaint: the caller asks for a fresh one. */
function supersededFullFrame(
  failed: NativeFacadePendingCommit | undefined,
  recoveryRequired: boolean | undefined,
  error: unknown,
): boolean {
  return (
    failed?.context.fullFrame === true && recoveryRequired !== true && isStaleCommitRefusal(error)
  );
}

type CommitFailure = Parameters<typeof handleNativeFacadeCommitFailure>[0];

function failNativeCommit<State>(
  context: NativeFacadeStartContext<State>,
  transaction: CommitFailure["transaction"],
  recoveryRequired: CommitFailure["recoveryRequired"],
  error: unknown,
): ReturnType<typeof handleNativeFacadeCommitFailure> {
  const failed = transaction === null ? undefined : context.pendingCommits.get(transaction);
  failNativeRenderLayout(context.interaction, error, failed?.context.frame);
  const rootEpoch = failed?.context.rootEpoch;
  try {
    return handleNativeFacadeCommitFailure({
      transaction,
      recoveryRequired,
      error,
      pendingCommits: context.pendingCommits,
      pendingCommitQueue: context.pendingCommitQueue,
      pendingPublications: context.pendingNativePublications,
      recoveryTransactions: context.nativeRecovery,
      onRecoverableError: context.recordRecoverableOutputError,
    });
  } finally {
    if (supersededFullFrame(failed, recoveryRequired, error)) {
      // Resubmitting a root the native session has already passed is refused as stale again, and
      // so on forever: the repaint rides the first root newer than the one that was dropped.
      if (failed !== undefined && context.rootEpoch() > BigInt(failed.context.rootEpoch)) {
        context.getNativeReconciler()?.forceNativeFullFrame();
      } else context.forceFullFrameAfterNextRoot();
    }
    const inputFailure = new Error("native commit failed before input publication", {
      cause: error,
    });
    if (recoveryRequired === true || rootEpoch === undefined) {
      context.nativeInputCallbacks.cancelDeferredRoutesForFailure(inputFailure);
    } else {
      context.nativeInputCallbacks.cancelDeferredRoutesForRootEpoch(rootEpoch, inputFailure);
    }
  }
}

function createNativeFacadeStartOrchestrator<State>(
  context: NativeFacadeStartContext<State>,
  session: NativeSessionHandle,
  routeBridge: NativeInteractionRouteBridge | null,
  reconciler: ReturnType<typeof createNativeFacadeReconciler>,
  transactionAllocator: NativeMutationTransactionAllocator,
): NativeOrchestrator {
  let committedScene: NativeFacadePendingCommit | undefined;
  const terminalFailure = (error: unknown): void => failTerminally(context, error);
  return createNativeFacadeOrchestrator({
    session,
    sessionOwnership: context.sessionOwnership,
    source: context.sourceBoundary,
    routeBridge,
    transactionAllocator,
    onInput: context.nativeInputCallbacks.routeNativeInput,
    onInputRecords: context.nativeInputCallbacks.routeNativeInputRecords,
    onResizeAcknowledged: createNativeFacadeResizeAcknowledgementHandler(routeBridge),
    onCommitAdmitted: createNativeFacadeCommitAdmissionHandler({
      abortedRootEpochs: context.abortedRootEpochs,
      abortedRecoveryTransactions: context.abortedRecovery,
      nativeRecoveryTransactions: context.nativeRecovery,
      pendingCommitQueue: context.pendingCommitQueue,
      pendingCommits: context.pendingCommits,
    }),
    onCommitFailure: (transaction, recoveryRequired, error) =>
      failNativeCommit(context, transaction, recoveryRequired, error),
    onOutputPending: () => context.output.queueAndSettle(),
    onNativeWake: () => context.onNativeWake?.(),
    onTerminalFailure: terminalFailure,
    onStyleDiagnostics: (diagnostics) => {
      try {
        context.source.direct.reportStyleDiagnostics(diagnostics);
      } catch (error) {
        // Strict utilities: the first refused declaration fails the start or the commit.
        terminalFailure(error);
      }
    },
    shouldAdmitCommit: createNativeFacadeCommitAdmission(
      context.abortedRootEpochs,
      context.pendingCommitQueue,
      context.getNativeCommitAuthority,
      (rootEpoch) => {
        // Abort the stale root so its output barrier settles and the app rebuilds at the live viewport.
        // A stale root that is already committed cannot be rebuilt by the reconciler (it reuses the
        // committed root's viewport), so forcing a frame would resubmit it forever; the source's
        // next root commit replaces it.
        const aborted = context.abortStaleRoot(rootEpoch);
        if (aborted) context.getNativeReconciler()?.forceNativeFullFrame();
      },
    ),
    onCommitAcknowledged: (acknowledgement, _reason, applied, kind, submission) => {
      context.output.prepare(applied);
      const acknowledgedScene = context.pendingCommits.get(acknowledgement.transaction);
      return handleNativeFacadeCommitAcknowledged(
        omitUndefinedFor({
          acknowledgement,
          applied,
          kind,
          submission,
          abortedRootEpochs: context.abortedRootEpochs,
          pendingCommits: context.pendingCommits,
          committedScene,
          output: context.output,
          onNativeOutputCorrelation: context.onNativeOutputCorrelation,
          onAcceptedAppliedCommit: (commit) => {
            committedScene = acknowledgedScene;
            context.onAcceptedAppliedCommit?.(commit);
          },
          onAcceptedMotionCommit: (commit) => context.onAcceptedMotionCommit?.(commit),
          onNativeRootAborted: context.onNativeRootAborted,
          cancelledCorrelations: context.cancelledCorrelations,
          disposed: context.isDisposed,
          failure: context.getFailure,
          currentArtifacts: () => context.interaction?.artifacts,
          currentAuthority: context.getNativeCommitAuthority,
          pendingCommitQueue: context.pendingCommitQueue,
          deferPublicationUntilCommit: context.preparedRootCommit() !== null,
          interaction: context.interaction,
          onPublished: context.setLastNativeCommit,
          reportFailure: context.recordError,
          pendingPublications: context.pendingNativePublications,
          routeBridge: context.getNativeRouteBridge(),
          nativeRecoveryTransactions: context.nativeRecovery,
          recoverableOutputFailure: context.recoverableOutputFailure,
          clearRecoverableOutputFailure: context.clearRecoverableOutputFailure,
        }),
      );
    },
    beforeSessionDispose: () => context.output.queueAndSettle(),
    reconciler,
    columns: context.viewport.columns,
    rows: context.viewport.rows,
    onError: context.recordError,
  });
}
