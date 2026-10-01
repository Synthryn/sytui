import {
  type InputCompositionPhase,
  type InputParserSignal,
  type NativeCommitEvidence,
  type NativeInputAdmission,
  type NativeInputDeadline,
  type NativeInputRecord,
  type NativeInteractionRouteBridge,
  type NativeSessionHandle,
  type NodeTerminalNativeInputResult,
  type SemanticEventBatch,
  nativeSessionOptionalInputCapabilities,
} from "@sytui/host-node";
import {
  admitNativeInput,
  feedNativeInput as feedNativeInputOperation,
  routeNativeInput as routeNativeInputOperation,
  routeNativeInputRecords as routeNativeInputRecordsOperation,
  type NativeInputFeedState,
  type NativeInputRouteState,
  type PendingNativeInput,
} from "./native-facade-input.ts";

export interface NativeFacadeInputCallbackState {
  readonly consumeInterrupts: boolean;
  readonly inputAdmissions: NativeInputAdmission[];
  readonly lastNativeCommit: () => NativeCommitEvidence | null;
  readonly maxAdmissions: number;
  readonly pending: () => PendingNativeInput | null;
  readonly rejectPending: (error: unknown) => void;
  readonly routeBridge: () => NativeInteractionRouteBridge | null;
  readonly session: () => NativeSessionHandle | null;
  readonly setPending: (pending: PendingNativeInput | null) => void;
  readonly suppressNativeResize: ((operation: () => Promise<void>) => Promise<void>) | undefined;
  readonly disposed: () => boolean;
  readonly disposing: () => boolean;
  readonly onDeferredRouteError: (error: unknown) => void;
}

export interface NativeFacadeInputCallbacks {
  readonly setPointerRecordAdmission: (
    admit: ((offset: string | null | undefined) => boolean) | null,
  ) => void;
  readonly routeNativeInput: (
    batch: SemanticEventBatch,
    admissions?: readonly NativeInputAdmission[],
  ) => Promise<void>;
  readonly routeNativeInputRecords: (
    records: readonly NativeInputRecord[],
    admissions?: readonly NativeInputAdmission[],
  ) => Promise<void>;
  readonly feedNativeInput: (bytes: Uint8Array) => void | Promise<NodeTerminalNativeInputResult>;
  readonly pendingDeadlineNativeInput: () => NativeInputDeadline;
  readonly advanceNativeInput: (
    generation: string,
  ) => void | Promise<NodeTerminalNativeInputResult>;
  readonly eofNativeInput: () => void | Promise<NodeTerminalNativeInputResult>;
  readonly signalNativeInput: (
    signal: InputParserSignal,
  ) => void | Promise<NodeTerminalNativeInputResult>;
  readonly compositionNativeInput: (
    phase: InputCompositionPhase,
    preedit: string,
    cursor?: number,
  ) => void | Promise<NodeTerminalNativeInputResult>;
  readonly notifyNativeCommitPublished: (commit: NativeCommitEvidence | null) => void;
  readonly cancelDeferredRoutes: (error?: unknown) => void;
  readonly cancelDeferredRoutesForRootEpoch: (rootEpoch: string, error?: unknown) => void;
  readonly cancelDeferredRoutesForFailure: (error?: unknown) => void;
  readonly hasDeferredRoutes: () => boolean;
  readonly whenRoutesIdle: () => Promise<void>;
}

interface NativeInputPublicationWatermark {
  readonly transaction: bigint;
  readonly sceneRevision: bigint;
  readonly rootEpoch: string;
}

interface DeferredNativeInputRoute {
  readonly recordCount: number;
  readonly route: () => Promise<void>;
  readonly routeBridge: NativeInteractionRouteBridge;
  readonly routeGeneration: string;
  readonly watermark: NativeInputPublicationWatermark;
}

interface DeferredRoutesIdle {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

function createDeferredRoutesIdle(): DeferredRoutesIdle {
  let finish: (() => void) | null = null;
  const promise = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return Object.freeze({
    promise,
    resolve: (): void => {
      const complete = finish;
      finish = null;
      complete?.();
    },
  });
}

const MAX_NATIVE_INPUT_WATERMARK = (1n << 64n) - 1n;

class NativeInputPublicationGate {
  readonly #state: NativeFacadeInputCallbackState;
  readonly #routes: DeferredNativeInputRoute[] = [];
  #recordCount = 0;
  #draining = false;
  #activeRoute: DeferredNativeInputRoute | null = null;
  #closed = false;
  #idle: DeferredRoutesIdle | null = null;

