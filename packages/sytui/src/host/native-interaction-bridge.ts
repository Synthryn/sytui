import { unreachable } from "../runtime/unreachable.ts";
import { startTimer, type Timer } from "../runtime/timers.ts";
import { observeRejection } from "../runtime/promise-observation.ts";
import {
  registerNativeRootProjectionBridge,
  publishNativeRootProjection,
  registerNativePresentationBridge,
  createNativePresentationPreparer,
} from "./render-publication-private.ts";
import { attachNativeDispatchGuard } from "./interaction-native-dispatch.ts";
import { joinInteractionWork } from "./interaction-handlers.ts";
import type { InteractionResult } from "../core/interaction-shared.ts";
import { getRenderPublicationControl } from "./render-publication-control.ts";
import { type InputInteractionHost, type InputInteractionReceipt } from "./interaction-host.ts";
import type { NativeInputRecord } from "./native.ts";
import type { SemanticEvent, SemanticEventBatch, SemanticEventTarget } from "./event-decoder.ts";
import {
  type NativeInputRouteCancellation,
  nativeBatchRouteCancellation,
  nativeEventRouteCancellation,
  markNativeRecordSuperseded,
} from "./native-input-private.ts";
import { compareReceiptTarget, nativeInputEvent } from "./native-interaction-events.ts";
import { NativeRecentCommits } from "./native-recent-commits.ts";
import {
  joinOperations,
  teardownTimeoutError,
  validateTeardownTimeout,
} from "./native-route-teardown.ts";
import {
  dispatchNativeInputRecordConsumed,
  dispatchNativeInputRecordsBatchAsync,
  type NativeInputRecordRouteContext,
  parsePositiveUint64,
  canonicalDecimal,
  commitSupersededBy,
} from "./native-input-record-route.ts";
import { isRenderProjection, projectNativeEvidence } from "./native-interaction-projection.ts";
import {
  hasNativeModalGeometry,
  validateNativeEvidence,
  validateNativeTarget,
  type NativeInputAdmission,
  type NativeIdentityIndex,
  type NativeInteractionEvidence,
  routeError,
  staleError,
  targetError,
} from "./native-interaction-evidence.ts";
import { success, failure } from "../runtime/result.ts";

export type {
  NativeCommitEvidence,
  NativeInputAdmission,
  NativeInteractionEvidence,
  NativeInteractionFocusCandidate,
  NativeInteractionHitRegion,
  NativeInteractionTarget,
} from "./native-interaction-evidence.ts";

const MAX_NATIVE_EVENTS = 4_096;
const MAX_UINT64 = (1n << 64n) - 1n;
const MAX_SUPPRESSED_RESIZE_SEQUENCES = 4_096;

export type NativeInteractionDispatchValue = InputInteractionReceipt | null;

export interface NativeInteractionRouteBridgeOptions {
  readonly interaction: InputInteractionHost;
  readonly sessionGeneration: bigint | string;
  readonly routeGeneration?: string;
  readonly maxEvents?: number;
  /** Maximum time to wait for an uncancellable callback during teardown. */
  readonly teardownTimeoutMs?: number;
}

function validateEventSequence(event: SemanticEvent, previous: bigint): InteractionResult<bigint> {
  let sequence: bigint;
  try {
    sequence = event.sequence;
    if (typeof sequence !== "bigint" || sequence <= 0n || sequence > MAX_UINT64)
      throw new RangeError("event sequence is out of range");
  } catch (cause: unknown) {
    return staleError(
      "interaction.native.route",
      "a positive monotonic native event sequence",
      cause instanceof Error ? cause.message : "malformed event sequence",
    );
  }
  if (sequence <= previous)
    return staleError(
      "interaction.native.route",
      `an event sequence after ${previous.toString(10)}`,
      sequence.toString(10),
    );
  return success(sequence);
}

// Wheel runs keep the exact-commit rule; every other pointer event is hit-tested at dispatch.
function isPointerButton(event: SemanticEvent): boolean {
  return event.kind === "pointer" && event.phase !== "wheel";
}

