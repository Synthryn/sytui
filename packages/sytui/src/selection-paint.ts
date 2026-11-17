import { observeRejection } from "./runtime/promise-observation.ts";
import { NativeInputIdleError } from "./host/native-input-publication-private.ts";
import { SelectionPaintCustody, type PaintOwner } from "./native-facade-capabilities.ts";
import { nativeOutputWatermark } from "./native-facade-output.ts";
import { assertNativeFacadeRuntimeHealthy } from "./native-facade-validation.ts";
import { isDeepStrictEqual } from "node:util";
import type { TextSelectionController } from "./controllers/index.ts";
import type {
  NativeOrchestrator,
  NativeSessionHandle,
  NativeAppliedCommit,
  NativeCommitContext,
  NativeCommitEvidence,
  NativeFrameSnapshot,
  NativeInteractionEvidence,
  NativeOutputWatermark,
  NodeHostWriteReceipt,
  InputKeyEvent,
  InputMouseEvent,
  InputInteractionPublicationLease,
} from "./host/index.ts";
import { retainedNativeFrame } from "./host/native-frame.ts";
import {
  assertTerminalPresentationLease,
  prepareNativePresentationBridge,
  requestTerminalPresentationRender,
  terminalPresentationWriter,
  recordTerminalSelectionInput,
  type NativePresentationReceipt,
  type RenderPublicationAttempt,
} from "./host/render-publication-private.ts";
import { sameSelectionPresentationFrame } from "./jsx/index.ts";
import type { NativeFacadeRuntime } from "./native-facade-construction.ts";
import type { RootPublicationContext } from "./native-facade-root-apply.ts";
import type {
  NativeFacadePendingCommit,
  handleNativeFacadeCommitAcknowledged,
} from "./native-facade-commit.ts";
import { nativeEvidence } from "./native-input-boundary.ts";

export interface SelectionInputDecision {
  readonly event: InputKeyEvent | InputMouseEvent;
  readonly handled: boolean;
  readonly changed: boolean;
}

type Selection = NativeCommitContext["selection"];
type Reservation = Awaited<ReturnType<ReturnType<typeof terminalPresentationWriter>["reserve"]>>;

function sameSelection(left: Selection, right: Selection): boolean {
  return isDeepStrictEqual(left, right);
}

function changedGeometry(
  left: NativeCommitEvidence["geometry"],
  right: NativeCommitEvidence["geometry"],
): boolean {
  return (
    left === undefined ||
    right === undefined ||
    !isDeepStrictEqual(left.placements, right.placements) ||
    !isDeepStrictEqual(left.hitRegions, right.hitRegions) ||
    !isDeepStrictEqual(left.activeConditions, right.activeConditions)
  );
}

const PAINT_EVIDENCE = new WeakMap<NativeCommitEvidence, NativeSelectionPaintTicket>();
export function withSelectionPaintEvidence(
  commit: NativeCommitEvidence,
  ticket: NativeSelectionPaintTicket,
  publish: () => void,
): void {
  if (PAINT_EVIDENCE.has(commit)) throw new Error("native paint evidence is already in delivery");
  PAINT_EVIDENCE.set(commit, ticket);
  try {
    publish();
  } finally {
    PAINT_EVIDENCE.delete(commit);
  }
}
export function takeSelectionPaintEvidence(
  commit: NativeCommitEvidence | null,
): NativeSelectionPaintTicket | undefined {
  if (commit === null) return undefined;
  const ticket = PAINT_EVIDENCE.get(commit);
  PAINT_EVIDENCE.delete(commit);
  return ticket;
}

export class NativeSelectionPaintTicket {
  readonly context: NativeCommitContext;
  readonly selection: Selection;
  readonly #assertOwner: () => void;
  readonly #expectedRoute: string;
  readonly #nativeSession: NativeSessionHandle;
  readonly #baseline: NativeCommitEvidence;
  readonly #host: NonNullable<NativeFacadeRuntime<unknown>["selectionPaintHost"]>;
  readonly #retireNative: (cause: unknown) => Promise<void>;
  readonly #job = createSelectionPaintJob();
  #attempt: RenderPublicationAttempt | null = null;
  #lease: InputInteractionPublicationLease | null = null;
  #reservation: Reservation | null = null;
  #transaction: string | null = null;
  #nativeAdmission: NativePresentationReceipt | null = null;
  #frame: NativeFrameSnapshot | null = null;
  #failed: unknown = null;
  #jobSettled = false;
  #retirement: Promise<void> | null = null;
  #outputWritten = false;
  #stop: (() => void) | null = null;

