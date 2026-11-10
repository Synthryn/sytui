import { failNativeRenderLayout } from "@sytui/host-node/_private/render-publication";
import {
  type NativeAppliedCommit,
  createNativeSession,
  type InputInteractionHost,
  type NativeCommitEvidence,
  type NativeFrameSnapshot,
  type NativeInputAdmission,
  type NativeInteractionRouteBridge,
  type NativeOrchestrator,
  type NativeOrchestratorSource,
  type NativeSessionHandle,
  type NativeSessionOwnership,
  type NativeTextSelection,
  type NodeTerminalNativeInputResult,
} from "@sytui/host-node";
import { DEFAULT_THEME, type StyleEnvironment, type StyleTheme } from "@sytui/core";
import type { createComponentReconciler } from "@sytui/jsx";
import type { UIElement } from "./public-types.ts";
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
import {
  recordNativeFacadeRuntimeError,
  recordNativeFacadeRuntimeRecoverableError,
  rejectNativeFacadeRuntimeInput,
} from "./native-facade-validation.ts";

interface SourceWithIdle<State> extends FrameSource<State> {
  readonly whenIdle?: () => Promise<void>;
}

/** Mutable coordination state shared by the native facade domains. */
export class NativeFacadeRuntime<State> {
  readonly source: SourceWithIdle<State>;
  readonly viewport: { columns: number; rows: number };
  readonly committedViewport: { columns: number; rows: number };
  readonly rootProvider: (() => UIElement | null) | undefined;
  readonly rootCommitSource: NativeRootCommitSource | undefined;
  readonly interaction: InputInteractionHost | undefined;
  readonly routeGeneration: string | undefined;
  readonly consumeInterrupts: boolean;
  readonly sessionFactory: () => NativeSessionHandle;
  readonly sessionOwnership: NativeSessionOwnership;
  readonly nativeOutputOwnership: "host" | "native";
  readonly onAcceptedAppliedCommit: NativeFacadeBridgeOptions<State>["onAcceptedAppliedCommit"];
  readonly onAcceptedMotionCommit: NativeFacadeBridgeOptions<State>["onAcceptedMotionCommit"];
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
  reconciler: ReturnType<typeof createComponentReconciler> | null = null;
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
  notifySourceCommit: ((source: string) => void) | null = null;
  motionWake: ReturnType<typeof setTimeout> | null = null;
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
  requestBackgroundDrain: () => void = () => undefined;
  queueRootCommit: (commit: NativeRootCommit) => void = () => undefined;
  disposeNow: () => Promise<void> = () => Promise.resolve();

  constructor(options: NativeFacadeBridgeOptions<State>) {
    this.source = options.source;
    this.viewport = { columns: options.viewport.columns, rows: options.viewport.rows };
    this.committedViewport = { columns: options.viewport.columns, rows: options.viewport.rows };
    this.rootProvider = options.rootProvider;
    this.rootCommitSource = options.rootCommitSource;
    this.interaction = options.interaction;
    this.routeGeneration = options.routeGeneration;
    this.consumeInterrupts = options.consumeInterrupts === true;
    this.sessionFactory = options.sessionFactory ?? createNativeSession;
    this.sessionOwnership = options.sessionOwnership ?? "app";
    this.nativeOutputOwnership = options.nativeOutputOwnership ?? "host";
    this.onAcceptedAppliedCommit = (commit) => {
      this.scheduleMotionWake(commit);
      options.onAcceptedAppliedCommit?.(commit);
    };
    this.onAcceptedMotionCommit = options.onAcceptedMotionCommit;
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
      rejectPending: (error) => this.rejectPendingNativeInput(error),
      routeBridge: () => this.nativeRouteBridge,
      session: () => this.session,
      setPending: (pending) => {
        this.pendingNativeInput = pending;
      },
      suppressNativeResize: this.suppressNativeResize,
      disposed: () => this.disposed,
      disposing: () => this.disposing,
      directEvents: this.source.direct?.events,
    });
    this.resizeNativeInput = createNativeFacadeResizeHandler({
      committedViewport: this.committedViewport,
      disposed: () => this.disposed,
      disposing: () => this.disposing,
      interaction: this.interaction,
      notifySourceCommit: (source) => this.notifySourceCommit?.(source),
      rootCommitSource: this.rootCommitSource,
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
    });
    this.failureSignal = new Promise<never>((_resolve, reject) => {
      this.rejectFailure = reject;
    });
    void this.failureSignal.catch(() => undefined);
    const sourceBoundary = createNativeFacadeSourceBoundary({
      source: this.source,
      rootCommitSource: this.rootCommitSource,
      isDisposed: () => this.disposed,
      requestBackgroundDrain: () => this.requestBackgroundDrain(),
    });
    this.sourceBoundary = sourceBoundary.source;
    this.notifySourceCommit = sourceBoundary.notifySourceCommit;
  }

  /**
   * Native evaluates transitions and animations; the next frame is scheduled only while the
   * last applied commit reports a wake delay, so an idle session schedules nothing.
   */
  scheduleMotionWake(commit: NativeAppliedCommit | null): void {
    this.cancelMotionWake();
    const delay = commit?.motionWakeDelayMicros;
    if (delay === undefined || this.disposed || this.disposing) return;
    const millis = Math.min(2_147_483_647, Math.max(1, Math.ceil(Number(delay) / 1000)));
    this.motionWake = setTimeout(() => {
      this.motionWake = null;
      if (!this.disposed && !this.disposing) this.notifySourceCommit?.("native-motion");
    }, millis);
    this.motionWake.unref();
  }

  cancelMotionWake(): void {
    if (this.motionWake === null) return;
    clearTimeout(this.motionWake);
    this.motionWake = null;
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
