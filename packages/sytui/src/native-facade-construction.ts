import type { Environment } from "./env/env.ts";
import { observeRejection } from "./runtime/promise-observation.ts";
import { NativeMotionWake } from "./native-motion-wake.ts";
import { failNativeRenderLayout } from "./host/render-publication-private.ts";
import { createNativeSession } from "./host/native.ts";
import { retryWhileNativeBackpressured } from "./host/native-backpressure.ts";
import type {
  InputInteractionHost,
  NativeCommitEvidence,
  NativeFrameSnapshot,
  NativeInputAdmission,
  NativeInteractionRouteBridge,
  NativeOrchestrator,
  NativeOrchestratorSource,
  NativeSessionHandle,
  NativeSessionOwnership,
  NativeTextSelection,
  NodeTerminalNativeInputResult,
} from "./host/index.ts";
import { DEFAULT_THEME } from "./core/style-theme.ts";
import { type StyleEnvironment, type StyleTheme } from "./core/style-types.ts";
import type { FrameSource } from "./host-source.ts";
import type { NativeRootCommit, NativeRootCommitSource } from "./native-root.ts";
import type {
  NativeFacadePendingCommit,
  NativeFacadePendingPublication,
} from "./native-facade-commit.ts";
import type { NativeFacadeBridgeOptions, NativeInputIngressHost } from "./native-facade-options.ts";
import { MAX_NATIVE_INPUT_ADMISSIONS } from "./native-input-boundary.ts";
import type { PendingNativeInput } from "./native-facade-input.ts";
import { NativeFacadeOutputQueue } from "./native-facade-output-queue.ts";
import {
  createNativeFacadeInputCallbacks,
  type NativeFacadeInputCallbacks,
} from "./native-facade-input-callbacks.ts";
import { nativeOutputContext } from "./native-facade-context.ts";
import { createNativeFacadeSourceBoundary } from "./native-facade-source.ts";
import { createNativeFacadeResizeHandler } from "./native-facade-resize.ts";
import type { createNativeFacadeReconciler } from "./native-facade-reconciler.ts";
import { NativeMouseReporting } from "./native-mouse-reporting.ts";
import { ScreenRepaint } from "./screen-repaint.ts";
import {
  recordNativeFacadeRuntimeError,
  recordNativeFacadeRuntimeRecoverableError,
  rejectNativeFacadeRuntimeInput,
} from "./native-facade-validation.ts";
import { omitUndefinedFor } from "./runtime/optional.ts";

interface SourceWithIdle<State> extends FrameSource<State> {
  readonly whenIdle?: () => Promise<void>;
}