  constructor(
    context: NativeCommitContext,
    selection: Selection,
    baseline: NativeCommitEvidence,
    host: NonNullable<NativeFacadeRuntime<unknown>["selectionPaintHost"]>,
    assertOwner: () => void,
    expectedRoute: string,
    nativeSession: NativeSessionHandle,
    retireNative: (cause: unknown) => Promise<void>,
  ) {
    const next = { ...context };
    delete next.selection;
    delete next.fullFrame;
    this.context = Object.freeze({ ...next, ...(selection === undefined ? {} : { selection }) });
    this.selection = selection;
    this.#baseline = baseline;
    this.#host = host;
    this.#assertOwner = assertOwner;
    this.#expectedRoute = expectedRoute;
    this.#nativeSession = nativeSession;
    this.#retireNative = retireNative;
    observeRejection(this.#job.promise);
  }

  get completion(): Promise<void> {
    return this.#job.promise;
  }
  outputCompletion(): Promise<void> {
    if (this.#reservation === null)
      throw new Error("native selection paint output has no reservation");
    return this.#reservation.reservation.completion;
  }
  get attempt(): RenderPublicationAttempt | null {
    return this.#attempt;
  }
  get transaction(): string | null {
    return this.#transaction;
  }

  prepare(
    attempt: RenderPublicationAttempt,
    lease: InputInteractionPublicationLease,
    signal: AbortSignal,
  ): void {
    this.#assertOwner();
    if (this.#attempt !== null) throw new Error("native paint ticket is already prepared");
    this.#attempt = attempt;
    this.#lease = lease;
    const abort = (): void => {
      this.fail(new Error("native paint host closed"));
    };
    signal.addEventListener("abort", abort, { once: true });
    this.#stop = () => signal.removeEventListener("abort", abort);
    this.assertCurrent();
  }

  assertCurrent(): string {
    if (this.#failed !== null || this.#retirement !== null)
      throw new Error("native paint ticket retired", { cause: this.#failed });
    this.#assertOwner();
    if (this.#attempt === null || this.#lease === null)
      throw new Error("native paint lease is unavailable");
    assertTerminalPresentationLease(this.#attempt, this.#lease, this.#host.interaction);
    const applied = this.#nativeSession.lastAppliedCommit?.();
    const allowedTransaction = this.#transaction ?? this.#baseline.transaction;
    if (
      applied === null ||
      applied === undefined ||
      (applied.transaction !== allowedTransaction &&
        (this.#frame !== null || applied.transaction !== this.#baseline.transaction))
    )
      throw new Error("native selection paint lost its exact applied transaction");
    return this.#expectedRoute;
  }

  async deliver(
    transaction: Parameters<ReturnType<typeof terminalPresentationWriter>["reserve"]>[0],
    start: () => void,
  ): Promise<NodeHostWriteReceipt> {
    try {
      this.#reservation = await terminalPresentationWriter(this.#host.host).reserve(
        transaction,
        this.context.rootEpoch,
        () => this.assertCurrent(),
      );
      const barrier = this.#reservation.reservation;
      void barrier.completion.catch((cause: unknown) => {
        this.fail(cause);
      });
      // Reservation readiness has released writeTail before this producer can queue output.
      this.assertCurrent();
      start();
      const results = await Promise.allSettled([this.#job.promise, barrier.completion]);
      const failures = results.flatMap((result) =>
        result.status === "rejected" ? [result.reason as unknown] : [],
      );
      if (failures.length > 0) throw new AggregateError(failures, "native selection paint failed");
      this.assertCurrent();
      return this.#reservation.receipt;
    } catch (cause: unknown) {
      return await this.rejectAfterRetirement(cause);
    } finally {
      this.#stop?.();
      this.#stop = null;
    }
  }

  // Only host waiters join retirement: disposal itself joins the native ACK queue.
  async rejectAfterRetirement(cause: unknown): Promise<never> {
    this.fail(cause);
    const [, , retired] = await Promise.allSettled([
      this.#job.promise,
      this.#reservation?.reservation.completion,
      this.#retirement,
    ]);
    if (retired.status === "rejected" && retired.reason !== cause)
      throw new AggregateError(
        [cause, retired.reason as unknown],
        "native selection paint cleanup failed",
        { cause },
      );
    throw cause;
  }

  bind(transaction: string): void {
    if (
      this.#transaction !== null ||
      this.#attempt === null ||
      this.#lease === null ||
      this.#reservation === null ||
      this.context.frame === undefined ||
      this.context.frame.length === 0 ||
      this.#failed !== null ||
      this.#retirement !== null
    )
      throw new Error("native paint cannot bind another admitted transaction");
    if (paintTransaction(transaction) <= paintTransaction(this.#baseline.transaction))
      throw new Error("native paint requires a fresh admitted transaction");
    // The independent worker may have applied this exact ACK before its JS admission observer.
    this.#transaction = transaction;
    this.assertCurrent();
    this.#reservation.reservation.bind({
      transaction,
      frame: this.context.frame,
      rootEpoch: this.context.rootEpoch,
    });
  }

  write(bytes: Uint8Array, watermark: NativeOutputWatermark): Promise<NodeHostWriteReceipt> {
    if (this.#reservation === null) throw new Error("native paint output has no reservation");
    return terminalPresentationWriter(this.#host.host)
      .write(bytes, watermark, this.#reservation.reservation, () => this.assertOutputCurrent())
      .then((receipt) => {
        this.#outputWritten = true;
        return receipt;
      });
  }

  settle(watermark: NativeOutputWatermark): void {
    if (this.#outputWritten) return;
    if (this.#reservation === null) throw new Error("native paint completion has no reservation");
    void terminalPresentationWriter(this.#host.host)
      .settle(watermark, this.#reservation.reservation, () => this.assertOutputCurrent())
      .catch((cause: unknown) => {
        this.fail(cause);
      });
  }

  private assertOutputCurrent(): string {
    const route = this.assertCurrent();
    if (this.#nativeAdmission === null)
      throw new Error("native paint output preceded frame admission");
    this.#nativeAdmission.assertCurrent();
    return route;
  }

  preflight(
    pending: NativeFacadePendingCommit,
    applied: NativeAppliedCommit,
    bridge: object,
  ): NativeInteractionEvidence {
    this.assertCurrent();
    const context = this.context,
      frame = applied.nativeFrame,
      geometry = applied.geometry;
    if (
      applied.transaction !== this.#transaction ||
      applied.sessionGeneration !== context.sessionGeneration ||
      applied.sceneRevision !== context.sceneRevision ||
      applied.rootEpoch !== context.rootEpoch ||
      applied.columns !== context.columns ||
      applied.rows !== context.rows ||
      applied.frame !== context.frame ||
      geometry?.witness?.transaction !== applied.transaction ||
      frame === undefined ||
      pending.artifacts === undefined ||
      this.#baseline.nativeFrame === undefined ||
      !sameSelectionPresentationFrame(this.#baseline.nativeFrame, frame)
    )
      throw new Error("native selection paint changed its admitted frame owner or content");
    const commit: NativeCommitEvidence = Object.freeze({
      acknowledged: true,
      transaction: applied.transaction,
      sessionGeneration: applied.sessionGeneration,
      sceneRevision: applied.sceneRevision,
      rootEpoch: applied.rootEpoch,
      viewport: Object.freeze({ columns: applied.columns, rows: applied.rows }),
      geometry,
      nativeFrame: frame,
    });
    const evidence = nativeEvidence(commit, pending.artifacts, geometry, context.targetBindings);
    if (changedGeometry(this.#baseline.geometry, evidence.commit.geometry))
      throw new Error("native selection paint changed accepted geometry");
    const attempt = this.#attempt,
      lease = this.#lease;
    if (attempt === null || lease === null)
      throw new Error("native paint has no live host attempt");
    this.#nativeAdmission = prepareNativePresentationBridge(bridge, {
      attempt,
      lease,
      baselineTransaction: this.#baseline.transaction,
      transaction: applied.transaction,
      evidence,
      current: () => {
        this.assertCurrent();
      },
    });
    this.#frame = frame;
    return evidence;
  }

  acceptNativeAuthority(): void {
    if (this.#nativeAdmission === null) throw new Error("native paint has no preflight receipt");
    this.#nativeAdmission.commit();
  }

  admitFrame(frame: NativeFrameSnapshot | null, controller: TextSelectionController): void {
    this.assertCurrent();
    if (frame === null || frame !== this.#frame)
      throw new Error("native paint delivered a foreign selection frame");
    if (!controller.snapshot.dragging) controller.setFrame(frame);
  }

  finish(): void {
    if (this.#retirement !== null || this.#failed !== null || this.#jobSettled) return;
    this.#jobSettled = true;
    this.#job.resolve();
  }

  fail(cause: unknown): void {
    if (this.#retirement !== null || this.#failed !== null) return;
    this.#failed = cause;
    this.#reservation?.reservation.cancel(cause);
    if (this.context.frame !== undefined)
      terminalPresentationWriter(this.#host.host).cancelCorrelation(
        this.context.frame,
        this.context.rootEpoch,
      );
    this.#retirement = Promise.resolve().then(() => this.#retireNative(cause));
    void this.#retirement.then(
      () => {
        if (!this.#jobSettled) {
          this.#jobSettled = true;
          this.#job.reject(cause);
        }
        return undefined;
      },
      (cleanup: unknown) => {
        if (!this.#jobSettled) {
          this.#jobSettled = true;
          this.#job.reject(new AggregateError([cause, cleanup], "native paint retirement failed"));
        }
        return undefined;
      },
    );
  }
}

export class SelectionPaintCoordinator<State> {
  readonly #runtime: NativeFacadeRuntime<State>;
  readonly #custody: SelectionPaintCustody<State>;
  #dirty: Readonly<{ owner: PaintOwner<State>; selection: Selection }> | null = null;
  #running: Promise<void> | null = null;
  #ticket: NativeSelectionPaintTicket | null = null;
  #lastRequested: Selection;
  #closed = false;
  #lastPaintTransaction = 0n;

  constructor(
    runtime: NativeFacadeRuntime<State>,
    accepted: () => RootPublicationContext | null,
    leased: () => boolean,
  ) {
    this.#runtime = runtime;
    this.#custody = new SelectionPaintCustody(runtime, accepted, leased);
    void runtime.failureSignal.catch((cause: unknown) => {
      this.#ticket?.fail(cause);
    });
  }

  acceptedRoot(): void {
    if (!this.#custody.stage()) return;
    this.#dirty = null;
    this.#lastRequested = this.#runtime.selection?.();
  }

  private current(owner: PaintOwner<State>): boolean {
    return !this.#closed && this.#custody.current(owner);
  }

  request(decision: SelectionInputDecision): void {
    const runtime = this.#runtime,
      host = runtime.selectionPaintHost,
      owner = this.#custody.owner;
    const selection = runtime.selection?.();
    if (!decision.handled || this.#closed || runtime.failure !== null) return;
    if (owner !== null && host !== undefined)
      recordTerminalSelectionInput(host.app, decision.event, () => this.current(owner));
    if (sameSelection(selection, this.#lastRequested)) {
      if (
        runtime.selectionDragging?.() === false &&
        runtime.lastNativeCommit?.nativeFrame !== undefined
      )
        runtime.selectionFrame?.(runtime.lastNativeCommit.nativeFrame);
      return;
    }
    if (runtime.nativeOutputOwnership !== "host") {
      // Native-owned output paints the current selection in every commit, so
      // a selection change only needs the next frame.
      this.#lastRequested = selection;
      runtime.notifySourceCommit?.("selection-paint");
      return;
    }
    if (host === undefined || owner === null || !this.current(owner)) return;
    this.#lastRequested = selection;
    this.#dirty = { owner, selection };
    if (this.#running !== null) return;
    const operation = this.run();
    this.#running = operation;
    void operation.catch((cause: unknown) => {
      runtime.recordError(cause);
    });
    void operation.then(
      () => {
        if (this.#running === operation) this.#running = null;
        return undefined;
      },
      () => {
        if (this.#running === operation) this.#running = null;
        return undefined;
      },
    );
  }

  output(
    bytes: Uint8Array,
    watermark: NativeOutputWatermark | undefined,
  ): Promise<NodeHostWriteReceipt> | null {
    const ticket = this.#ticket;
    if (ticket === null || watermark?.transaction !== ticket.transaction) {
      if (watermark !== undefined && BigInt(watermark.transaction) <= this.#lastPaintTransaction)
        throw new Error("native output belongs to a retired presentation transaction");
      return null;
    }
    return ticket.write(bytes, watermark);
  }
  outputComplete(watermark: NativeOutputWatermark): boolean {
    const ticket = this.#ticket;
    if (ticket === null || ticket.transaction !== watermark.transaction) {
      if (BigInt(watermark.transaction) <= this.#lastPaintTransaction)
        throw new Error("native completion belongs to a retired presentation transaction");
      return false;
    }
    ticket.settle(watermark);
    return true;
  }
  accepts(attempt: RenderPublicationAttempt): boolean {
    return this.#ticket?.attempt === attempt;
  }
  async whenIdle(
    waitForRoutes: (orchestrator: NativeOrchestrator) => Promise<void>,
  ): Promise<void> {
    const runtime = this.#runtime;
    if (runtime.nativeInputCallbacks.isCurrentRoute()) throw new NativeInputIdleError();
    assertNativeFacadeRuntimeHealthy(runtime);
    while (this.#running !== null) await this.#running;
    await runtime.rootCommitTail;
    const orchestrator = runtime.orchestrator;
    if (orchestrator !== null) {
      await waitForRoutes(orchestrator);
      await runtime.rootCommitTail;
      await runtime.output.queueAndSettle();
    }
    assertNativeFacadeRuntimeHealthy(runtime);
  }
  retire(): void {
    this.#closed = true;
    this.#dirty = null;
    this.#custody.retire();
    this.#ticket?.fail(new Error("native selection paint owner retired"));
  }

  private async run(): Promise<void> {
    const runtime = this.#runtime,
      host = runtime.selectionPaintHost;
    if (host === undefined) throw new Error("native selection paint host is unavailable");
    while (this.#dirty !== null && !this.#closed) {
      const requested = this.#dirty;
      await runtime.source.whenIdle?.();
      await runtime.rootCommitTail;
      await runtime.nativeInputCallbacks.whenRoutesIdle();
      await runtime.orchestrator?.whenIdle();
      await runtime.output.tail;
      if (!this.current(requested.owner)) {
        if (this.#dirty === requested) this.#dirty = null;
        continue;
      }
      const latest = this.#dirty;
      if (latest === null || latest.owner !== requested.owner) continue;
      this.#dirty = null;
      const baseline = runtime.lastNativeCommit;
      if (baseline?.nativeFrame === undefined)
        throw new Error("native selection paint baseline is unavailable");
      // The paint is compared against the baseline tables. Read here they stay readable for
      // the comparison; already dropped, this paint has nothing to compare against.
      if (retainedNativeFrame(baseline.nativeFrame) === null) continue;
      const ticket = new NativeSelectionPaintTicket(
        requested.owner.accepted.fact.context,
        latest.selection,
        baseline,
        host,
        () => {
          if (
            !this.current(requested.owner) ||
            runtime.pendingNativeInput !== null ||
            runtime.nativeInputCallbacks.hasDeferredRoutes()
          )
            throw new Error("native selection paint authority or input custody changed");
        },
        requested.owner.routeGeneration,
        requested.owner.session,
        async (cause) => {
          runtime.recordError(cause);
          await runtime.disposeNow();
        },
      );
      this.#ticket = ticket;
      try {
        await requestTerminalPresentationRender(host.app, {
          output: {
            nativeOnly: true,
            nativeFrameId: requested.owner.accepted.attempt.targetFrameId,
            reuseArtifacts: true,
            onPrepare: () => {
              ticket.assertCurrent();
              host.host.stageNativeOutputCorrelation({
                frame: requested.owner.accepted.attempt.targetFrameId,
                rootEpoch: ticket.context.rootEpoch,
              });
            },
            onAbort: () => ticket.fail(new Error("native selection paint publication aborted")),
          },
          prepare: (attempt, lease, signal) => ticket.prepare(attempt, lease, signal),
          deliver: (transaction) =>
            ticket.deliver(transaction, () => {
              const reconciler = runtime.nativeReconciler;
              if (reconciler === null)
                throw new Error("native selection paint reconciler is unavailable");
              reconciler.requestSelectionPaint(ticket);
              runtime.notifySourceCommit?.("selection-paint");
            }),
        });
        const currentSelection = runtime.selection?.();
        if (this.current(requested.owner) && !sameSelection(currentSelection, ticket.selection)) {
          this.#lastRequested = currentSelection;
          this.#dirty = { owner: requested.owner, selection: currentSelection };
        }
      } catch (cause: unknown) {
        return await ticket.rejectAfterRetirement(cause);
      } finally {
        if (ticket.transaction !== null) this.#lastPaintTransaction = BigInt(ticket.transaction);
        this.#ticket = null;
      }
    }
  }
}

export async function processSelectionPaintAcknowledgement(
  options: Parameters<typeof handleNativeFacadeCommitAcknowledged>[0],
  pending: NativeFacadePendingCommit,
  ticket: NativeSelectionPaintTicket,
  publish: (
    ticket: NativeSelectionPaintTicket,
    commit: NativeCommitEvidence,
    published: (commit: NativeCommitEvidence) => void,
  ) => void,
): Promise<void> {
  const watermark = nativeOutputWatermark(options.applied);
  try {
    if (
      !options.acknowledgement.accepted ||
      options.kind === "motion" ||
      options.disposed() ||
      options.failure() !== null ||
      options.routeBridge === null
    )
      throw new Error("native selection paint acknowledgement was refused");
    const evidence = ticket.preflight(pending, options.applied, options.routeBridge);
    const drained = await options.output.queue(watermark);
    if (!drained.watermarkSettled)
      throw new Error("native selection paint output did not settle its exact watermark");
    options.output.settle(watermark);
    await ticket.outputCompletion();
    ticket.acceptNativeAuthority();
    options.onAcceptedAppliedCommit?.(
      Object.freeze({
        ...options.applied,
        ...(evidence.commit.geometry === undefined ? {} : { geometry: evidence.commit.geometry }),
      }),
    );
    publish(ticket, evidence.commit, options.onPublished);
    ticket.finish();
  } catch (cause: unknown) {
    ticket.fail(cause);
    throw cause;
  } finally {
    options.pendingCommits.delete(options.acknowledgement.transaction);
  }
}

export function createSelectionInputRelay(): Readonly<{
  readonly accept: (decision: SelectionInputDecision) => void;
  readonly bind: (request: (decision: SelectionInputDecision) => void) => void;
}> {
  let request: ((decision: SelectionInputDecision) => void) | null = null;
  return {
    accept: (decision) => request?.(decision),
    bind: (next) => {
      request = next;
    },
  };
}

function paintTransaction(value: string): bigint {
  if (
    value.length > 20 ||
    !/^[1-9][0-9]*$/u.test(value) ||
    BigInt(value) > 18_446_744_073_709_551_615n
  )
    throw new Error("native paint transaction must be a canonical positive uint64");
  return BigInt(value);
}

function createSelectionPaintJob(): Readonly<{
  readonly promise: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (cause: unknown) => void;
}> {
  let resolveJob: (() => void) | undefined;
  let rejectJob: ((cause: unknown) => void) | undefined;
  const promise = new Promise<void>((resolve, reject) => {
    resolveJob = resolve;
    rejectJob = reject;
  });
  if (resolveJob === undefined || rejectJob === undefined)
    throw new Error("native selection paint job callbacks are unavailable");
  return Object.freeze({ promise, resolve: resolveJob, reject: rejectJob });
}