function validateInputAdmission(
  admission: NativeInputAdmission,
  evidence: NativeIdentityIndex,
  event: SemanticEvent,
): InteractionResult</* admitted under an earlier commit than the evidence */ boolean> {
  try {
    if (admission.sequence === undefined) {
      return staleError(
        "interaction.native.route",
        `input admission sequence ${event.sequence.toString(10)}`,
        "missing",
      );
    }
    const sequence = canonicalDecimal(admission.sequence, "input admission sequence");
    if (sequence !== event.sequence.toString(10)) {
      return staleError(
        "interaction.native.route",
        `input admission sequence ${event.sequence.toString(10)}`,
        sequence,
      );
    }
    const transaction = canonicalDecimal(admission.transaction, "input admission transaction");
    const sceneRevision = canonicalDecimal(
      admission.sceneRevision,
      "input admission scene revision",
    );
    const rootEpoch = canonicalDecimal(admission.rootEpoch, "input admission root epoch");
    const earlier =
      transaction !== evidence.commit.transaction ||
      sceneRevision !== evidence.commit.sceneRevision ||
      rootEpoch !== evidence.commit.rootEpoch;
    // A pointer admitted under an older commit is hit-tested against the current one.
    if (
      earlier &&
      !(
        isPointerButton(event) &&
        commitSupersededBy({ transaction, sceneRevision, rootEpoch }, evidence)
      )
    ) {
      return staleError(
        "interaction.native.route",
        `input admitted for native commit ${evidence.commit.transaction}/${evidence.commit.sceneRevision}/${evidence.commit.rootEpoch}`,
        `${transaction}/${sceneRevision}/${rootEpoch}`,
      );
    }
    return success(earlier);
  } catch (cause: unknown) {
    return staleError(
      "interaction.native.route",
      "a canonical native input admission watermark",
      cause instanceof Error ? cause.message : "malformed input admission watermark",
    );
  }
}

function validateLifecycleSession(
  event: Extract<SemanticEvent, { readonly kind: "lifecycle" }>,
  expectedSession: string,
): InteractionResult<boolean> {
  if (typeof event.session !== "bigint" || event.session <= 0n)
    return targetError(
      "interaction.native.lifecycle",
      "a positive session generation",
      "malformed lifecycle session",
    );
  const session = event.session.toString(10);
  if (session === expectedSession) return success(true);
  return targetError(
    "interaction.native.lifecycle",
    `session generation ${expectedSession}`,
    session,
  );
}

function validateEventIdentity(
  event: SemanticEvent,
  expectedSession: string,
  artifacts: NonNullable<InputInteractionHost["artifacts"]>,
  evidence: NativeIdentityIndex,
): InteractionResult<SemanticEventTarget | null> {
  const checked = validateNativeTarget(
    nativeEventTarget(event),
    expectedSession,
    artifacts,
    evidence,
  );
  if (!checked.ok) return checked;
  if (event.kind === "lifecycle") {
    const session = validateLifecycleSession(event, expectedSession);
    if (!session.ok) return session;
  }
  return checked;
}

/**
 * Routes native input through the existing TypeScript interaction host. It
 * never dispatches native command outcomes: commands are resolved by the
 * TypeScript KeyboardRouter, PointerRouter, and controller/action bindings.
 */
export class NativeInteractionRouteBridge {
  readonly #interaction: InputInteractionHost;
  readonly #sessionGeneration: string;
  readonly #maxEvents: number;
  readonly #teardownTimeoutMs: number;
  #routeGeneration: string;
  #evidence: NativeIdentityIndex | null = null;
  #closed = false;
  #lastEventSequence = 0n;
  #lastSceneRevision = -1n;
  #lastRootEpoch = -1n;
  #lastCommitTransaction = 0n;
  readonly #closeController = new AbortController();
  readonly #suppressedResizeSequences = new Set<string>();
  readonly #inFlightDispatches = new Set<Promise<unknown>>();
  readonly #inFlightDispatchOperations = new Set<Promise<unknown>>();
  #closeOperation: Promise<void> | null = null;
  #settledOperation: Promise<void> | null = null;
  readonly #recentCommits = new NativeRecentCommits();