export class NativeFacadeRuntime<State> {
  readonly source: SourceWithIdle<State>;
  readonly viewport: { columns: number; rows: number };
  readonly committedViewport: { columns: number; rows: number };
  readonly rootCommitSource: NativeRootCommitSource;
  readonly interaction: InputInteractionHost | undefined;
  readonly routeGeneration: string | undefined;
  readonly consumeInterrupts: boolean;
  readonly sessionFactory: () => NativeSessionHandle;
  readonly sessionOwnership: NativeSessionOwnership;
  readonly nativeOutputOwnership: "host" | "native";
  readonly onAcceptedAppliedCommit: NativeFacadeBridgeOptions<State>["onAcceptedAppliedCommit"];
  readonly onAcceptedMotionCommit: NativeFacadeBridgeOptions<State>["onAcceptedMotionCommit"];
  readonly onNativeWake: NativeFacadeBridgeOptions<State>["onNativeWake"];
  readonly onSessionLease: ((session: NativeSessionHandle) => void) | undefined;
  readonly onSessionLeaseFailure: (() => void) | undefined;
  readonly setNativePointerInputAdmission: (
    admitted: boolean,
    suppressHostParsedPointers?: boolean,
  ) => void;
  outputContext: ReturnType<typeof nativeOutputContext>;
  readonly inputIngressHost: NativeInputIngressHost | undefined;
  readonly selection: (() => NativeTextSelection | undefined) | undefined;
  readonly selectionFrame: NativeFacadeBridgeOptions<State>["selectionFrame"];
  readonly selectionDragging: NativeFacadeBridgeOptions<State>["selectionDragging"];
  readonly selectionPaintHost: NativeFacadeBridgeOptions<State>["selectionPaintHost"];
  readonly suppressNativeResize: ((operation: () => Promise<void>) => Promise<void>) | undefined;
  readonly theme: StyleTheme;
  styleEnvironment: StyleEnvironment;
  readonly nativeOutputAuthority: boolean;
  readonly onOutput: NativeFacadeBridgeOptions<State>["onOutput"];
  readonly onNativeRootPrepared: NativeFacadeBridgeOptions<State>["onNativeRootPrepared"];
  readonly onNativeRootAborted: NativeFacadeBridgeOptions<State>["onNativeRootAborted"];
  readonly onNativeOutputReady: NativeFacadeBridgeOptions<State>["onNativeOutputReady"];
  readonly onNativeOutputCorrelation: NativeFacadeBridgeOptions<State>["onNativeOutputCorrelation"];
  readonly onNativeOutputComplete: NativeFacadeBridgeOptions<State>["onNativeOutputComplete"];
  readonly onError: NativeFacadeBridgeOptions<State>["onError"];
  readonly nativeInputCallbacks: NativeFacadeInputCallbacks;
  readonly sourceBoundary: NativeOrchestratorSource;
  session: NativeSessionHandle | null = null;
  nativeReconciler: ReturnType<typeof createNativeFacadeReconciler> | null = null;
  orchestrator: NativeOrchestrator | null = null;
  startOperation: Promise<void> | null = null;
  disposeOperation: Promise<void> | null = null;
  disposeResourcesOperation: Promise<void> | null = null;
  disposeRequested = false;
  backgroundTail: Promise<void> = Promise.resolve();
  rootCommitTail: Promise<void> = Promise.resolve();
  backgroundPending = false;
  backgroundRunning = false;
  pendingRootCommit: NativeRootCommit | null = null;
  preparedRootCommit: NativeRootCommit | null = null;
  committedRootCommit: NativeRootCommit | null = null;
  rootCommitScheduled = false;
  removeRootCommit: (() => void) | null = null;
  removeInputIngress: (() => void) | null = null;
  nativeMouseModeLeaseRelease: (() => Promise<void>) | null = null;
  readonly mouseReporting = new NativeMouseReporting((cause) => {
    if (!this.disposed && !this.disposing) this.recordError(cause);
  });
  notifySourceCommit: ((source: string) => void) | null = null;
  readonly motionWake = new NativeMotionWake(
    () => !this.disposed && !this.disposing,
    () => {
      // The prepared root is already current, so reconcile would skip; invalidate the native epoch
      // so the wake yields a commit and the engine advances motion.
      this.nativeRootEpoch = -1n;
      this.notifySourceCommit?.("native-motion");
    },
    () => this.session?.motionWakeHeld?.() ?? false,
    () => this.source.direct.terminalFocus,
  );
  disposed = false;
  disposing = false;
  started = false;
  terminalDisposalPending = false;
  viewportEpoch = 0n;
  committedViewportEpoch = 0n;
  nativeViewportEpoch = -1n;
  rootEpoch = 0n;
  committedRootEpoch = 0n;
  appliedRootEpoch = 0n;
  nativeRootEpoch = -1n;
  lastError: unknown = null;
  failure: unknown = null;
  readonly output: NativeFacadeOutputQueue;
  recoverableOutputFailure: unknown = null;
  nativeRouteBridge: NativeInteractionRouteBridge | null = null;
  detachedDisposeOperation: Promise<void> | null = null;
  pendingNativeInput: PendingNativeInput | null = null;
  /** Settles, never rejecting, when the selection paint under way has ended. */
  selectionPainting: Promise<void> | null = null;
  readonly inputAdmissions: NativeInputAdmission[] = [];
  lastNativeCommit: NativeCommitEvidence | null = null;
  readonly pendingCommitQueue: NativeFacadePendingCommit[] = [];
  readonly pendingCommits = new Map<string, NativeFacadePendingCommit>();
  readonly nativeRecovery = new Set<string>();
  readonly abortedRecovery = new Set<string>();
  readonly pendingNativePublications: NativeFacadePendingPublication[] = [];
  readonly abortedRootEpochs = new Set<string>();
  readonly cancelledNativeRootCorrelations = new Set<string>();
  publishedSelectionFrame: NativeFrameSnapshot | null | undefined;
  readonly resizeNativeInput: (
    columns: number,
    rows: number,
  ) => Promise<NodeTerminalNativeInputResult | void>;
  readonly failureSignal: Promise<never>;
  rejectFailure: ((error: unknown) => void) | null = null;
  disposeNow: () => Promise<void> = () => Promise.resolve();
  stopAttachSignal: (() => void) | null = null;
  /** The screen may no longer show what SyTUI last wrote: say the modes again and paint it all. */
  readonly screenRepaint = new ScreenRepaint(
    async (resized) => {
      if (this.disposed || this.disposing) return;
      if (this.nativeOutputOwnership === "native") {
        // Input bound to a large frame can fill the queue for a moment.
        await retryWhileNativeBackpressured(
          () => this.session?.replayTerminalModes?.(resized),
          () => !this.disposed && !this.disposing,
        );
      }
      if (this.disposed || this.disposing) return;
      this.nativeReconciler?.forceNativeFullFrame();
    },
    (error) => {
      if (!this.disposed && !this.disposing) this.recordError(error);
    },
  );

  readonly variables: Environment | undefined;