  constructor(state: NativeFacadeInputCallbackState) {
    this.#state = state;
  }

  defer(
    records: readonly NativeInputRecord[],
    admissions: readonly NativeInputAdmission[],
    route: () => Promise<void>,
  ): boolean {
    if (records.length === 0 || this.#closed) return false;
    const watermark = nativeInputPublicationWatermark(admissions);
    const routeBridge = this.#state.routeBridge();
    if (watermark === null || routeBridge === null || routeBridge.closed) return false;
    const head = this.#routes[0];
    if (
      this.#activeRoute === null &&
      head !== undefined &&
      !sameDeferredRouteRoute(head, routeBridge)
    ) {
      this.#clear(new Error("native input route changed before publication"), false);
      return true;
    }
    if (
      this.#routes.length === 0 &&
      !nativeInputPublicationIsPending(watermark, this.#state.lastNativeCommit())
    ) {
      return false;
    }
    if (records.length > this.#state.maxAdmissions - this.#recordCount) {
      const error = new Error("deferred native input record queue exceeded the admission bound");
      this.#clear(error, false);
      throw error;
    }
    this.#idle ??= createDeferredRoutesIdle();
    this.#routes.push(
      Object.freeze({
        recordCount: records.length,
        route,
        routeBridge,
        routeGeneration: routeBridge.routeGeneration,
        watermark,
      }),
    );
    this.#recordCount += records.length;
    return true;
  }

  notifyPublished(commit: NativeCommitEvidence | null): void {
    if (this.#routes.length === 0) return;
    if (commit === null || this.#closed) {
      this.#clear(new Error("native input publication was invalidated"), false);
      return;
    }
    const head = this.#routes[0];
    if (head !== undefined && !sameDeferredRouteRoute(head, this.#state.routeBridge())) {
      this.#clear(new Error("native input route changed before publication"), false);
      return;
    }
    void this.#drain();
  }

  cancel(error?: unknown): void {
    this.#clear(error ?? new Error("native input publication was cancelled"), true);
  }

  cancelForRootEpoch(rootEpoch: string, error?: unknown): void {
    if (!this.#routes.some((route) => route.watermark.rootEpoch === rootEpoch)) return;
    this.#clear(error ?? new Error("native input admission root was aborted"), false);
  }

  cancelForFailure(error?: unknown): void {
    this.#clear(error ?? new Error("native commit failed before input publication"), false);
  }

  hasPending(): boolean {
    return this.#routes.length > 0 || this.#draining;
  }

  whenIdle(): Promise<void> {
    return this.#idle?.promise ?? Promise.resolve();
  }

  #resolveIdle(): void {
    if (this.#draining || this.#routes.length > 0) return;
    const idle = this.#idle;
    this.#idle = null;
    idle?.resolve();
  }

  #rejectPendingRead(error: unknown): void {
    const pending = this.#state.pending();
    if (pending === null) return;
    pending.settled = true;
    this.#state.rejectPending(error);
  }

  #clear(error: unknown, close: boolean): void {
    if (close) this.#closed = true;
    if (this.#routes.length === 0) {
      this.#resolveIdle();
      return;
    }
    const active = this.#activeRoute;
    this.#routes.splice(0, this.#routes.length, ...(active === null ? [] : [active]));
    this.#recordCount = active?.recordCount ?? 0;
    this.#rejectPendingRead(error);
    this.#resolveIdle();
  }

  async #drain(): Promise<void> {
    if (this.#draining || this.#closed) return;
    this.#draining = true;
    try {
      while (this.#routes.length > 0) {
        if (this.#closed) break;
        const pending = this.#routes[0];
        if (pending === undefined) break;
        if (
          nativeInputPublicationStatus(pending.watermark, this.#state.lastNativeCommit()) ===
          "pending"
        ) {
          break;
        }
        if (!sameDeferredRouteRoute(pending, this.#state.routeBridge())) {
          this.#clear(new Error("native input route changed before publication"), false);
          break;
        }
        this.#activeRoute = pending;
        try {
          await pending.route();
        } catch (error: unknown) {
          this.#clear(error, true);
          this.#state.onDeferredRouteError(error);
          break;
        } finally {
          this.#activeRoute = null;
          if (this.#routes[0] === pending) {
            this.#routes.shift();
            this.#recordCount -= pending.recordCount;
          }
        }
      }
    } finally {
      this.#draining = false;
      this.#resolveIdle();
      const next = this.#routes[0];
      if (
        next !== undefined &&
        !this.#closed &&
        nativeInputPublicationStatus(next.watermark, this.#state.lastNativeCommit()) !== "pending"
      ) {
        void this.#drain();
      }
    }
  }
}

export function createNativeFacadeInputCallbacks(
  state: NativeFacadeInputCallbackState,
): NativeFacadeInputCallbacks {
  let admitPointerRecord: ((offset: string | null | undefined) => boolean) | null = null;
  const publicationGate = new NativeInputPublicationGate(state);
  const deferNativeInputRecords = publicationGate.defer.bind(publicationGate);
  const routeNativeInput = async (
    batch: SemanticEventBatch,
    admissions?: readonly NativeInputAdmission[],
  ): Promise<void> => {
    await routeNativeInputOperation(
      nativeInputRouteState(state, admitPointerRecord, deferNativeInputRecords),
      batch,
      admissions,
    );
  };
  const routeNativeInputRecords = async (
    records: readonly NativeInputRecord[],
    admissions?: readonly NativeInputAdmission[],
  ): Promise<void> => {
    await routeNativeInputRecordsOperation(
      nativeInputRouteState(state, admitPointerRecord, deferNativeInputRecords),
      records,
      admissions,
    );
  };
  const feedNativeInput = (bytes: Uint8Array): void | Promise<NodeTerminalNativeInputResult> => {
    if (state.disposed() && !state.disposing()) {
      throw new Error("native facade bridge is disposed");
    }
    const session = state.session();
    if (session === null) throw new Error("native input arrived before the native session started");
    return feedNativeInputOperation(nativeInputFeedState(state, session), bytes);
  };
  const pendingDeadlineNativeInput = (): NativeInputDeadline => {
    const session = state.session();
    if (session === null)
      throw new Error("native input deadline requested before the native session started");
    const pendingDeadline = nativeSessionOptionalInputCapabilities(session).pendingInputDeadline;
    if (pendingDeadline === undefined) {
      throw new Error("native session does not expose input deadline ownership");
    }
    return pendingDeadline.call(session);
  };
  const advanceNativeInput = (
    generation: string,
  ): void | Promise<NodeTerminalNativeInputResult> => {
    const session = state.session();
    if (session === null)
      throw new Error("native input advance requested before the native session started");
    const advance = nativeSessionOptionalInputCapabilities(session).advanceInput;
    if (advance === undefined)
      throw new Error("native session does not expose input deadline advance");
    return admitNativeInput(nativeInputFeedState(state, session), () =>
      advance.call(session, generation),
    );
  };
  const eofNativeInput = (): void | Promise<NodeTerminalNativeInputResult> => {
    const session = state.session();
    if (session === null) throw new Error("native input arrived before the native session started");
    const eof = nativeSessionOptionalInputCapabilities(session).eof;
    if (eof === undefined) throw new Error("native session does not expose EOF input ownership");
    return admitNativeInput(nativeInputFeedState(state, session), () => eof.call(session));
  };
  const signalNativeInput = (
    signal: InputParserSignal,
  ): void | Promise<NodeTerminalNativeInputResult> => {
    const session = state.session();
    if (session === null) throw new Error("native input arrived before the native session started");
    const nativeSignal = nativeSessionOptionalInputCapabilities(session).signal;
    if (nativeSignal === undefined)
      throw new Error("native session does not expose signal input ownership");
    return admitNativeInput(nativeInputFeedState(state, session), () =>
      nativeSignal.call(session, signal),
    );
  };
  const compositionNativeInput = (
    phase: InputCompositionPhase,
    preedit: string,
    cursor = 0,
  ): void | Promise<NodeTerminalNativeInputResult> => {
    const session = state.session();
    if (session === null) throw new Error("native input arrived before the native session started");
    const composition = nativeSessionOptionalInputCapabilities(session).composition;
    if (composition === undefined)
      throw new Error("native session does not expose composition input ownership");
    return admitNativeInput(nativeInputFeedState(state, session), () =>
      composition.call(session, phase, preedit, cursor),
    );
  };
  return Object.freeze({
    setPointerRecordAdmission: (admit: ((offset: string | null | undefined) => boolean) | null) => {
      admitPointerRecord = admit;
    },
    routeNativeInput,
    routeNativeInputRecords,
    feedNativeInput,
    pendingDeadlineNativeInput,
    advanceNativeInput,
    eofNativeInput,
    signalNativeInput,
    compositionNativeInput,
    notifyNativeCommitPublished: (commit: NativeCommitEvidence | null) =>
      publicationGate.notifyPublished(commit),
    cancelDeferredRoutes: (error?: unknown) => publicationGate.cancel(error),
    cancelDeferredRoutesForRootEpoch: (rootEpoch: string, error?: unknown) =>
      publicationGate.cancelForRootEpoch(rootEpoch, error),
    cancelDeferredRoutesForFailure: (error?: unknown) => publicationGate.cancelForFailure(error),
    hasDeferredRoutes: () => publicationGate.hasPending(),
    whenRoutesIdle: () => publicationGate.whenIdle(),
  });
}

function nativeInputRouteState(
  state: NativeFacadeInputCallbackState,
  admitPointerRecord: ((offset: string | null | undefined) => boolean) | null,
  deferNativeInputRecords: NativeInputRouteState["deferNativeInputRecords"],
): NativeInputRouteState {
  return {
    admitPointerRecord,
    deferNativeInputRecords,
    routeBridge: state.routeBridge(),
    pending: state.pending(),
    inputAdmissions: state.inputAdmissions,
    consumeInterrupts: state.consumeInterrupts,
    suppressNativeResize: state.suppressNativeResize,
    setPending: state.setPending,
  };
}

function nativeInputPublicationWatermark(
  admissions: readonly NativeInputAdmission[],
): NativeInputPublicationWatermark | null {
  const first = admissions[0];
  if (first === undefined) return null;
  const transaction = parseNativeInputWatermarkValue(first.transaction);
  const sceneRevision = parseNativeInputWatermarkValue(first.sceneRevision);
  const rootEpoch = parseNativeInputWatermarkValue(first.rootEpoch);
  if (transaction === null || sceneRevision === null || rootEpoch === null) return null;
  for (const admission of admissions) {
    if (
      admission.transaction !== first.transaction ||
      admission.sceneRevision !== first.sceneRevision ||
      admission.rootEpoch !== first.rootEpoch
    ) {
      return null;
    }
  }
  return Object.freeze({ transaction, sceneRevision, rootEpoch: rootEpoch.toString(10) });
}

function parseNativeInputWatermarkValue(value: string | bigint): bigint | null {
  const raw = typeof value === "bigint" ? value.toString(10) : value;
  if (!/^(0|[1-9][0-9]*)$/u.test(raw)) return null;
  try {
    const parsed = BigInt(raw);
    return parsed <= MAX_NATIVE_INPUT_WATERMARK ? parsed : null;
  } catch {
    return null;
  }
}

function nativeInputPublicationIsPending(
  watermark: NativeInputPublicationWatermark,
  published: NativeCommitEvidence | null,
): boolean {
  if (watermark.transaction === 0n) return false;
  if (published === null) return true;
  const publishedTransaction = parseNativeInputWatermarkValue(published.transaction);
  return publishedTransaction !== null && watermark.transaction > publishedTransaction;
}

function nativeInputPublicationStatus(
  watermark: NativeInputPublicationWatermark,
  published: NativeCommitEvidence | null,
): "pending" | "matching" | "mismatched" | "superseded" {
  if (published === null) return "pending";
  const publishedTransaction = parseNativeInputWatermarkValue(published.transaction);
  if (publishedTransaction === null || publishedTransaction < watermark.transaction)
    return "pending";
  if (publishedTransaction > watermark.transaction) return "superseded";
  const publishedSceneRevision = parseNativeInputWatermarkValue(published.sceneRevision);
  const publishedRootEpoch = parseNativeInputWatermarkValue(published.rootEpoch);
  return publishedSceneRevision === watermark.sceneRevision &&
    publishedRootEpoch?.toString(10) === watermark.rootEpoch
    ? "matching"
    : "mismatched";
}

function sameDeferredRouteRoute(
  pending: DeferredNativeInputRoute,
  routeBridge: NativeInteractionRouteBridge | null,
): boolean {
  return (
    routeBridge === pending.routeBridge &&
    !routeBridge.closed &&
    routeBridge.routeGeneration === pending.routeGeneration
  );
}

function nativeInputFeedState(
  state: NativeFacadeInputCallbackState,
  session: NativeSessionHandle,
): NativeInputFeedState {
  return {
    session,
    routeBridge: state.routeBridge(),
    pending: state.pending(),
    lastNativeCommit: state.lastNativeCommit(),
    inputAdmissions: state.inputAdmissions,
    maxAdmissions: state.maxAdmissions,
    setPending: state.setPending,
    rejectPending: state.rejectPending,
  };
}