  constructor(options: NativeInteractionRouteBridgeOptions) {
    this.#interaction = options.interaction;
    const session =
      typeof options.sessionGeneration === "bigint"
        ? options.sessionGeneration
        : parseSession(options.sessionGeneration);
    if (session === null || session <= 0n || session > MAX_UINT64)
      throw new TypeError("sessionGeneration must be positive");
    this.#sessionGeneration = session.toString(10);
    this.#routeGeneration = options.routeGeneration ?? "0";
    if (typeof this.#routeGeneration !== "string" || this.#routeGeneration.length === 0)
      throw new TypeError("routeGeneration must not be empty");
    const maxEvents = options.maxEvents ?? MAX_NATIVE_EVENTS;
    if (!Number.isSafeInteger(maxEvents) || maxEvents < 1 || maxEvents > MAX_NATIVE_EVENTS)
      throw new RangeError(`maxEvents must be between 1 and ${MAX_NATIVE_EVENTS}`);
    this.#maxEvents = maxEvents;
    this.#teardownTimeoutMs = validateTeardownTimeout(options.teardownTimeoutMs);
    registerNativeRootProjectionBridge(this, this.#interaction);
    registerNativePresentationBridge(
      this,
      createNativePresentationPreparer(
        this.#interaction,
        this.#sessionGeneration,
        () => ({
          index: this.#evidence,
          transaction: this.#lastCommitTransaction,
          scene: this.#lastSceneRevision,
          root: this.#lastRootEpoch,
          route: this.#routeGeneration,
          sequence: this.#lastEventSequence,
          closed: this.#closed,
          inFlight: this.#inFlightDispatches.size + this.#inFlightDispatchOperations.size,
        }),
        (baseline, candidate, transaction) => {
          if (
            this.#closed ||
            this.#evidence !== baseline.index ||
            this.#lastCommitTransaction !== baseline.transaction ||
            this.#routeGeneration !== baseline.route ||
            this.#lastEventSequence !== baseline.sequence ||
            this.#lastSceneRevision !== baseline.scene ||
            this.#lastRootEpoch !== baseline.root ||
            this.#inFlightDispatches.size !== 0 ||
            this.#inFlightDispatchOperations.size !== 0
          )
            throw new Error("native presentation input custody changed before authority commit");
          this.#evidence = candidate;
          this.#lastCommitTransaction = transaction;
          this.#recentCommits.record(candidate, this.#interaction.artifacts);
        },
      ),
    );
  }

  get closed(): boolean {
    return this.#closed;
  }

  get routeGeneration(): string {
    return this.#routeGeneration;
  }

  get evidenceRevision(): string | null {
    return this.#evidence?.sceneRevision ?? null;
  }

  /** Suppress the semantic resize echo for a host-initiated control resize. */
  suppressResizeSequence(sequence: string): void {
    const parsed = parsePositiveUint64(sequence, "resize sequence");
    if (this.#suppressedResizeSequences.size >= MAX_SUPPRESSED_RESIZE_SEQUENCES) {
      throw new RangeError("native resize suppression queue is full");
    }
    this.#suppressedResizeSequences.add(parsed.toString(10));
  }

  setRouteGeneration(routeGeneration: string): void {
    if (typeof routeGeneration !== "string" || routeGeneration.length === 0)
      throw new TypeError("routeGeneration must not be empty");
    this.#routeGeneration = routeGeneration;
    this.#evidence = null;
    this.#recentCommits.resetRoutedInput();
    this.#suppressedResizeSequences.clear();
  }

  publish(evidence: NativeInteractionEvidence): InteractionResult<boolean> {
    if (this.#closed) {
      return failure(
        routeError(
          "interaction-event-failed",
          "interaction.native.publish",
          "an open native interaction bridge",
          "bridge is closed",
          "create a new bridge for a new terminal session",
        ),
      );
    }
    const artifacts = this.#interaction.artifacts;
    if (artifacts === null)
      return targetError(
        "interaction.native.publish",
        "a committed TypeScript artifact snapshot",
        "no committed artifacts",
      );
    let checked: InteractionResult<NativeIdentityIndex>;
    try {
      checked = validateNativeEvidence(artifacts, evidence, this.#sessionGeneration);
    } catch (cause: unknown) {
      return targetError(
        "interaction.native.publish",
        "well-formed native interaction evidence",
        cause instanceof Error ? cause.message : "malformed native evidence",
      );
    }
    if (!checked.ok) return checked;
    const commit = checked.value.commit;
    if (commit === undefined) {
      return targetError(
        "interaction.native.publish",
        "an acknowledged native commit",
        "missing native commit acknowledgement",
      );
    }
    const transaction = BigInt(commit.transaction);
    const sceneRevision = BigInt(commit.sceneRevision);
    const rootEpoch = BigInt(commit.rootEpoch);
    if (transaction <= this.#lastCommitTransaction)
      return staleError(
        "interaction.native.publish",
        `a commit transaction after ${this.#lastCommitTransaction.toString(10)}`,
        commit.transaction,
      );
    if (sceneRevision < this.#lastSceneRevision)
      return staleError(
        "interaction.native.publish",
        `a scene revision at least ${this.#lastSceneRevision.toString(10)}`,
        sceneRevision.toString(10),
      );
    if (rootEpoch < this.#lastRootEpoch)
      return staleError(
        "interaction.native.publish",
        `a root epoch at least ${this.#lastRootEpoch.toString(10)}`,
        rootEpoch.toString(10),
      );
    if (
      evidence.hitRegions !== undefined ||
      evidence.focusCandidates !== undefined ||
      hasNativeModalGeometry(evidence.commit.geometry)
    ) {
      let projected: NonNullable<InputInteractionHost["artifacts"]>;
      try {
        // The render that committed its own projection of this evidence left nothing to project.
        projected = isRenderProjection(this.#interaction, artifacts, evidence)
          ? artifacts
          : projectNativeEvidence(artifacts, evidence, this.#sessionGeneration, checked.value);
      } catch (cause: unknown) {
        return failure(
          routeError(
            "interaction-hit-test-invalid",
            "interaction.native.publish",
            "native geometry derived from the current TypeScript artifact",
            cause instanceof Error ? cause.message : "malformed native geometry",
            "rebuild native geometry from the current committed frame",
          ),
        );
      }
      const replaced = publishNativeRootProjection(
        this,
        this.#interaction,
        evidence,
        artifacts,
        projected,
      );
      if (!replaced.ok) return replaced;
    }
    this.#evidence = checked.value;
    this.#lastCommitTransaction = transaction;
    this.#lastSceneRevision = sceneRevision;
    this.#lastRootEpoch = rootEpoch;
    this.#recentCommits.record(checked.value, artifacts);
    return success(true);
  }

  clear(): void {
    this.#evidence = null;
  }

  close(): void {
    if (this.#closeOperation !== null) return;
    this.#closed = true;
    this.#closeController.abort();
    this.#evidence = null;
    this.#suppressedResizeSequences.clear();
    let cancelOperation: Promise<void>;
    try {
      // The host can cancel queued admissions even though an application
      // callback already running in the host may not be cancellable.
      cancelOperation = this.#interaction.cancelPendingDispatches();
    } catch (cause: unknown) {
      cancelOperation = Promise.reject(cause);
    }
    const settledOperation = joinOperations(
      [
        cancelOperation,
        ...this.#inFlightDispatchOperations,
        joinInteractionWork(getRenderPublicationControl(this.#interaction).callbackOwner),
      ],
      "native interaction route callback failed after teardown",
    );
    this.#closeOperation = this.#awaitTeardownPolicy(settledOperation);
    this.#settledOperation = settledOperation;
    // NativeFacadeBridge initiates route closure synchronously and awaits the
    // native scheduler separately. Keep rejections observed for both paths;
    // callers can use whenClosed for the bounded teardown report and
    // whenSettled to join callbacks before releasing interaction resources.
    observeRejection(this.#closeOperation);
    observeRejection(settledOperation);
  }

  /** Wait for the bounded teardown report, which may reject at its deadline. */
  whenClosed(): Promise<void> {
    return this.#closeOperation ?? Promise.resolve();
  }

  /** Wait for every callback admitted before close to actually settle. */
  whenSettled(): Promise<void> {
    return this.#settledOperation ?? Promise.resolve();
  }

  dispatch(event: SemanticEvent): InteractionResult<NativeInteractionDispatchValue> {
    const route = this.prepareRoute(event);
    if (!route.ok) return route;
    if (route.value.suppressed) return success(null);
    try {
      if (event.kind === "focus" && event.focused && route.value.target !== null) {
        const focused = this.#interaction.focusNode(route.value.target.node);
        if (!focused.ok) return focused;
      }
      const input = nativeInputEvent(event, this.#routeGeneration);
      const result = this.#interaction.dispatch(input);
      if (!result.ok) return result;
      return compareReceiptTarget(result.value, route.value.target);
    } catch (cause: unknown) {
      return this.routeFailure(cause);
    }
  }

  /** Dispatch lossless parser records without coercing terminal-only events. */
  dispatchInputRecordsBatchAsync(
    records: readonly NativeInputRecord[],
    admissions: readonly NativeInputAdmission[] = [],
  ): Promise<readonly InteractionResult<InputInteractionReceipt>[]> {
    const underlying = dispatchNativeInputRecordsBatchAsync(
      () => this.nativeInputRecordRouteContext(),
      records,
      admissions,
    );
    let trackedUnderlying: Promise<readonly InteractionResult<InputInteractionReceipt>[]>;
    trackedUnderlying = underlying.then(
      (result) => {
        this.#inFlightDispatchOperations.delete(trackedUnderlying);
        return result;
      },
      (cause: unknown) => {
        this.#inFlightDispatchOperations.delete(trackedUnderlying);
        throw cause;
      },
    );
    this.#inFlightDispatchOperations.add(trackedUnderlying);
    const operation = this.#awaitTeardownPolicy(trackedUnderlying);
    let tracked: Promise<readonly InteractionResult<InputInteractionReceipt>[]>;
    tracked = operation.then(
      (result) => {
        this.#inFlightDispatches.delete(tracked);
        return result;
      },
      (cause: unknown) => {
        this.#inFlightDispatches.delete(tracked);
        throw cause;
      },
    );
    this.#inFlightDispatches.add(tracked);
    return tracked;
  }

  /** Validate and consume a parser record without invoking a host callback. */
  dispatchInputRecordConsumed(
    record: NativeInputRecord,
    admission?: NativeInputAdmission,
  ): InteractionResult<null> {
    return dispatchNativeInputRecordConsumed(
      this.nativeInputRecordRouteContext(),
      record,
      admission,
    );
  }

  /** Validate and advance native routing without invoking a TypeScript handler. */
  dispatchConsumed(
    event: SemanticEvent,
    admission?: NativeInputAdmission,
  ): InteractionResult<null> {
    const route = this.prepareRoute(event, admission);
    if (!route.ok) return route;
    return success(null);
  }

  private nativeInputRecordRouteContext(): NativeInputRecordRouteContext {
    return {
      interaction: this.#interaction,
      artifacts: this.#interaction.artifacts,
      evidence: this.#evidence,
      closed: this.#closed,
      sessionGeneration: this.#sessionGeneration,
      routeGeneration: this.#routeGeneration,
      previousSequence: () => this.#lastEventSequence,
      maxEvents: this.#maxEvents,
      setLastEventSequence: (sequence) => {
        this.#lastEventSequence = sequence;
      },
      targetsUnchangedSince: (commit, nodes) =>
        this.#recentCommits.targetsUnchangedSince(
          commit,
          nodes,
          this.#interaction.artifacts,
          this.#evidence,
        ),
      followsRoutedInput: (commit) =>
        this.#recentCommits.followsRoutedInput(commit, this.#interaction, this.#evidence),
      noteInputRouted: (transaction) => this.#recentCommits.noteInputRouted(transaction),
      focusUnchangedSince: (commit, insertion) =>
        this.#recentCommits.focusUnchangedSince(
          commit,
          insertion,
          this.#interaction.snapshot.focusedNodeId,
          this.#interaction.artifacts,
          this.#evidence,
        ),
    };
  }

  dispatchBatch(
    batch: SemanticEventBatch,
  ): readonly InteractionResult<NativeInteractionDispatchValue>[] {
    if (batch.events.length > this.#maxEvents) {
      const rejected = failure(
        routeError(
          "interaction-limit-exceeded",
          "interaction.native.route.batch",
          `at most ${this.#maxEvents} native events`,
          String(batch.events.length),
          "drain the native input queue in bounded batches",
        ),
      );
      return Object.freeze(batch.events.map(() => rejected));
    }
    return Object.freeze(batch.events.map((event) => this.dispatch(event)));
  }

  async dispatchBatchAsync(
    batch: SemanticEventBatch,
    admissions: readonly NativeInputAdmission[] = [],
  ): Promise<readonly InteractionResult<NativeInteractionDispatchValue>[]> {
    if (this.#closed || this.#closeController.signal.aborted)
      return Promise.resolve(this.dispatchBatch(batch));
    if (batch.events.length > this.#maxEvents) return Promise.resolve(this.dispatchBatch(batch));
    if (admissions.length !== 0 && admissions.length !== batch.events.length) {
      const rejected = failure(
        routeError(
          "interaction-target-invalid",
          "interaction.native.route.batch",
          "one input admission watermark per native event",
          `${admissions.length} for ${batch.events.length}`,
          "discard the incomplete native input batch and wait for a fresh admission",
        ),
      );
      return Promise.resolve(Object.freeze(batch.events.map(() => rejected)));
    }
    const underlying = this.#dispatchBatchAsync(batch, admissions);
    let trackedUnderlying: Promise<readonly InteractionResult<NativeInteractionDispatchValue>[]>;
    trackedUnderlying = underlying.then(
      (result) => {
        this.#inFlightDispatchOperations.delete(trackedUnderlying);
        return result;
      },
      (cause: unknown) => {
        this.#inFlightDispatchOperations.delete(trackedUnderlying);
        throw cause;
      },
    );
    this.#inFlightDispatchOperations.add(trackedUnderlying);
    const operation = this.#awaitTeardownPolicy(trackedUnderlying);
    let tracked: Promise<readonly InteractionResult<NativeInteractionDispatchValue>[]>;
    tracked = operation.then(
      (result) => {
        this.#inFlightDispatches.delete(tracked);
        return result;
      },
      (cause: unknown) => {
        this.#inFlightDispatches.delete(tracked);
        throw cause;
      },
    );
    this.#inFlightDispatches.add(tracked);
    return tracked;
  }

  async #awaitTeardownPolicy<Value>(operation: Promise<Value>): Promise<Value> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let timer: Timer | undefined;
      const cleanup = (): void => {
        this.#closeController.signal.removeEventListener("abort", onAbort);
        timer?.cancel();
      };
      const settle = (callback: () => void): void => {
        if (settled) return;
        settled = true;
        cleanup();
        callback();
      };
      const onAbort = (): void => {
        if (timer !== undefined) return;
        timer = startTimer(
          () => settle(() => reject(teardownTimeoutError(this.#teardownTimeoutMs))),
          this.#teardownTimeoutMs,
        );
      };
      void operation.then(
        (result) => settle(() => resolve(result)),
        (cause: unknown) => settle(() => reject(cause)),
      );
      if (this.#closeController.signal.aborted) onAbort();
      else this.#closeController.signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  async #dispatchBatchAsync(
    batch: SemanticEventBatch,
    admissions: readonly NativeInputAdmission[],
  ): Promise<readonly InteractionResult<NativeInteractionDispatchValue>[]> {
    const results: InteractionResult<NativeInteractionDispatchValue>[] = [];
    const cancellation = nativeBatchRouteCancellation(batch);
    for (const [index, event] of batch.events.entries()) {
      if (
        cancellation?.cancelled === true ||
        nativeEventRouteCancellation(event)?.cancelled === true
      ) {
        results.push(
          failure(
            routeError(
              "interaction-target-invalid",
              "interaction.native.route",
              "an uncancelled input route",
              "route cancelled",
              "discard cancelled native input and wait for a fresh admission",
            ),
          ),
        );
        continue;
      }
      results.push(await this.#dispatchAsync(event, admissions[index], cancellation));
    }
    return Object.freeze(results);
  }

  readonly onInput = async (
    batch: SemanticEventBatch,
    admissions?: readonly NativeInputAdmission[],
  ): Promise<void> => {
    const results = await this.dispatchBatchAsync(batch, admissions);
    const failureResult = results.find((result) => !result.ok);
    if (
      failureResult !== undefined &&
      !failureResult.ok &&
      failureResult.error.code !== "interaction-target-invalid"
    )
      throw new Error(failureResult.error.remedy);
  };

  private prepareRoute(
    event: SemanticEvent,
    admission?: NativeInputAdmission,
  ): InteractionResult<{
    readonly artifacts: NonNullable<InputInteractionHost["artifacts"]>;
    readonly evidence: NativeIdentityIndex;
    readonly target: SemanticEventTarget | null;
    readonly suppressed: boolean;
    /** A pointer admitted under an older commit, routed by the current layout instead. */
    readonly superseded: boolean;
  }> {
    if (this.#closed)
      return targetError("interaction.native.route", "an open bridge", "bridge is closed");
    const artifacts = this.#interaction.artifacts;
    const evidence = this.#evidence;
    if (artifacts === null || evidence === null)
      return targetError(
        "interaction.native.route",
        "current native evidence",
        "no current evidence",
      );
    if (artifacts.sceneRevision !== evidence.sceneRevision)
      return targetError(
        "interaction.native.route",
        `scene revision ${evidence.sceneRevision}`,
        artifacts.sceneRevision,
      );
    const sequence = validateEventSequence(event, this.#lastEventSequence);
    if (!sequence.ok) return sequence;
    let superseded = false;
    if (admission !== undefined) {
      const admitted = validateInputAdmission(admission, evidence, event);
      if (!admitted.ok) return admitted;
      superseded = isPointerButton(event) && admitted.value;
    }
    // The target witness of a superseded pointer names the older frame; the host re-hit-tests.
    const identity = superseded
      ? success(null)
      : validateEventIdentity(event, this.#sessionGeneration, artifacts, evidence);
    if (!identity.ok) return identity;
    const suppressed =
      event.kind === "resize" &&
      this.#suppressedResizeSequences.delete(event.sequence.toString(10));
    this.#lastEventSequence = sequence.value;
    return success({ artifacts, evidence, target: identity.value, suppressed, superseded });
  }

  private routeFailure(cause: unknown): InteractionResult<NativeInteractionDispatchValue> {
    return failure(
      routeError(
        "interaction-event-failed",
        "interaction.native.route",
        "a native event accepted by the TypeScript interaction host",
        cause instanceof Error ? cause.message : "native route failure",
        "discard the native event and retry after publishing current evidence",
      ),
    );
  }

  // A pointer is hit-tested when it dispatches: a commit published while it queued still
  // admits it, but once the host has started it the evidence it started under is fenced.
  #revalidatePointer(
    event: SemanticEvent,
    admission: NativeInputAdmission,
    started: NativeIdentityIndex | undefined,
  ): InteractionResult<boolean> {
    const artifacts = this.#interaction.artifacts;
    const evidence = this.#evidence;
    if (
      this.#closed ||
      (started !== undefined && evidence !== started) ||
      artifacts === null ||
      evidence === null ||
      artifacts.sceneRevision !== evidence.sceneRevision
    )
      return targetError(
        "interaction.native.route",
        "the admitted native authority",
        "authority changed before dispatch",
      );
    const admitted = validateInputAdmission(admission, evidence, event);
    return admitted.ok ? success(true) : admitted;
  }

  async #dispatchAsync(
    event: SemanticEvent,
    admission?: NativeInputAdmission,
    cancellation?: NativeInputRouteCancellation,
  ): Promise<InteractionResult<NativeInteractionDispatchValue>> {
    const route = this.prepareRoute(event, admission);
    if (!route.ok) return route;
    if (route.value.suppressed) return success(null);
    if (route.value.superseded) markNativeRecordSuperseded(event);
    try {
      const input = nativeInputEvent(event, this.#routeGeneration);
      const target = route.value.target;
      const prepare =
        event.kind === "focus" && event.focused && target !== null
          ? (context: Pick<InputInteractionHost, "focusNode">) => context.focusNode(target.node)
          : undefined;
      let started: NativeIdentityIndex | undefined;
      const validate = (): InteractionResult<boolean> => {
        if (
          cancellation?.cancelled === true ||
          nativeEventRouteCancellation(event)?.cancelled === true
        )
          return targetError(
            "interaction.native.route",
            "an uncancelled input route",
            "route cancelled",
          );
        const artifacts = this.#interaction.artifacts;
        if (isPointerButton(event) && admission !== undefined) {
          const checked = this.#revalidatePointer(event, admission, started);
          if (checked.ok) started ??= this.#evidence ?? undefined;
          return checked;
        }
        if (
          this.#closed ||
          this.#evidence !== route.value.evidence ||
          artifacts === null ||
          artifacts.sceneRevision !== route.value.artifacts.sceneRevision
        )
          return targetError(
            "interaction.native.route",
            "the admitted native authority",
            "authority changed before dispatch",
          );
        const identity = validateEventIdentity(
          event,
          this.#sessionGeneration,
          artifacts,
          route.value.evidence,
        );
        return identity.ok ? success(true) : identity;
      };
      attachNativeDispatchGuard(input, validate, prepare);
      const result = await this.#interaction.dispatchAsync(input);
      if (!result.ok) return result;
      // The target witness names the frame the pointer was admitted under, not necessarily the
      // one it was hit-tested against.
      const witnessCurrent =
        event.kind !== "pointer" ||
        admission === undefined ||
        (!route.value.superseded && this.#evidence === route.value.evidence);
      if (!witnessCurrent) markNativeRecordSuperseded(event);
      return compareReceiptTarget(result.value, witnessCurrent ? route.value.target : null);
    } catch (cause: unknown) {
      return this.routeFailure(cause);
    }
  }
}

function parseSession(value: string): bigint | null {
  if (!/^(0|[1-9][0-9]*)$/u.test(value)) return null;
  const parsed = BigInt(value);
  return parsed <= MAX_UINT64 ? parsed : null;
}

function nativeEventTarget(event: SemanticEvent): SemanticEventTarget | null {
  switch (event.kind) {
    case "key":
    case "pointer":
    case "focus":
    case "command":
    case "diagnostic":
      return event.target;
    case "resize":
    case "lifecycle":
      return null;
    default:
      return unreachable(event);
  }
}

export function createNativeInteractionRouteBridge(
  options: NativeInteractionRouteBridgeOptions,
): NativeInteractionRouteBridge {
  return new NativeInteractionRouteBridge(options);
}