  constructor(options: NativeFacadeBridgeOptions<State>) {
    this.source = options.source;
    this.variables = options.variables;
    this.viewport = { columns: options.viewport.columns, rows: options.viewport.rows };
    this.committedViewport = { columns: options.viewport.columns, rows: options.viewport.rows };
    this.rootCommitSource = options.rootCommitSource;
    this.interaction = options.interaction;
    this.routeGeneration = options.routeGeneration;
    this.consumeInterrupts = options.consumeInterrupts === true;
    this.sessionFactory = options.sessionFactory ?? createNativeSession;
    this.sessionOwnership = options.sessionOwnership ?? "app";
    this.nativeOutputOwnership = options.nativeOutputOwnership ?? "host";
    this.onAcceptedAppliedCommit = (commit) => {
      this.motionWake.schedule(commit);
      options.onAcceptedAppliedCommit?.(commit);
    };
    this.onAcceptedMotionCommit = options.onAcceptedMotionCommit;
    this.onNativeWake = options.onNativeWake;
    this.onSessionLease = options.onSessionLease;
    this.onSessionLeaseFailure = options.onSessionLeaseFailure;
    this.setNativePointerInputAdmission =
      options.setNativePointerInputAdmission ?? (() => undefined);
    this.outputContext = nativeOutputContext(options);
    this.inputIngressHost = options.inputIngressHost;
    this.selection = options.selection;
    this.selectionFrame = options.selectionFrame;
    this.selectionDragging = options.selectionDragging;
    this.selectionPaintHost = options.selectionPaintHost;
    this.suppressNativeResize = options.suppressNativeResize;
    this.theme = options.theme ?? DEFAULT_THEME;
    this.styleEnvironment = { ...options.styleEnvironment };
    this.nativeOutputAuthority = options.nativeOutputAuthority === true;
    this.onOutput = options.onOutput;
    this.onNativeRootPrepared = options.onNativeRootPrepared;
    this.onNativeRootAborted = options.onNativeRootAborted;
    this.onNativeOutputReady = options.onNativeOutputReady;
    this.onNativeOutputCorrelation = options.onNativeOutputCorrelation;
    this.onNativeOutputComplete = options.onNativeOutputComplete;
    this.onError = options.onError;
    this.output = new NativeFacadeOutputQueue({
      nativeOutputAuthority: this.nativeOutputAuthority,
      onComplete: this.onNativeOutputComplete,
      onOutput: this.onOutput,
      recordError: (error) => this.recordError(error),
      session: () => this.session,
    });
    this.nativeInputCallbacks = createNativeFacadeInputCallbacks({
      consumeInterrupts: this.consumeInterrupts,
      inputAdmissions: this.inputAdmissions,
      lastNativeCommit: () => this.lastNativeCommit,
      maxAdmissions: MAX_NATIVE_INPUT_ADMISSIONS,
      orchestrator: () => this.orchestrator,
      pending: () => this.pendingNativeInput,
      selectionPainting: () => this.selectionPainting,
      rejectPending: (error) => this.rejectPendingNativeInput(error),
      routeBridge: () => this.nativeRouteBridge,
      session: () => this.session,
      setPending: (pending) => {
        this.pendingNativeInput = pending;
      },
      suppressNativeResize: this.suppressNativeResize,
      disposed: () => this.disposed,
      disposing: () => this.disposing,
      directEvents: this.source.direct.events,
      onHandling: () => this.inputIngressHost?.inputHandled?.(),
    });
    this.resizeNativeInput = createNativeFacadeResizeHandler(
      omitUndefinedFor({
        committedViewport: this.committedViewport,
        disposed: () => this.disposed,
        disposing: () => this.disposing,
        directEvents: this.source.direct.events,
        interaction: this.interaction,
        notifySourceCommit: (source) => this.notifySourceCommit?.(source),
        repaint: () => this.screenRepaint.request(true),
        routeGeneration: this.routeGeneration,
        renderDimensions: options.renderDimensions,
        session: () => this.session,
        setCommittedViewportEpoch: (epoch) => {
          this.committedViewportEpoch = epoch;
        },
        setViewportEpoch: (epoch) => {
          this.viewportEpoch = epoch;
        },
        viewport: this.viewport,
        viewportEpoch: () => this.viewportEpoch,
      }),
    );
    const failure = Promise.withResolvers<never>();
    this.failureSignal = failure.promise;
    this.rejectFailure = failure.reject;
    observeRejection(this.failureSignal);
    const sourceBoundary = createNativeFacadeSourceBoundary({
      source: this.source,
    });
    this.sourceBoundary = sourceBoundary.source;
    this.notifySourceCommit = sourceBoundary.notifySourceCommit;
  }

  recordError(error: unknown): void {
    failNativeRenderLayout(this.interaction, error);
    this.nativeInputCallbacks.cancelDeferredRoutes(error);
    recordNativeFacadeRuntimeError(this, error);
  }

  recordRecoverableOutputError(error: unknown): void {
    recordNativeFacadeRuntimeRecoverableError(this, error);
  }

  rejectPendingNativeInput(error: unknown): void {
    rejectNativeFacadeRuntimeInput(this, error);
  }
}
