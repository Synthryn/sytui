import type { InteractionError, InteractionResult } from "@sytui/core";
import type { InputInteractionHost, InputInteractionReceipt } from "./interaction-host.ts";
import type {
  InputKeyEvent,
  InputMouseEvent,
  InputParserEvent,
  InputResizeEvent,
} from "./input-parser-types.ts";
import type { SemanticEvent, SemanticEventBatch, SemanticEventTarget } from "./event-decoder.ts";
import {
  projectNativeEvidence,
  validateNativeEvidence,
  validateNativeTarget,
  type NativeInputAdmission,
  type NativeIdentityIndex,
  type NativeInteractionEvidence,
} from "./native-interaction-evidence.ts";

export type {
  NativeCommitEvidence,
  NativeInputAdmission,
  NativeInteractionEvidence,
  NativeInteractionFocusCandidate,
  NativeInteractionHitRegion,
  NativeInteractionTarget,
} from "./native-interaction-evidence.ts";

const MAX_NATIVE_EVENTS = 4_096;
const MAX_NATIVE_POINTER_ID = 0x7fffffff;
const MAX_UINT64 = (1n << 64n) - 1n;
const MAX_SUPPRESSED_RESIZE_SEQUENCES = 4_096;
const DEFAULT_NATIVE_ROUTE_JOIN_TIMEOUT_MS = 50;
const MAX_NATIVE_ROUTE_JOIN_TIMEOUT_MS = 60_000;

export type NativeInteractionDispatchValue = InputInteractionReceipt | null;

export interface NativeInteractionRouteBridgeOptions {
  readonly interaction: InputInteractionHost;
  readonly sessionGeneration: bigint | string;
  readonly routeGeneration?: string;
  readonly maxEvents?: number;
  /** Maximum time to wait for an uncancellable callback during teardown. */
  readonly teardownTimeoutMs?: number;
}

function routeError(
  code: InteractionError["code"],
  operation: string,
  expected: string,
  received: string,
  remedy: string,
): InteractionError {
  return Object.freeze({
    code,
    operation,
    expected: Object.freeze([expected]),
    received: Object.freeze([received]),
    remedy,
    severity: "error" as const,
    redacted: true as const,
  });
}

function failure<Value>(error: InteractionError): InteractionResult<Value> {
  return Object.freeze({ ok: false as const, error });
}

function success<Value>(value: Value): InteractionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function validateTeardownTimeout(value: number | undefined): number {
  const timeout = value ?? DEFAULT_NATIVE_ROUTE_JOIN_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > MAX_NATIVE_ROUTE_JOIN_TIMEOUT_MS) {
    throw new RangeError(
      `teardownTimeoutMs must be between 1 and ${MAX_NATIVE_ROUTE_JOIN_TIMEOUT_MS}`,
    );
  }
  return timeout;
}

function teardownTimeoutError(timeoutMs: number): Error {
  return new Error(
    `native interaction dispatch teardown exceeded ${timeoutMs}ms; callback completion is uncertain`,
  );
}

function joinOperations(operations: readonly Promise<unknown>[], message: string): Promise<void> {
  return Promise.allSettled(operations).then((settlements) => {
    const failures: unknown[] = [];
    for (const settlement of settlements) {
      if (settlement.status === "rejected") failures.push(settlement.reason);
    }
    if (failures.length === 0) return;
    if (failures.length === 1) throw failures[0];
    throw new AggregateError(failures, message);
  });
}

function targetError(
  operation: string,
  expected: string,
  received: string,
): InteractionResult<never> {
  return failure(
    routeError(
      "interaction-target-invalid",
      operation,
      expected,
      received,
      "publish current native target evidence before routing the event",
    ),
  );
}

function staleError(
  operation: string,
  expected: string,
  received: string,
): InteractionResult<never> {
  return failure(
    routeError(
      "interaction-target-invalid",
      operation,
      expected,
      received,
      "discard stale native evidence or input and wait for the next committed sequence",
    ),
  );
}

function parsePositiveUint64(value: string, label: string): bigint {
  if (!/^[1-9][0-9]*$/u.test(value)) throw new TypeError(`${label} must be positive decimal`);
  const parsed = BigInt(value);
  if (parsed > MAX_UINT64) throw new RangeError(`${label} exceeds the unsigned 64-bit bound`);
  return parsed;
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

function validateInputAdmission(
  admission: NativeInputAdmission,
  evidence: NativeIdentityIndex,
  event: SemanticEvent,
): InteractionResult<boolean> {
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
    if (
      transaction !== evidence.commit.transaction ||
      sceneRevision !== evidence.commit.sceneRevision ||
      rootEpoch !== evidence.commit.rootEpoch
    ) {
      return staleError(
        "interaction.native.route",
        `input admitted for native commit ${evidence.commit.transaction}/${evidence.commit.sceneRevision}/${evidence.commit.rootEpoch}`,
        `${transaction}/${sceneRevision}/${rootEpoch}`,
      );
    }
    return success(true);
  } catch (cause: unknown) {
    return staleError(
      "interaction.native.route",
      "a canonical native input admission watermark",
      cause instanceof Error ? cause.message : "malformed input admission watermark",
    );
  }
}

function canonicalDecimal(value: string, label: string): string {
  if (!/^(0|[1-9][0-9]*)$/u.test(value)) throw new TypeError(`${label} must be decimal`);
  const parsed = BigInt(value);
  if (parsed < 0n || parsed > MAX_UINT64)
    throw new RangeError(`${label} exceeds the unsigned 64-bit bound`);
  return parsed.toString(10);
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

function pointerId(value: bigint): number {
  if (value < 0n || value > BigInt(MAX_NATIVE_POINTER_ID))
    throw new RangeError("native pointer identifier exceeds the TypeScript route bound");
  return Number(value);
}

function signedDelta(value: number): -1 | 0 | 1 {
  return value < 0 ? -1 : value > 0 ? 1 : 0;
}

function nativeKeyEvent(
  event: Extract<SemanticEvent, { readonly kind: "key" }>,
  routeGeneration: string,
): InputKeyEvent {
  const controlPrefix = "Control-";
  const controlKey =
    event.key.startsWith(controlPrefix) && event.key.length > controlPrefix.length
      ? event.key.slice(controlPrefix.length)
      : null;
  return Object.freeze({
    type: "key",
    key: controlKey ?? event.key,
    modifiers: Object.freeze([
      ...(controlKey === null && !event.modifiers.includes("control") ? [] : ["ctrl" as const]),
      ...event.modifiers
        .filter((modifier) => modifier !== "control")
        .map((modifier) => (modifier === "shift" ? "shift" : modifier)),
    ]),
    eventType: event.phase,
    ...(event.text === null ? {} : { text: event.text }),
    routeGeneration,
  });
}

function nativeMouseEvent(
  event: Extract<SemanticEvent, { readonly kind: "pointer" }>,
  routeGeneration: string,
): InputMouseEvent {
  return Object.freeze({
    type: "mouse",
    action: event.phase,
    button: event.button,
    column: event.column,
    row: event.row,
    delta: signedDelta(event.deltaRow),
    deltaColumn: signedDelta(event.deltaColumn),
    modifiers: Object.freeze(
      event.modifiers.map((modifier) => (modifier === "control" ? "ctrl" : modifier)),
    ),
    pointerId: pointerId(event.pointer),
    device: "unknown",
    isPrimary: true,
    contactCount: 1,
    contactPolicy: "single-primary",
    routeGeneration,
  });
}

function nativeFocusEvent(
  event: Extract<SemanticEvent, { readonly kind: "focus" }>,
  routeGeneration: string,
): InputParserEvent {
  return Object.freeze({ type: "focus", focused: event.focused, routeGeneration });
}

function nativeResizeEvent(
  event: Extract<SemanticEvent, { readonly kind: "resize" }>,
  routeGeneration: string,
): InputResizeEvent {
  return Object.freeze({
    type: "resize",
    columns: event.columns,
    rows: event.rows,
    routeGeneration,
  });
}

function nativeInputEvent(event: SemanticEvent, routeGeneration: string): InputParserEvent | null {
  switch (event.kind) {
    case "key":
      return nativeKeyEvent(event, routeGeneration);
    case "pointer":
      return nativeMouseEvent(event, routeGeneration);
    case "focus":
      return nativeFocusEvent(event, routeGeneration);
    case "resize":
      return nativeResizeEvent(event, routeGeneration);
    case "command":
    case "diagnostic":
    case "lifecycle":
      return null;
  }
}

function compareReceiptTarget(
  receipt: InputInteractionReceipt,
  target: SemanticEventTarget | null,
): InteractionResult<InputInteractionReceipt> {
  // Once TypeScript owns a pointer capture, its router intentionally keeps
  // dispatching to the captured target even when native hit geometry reports
  // another current target under the pointer. Evidence freshness still
  // validates the native identity before this exception is considered.
  if (target === null || receipt.targetId === target.node || receipt.pointer?.captured === true)
    return success(receipt);
  return failure(
    routeError(
      "interaction-target-invalid",
      "interaction.native.route",
      `TypeScript route target ${target.node.toString(10)}`,
      receipt.targetId?.toString(10) ?? "none",
      "discard stale native target evidence and publish the current geometry",
    ),
  );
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
  readonly #inFlightDispatches = new Set<
    Promise<readonly InteractionResult<NativeInteractionDispatchValue>[]>
  >();
  readonly #inFlightDispatchOperations = new Set<
    Promise<readonly InteractionResult<NativeInteractionDispatchValue>[]>
  >();
  #closeOperation: Promise<void> | null = null;
  #settledOperation: Promise<void> | null = null;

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
    if (evidence.hitRegions === undefined && evidence.focusCandidates === undefined) {
      this.#evidence = checked.value;
      this.#lastCommitTransaction = transaction;
      this.#lastSceneRevision = sceneRevision;
      this.#lastRootEpoch = rootEpoch;
      return success(true);
    }
    let projected: NonNullable<InputInteractionHost["artifacts"]>;
    try {
      projected = projectNativeEvidence(
        artifacts,
        evidence,
        this.#sessionGeneration,
        checked.value,
      );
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
    const replaced = this.#interaction.replaceArtifacts(projected);
    if (!replaced.ok) return replaced;
    this.#evidence = checked.value;
    this.#lastCommitTransaction = transaction;
    this.#lastSceneRevision = sceneRevision;
    this.#lastRootEpoch = rootEpoch;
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
    const pendingDispatches = [...this.#inFlightDispatches];
    const pendingOperations = [...this.#inFlightDispatchOperations];
    const operation = joinOperations(
      [cancelOperation, ...pendingDispatches],
      "native interaction route teardown failed",
    );
    const settledOperation = joinOperations(
      [cancelOperation, ...pendingOperations],
      "native interaction route callback failed after teardown",
    );
    this.#closeOperation = operation;
    this.#settledOperation = settledOperation;
    // NativeFacadeBridge initiates route closure synchronously and awaits the
    // native scheduler separately. Keep rejections observed for both paths;
    // callers can use whenClosed for the bounded teardown report and
    // whenSettled to join callbacks before releasing interaction resources.
    void operation.catch(() => undefined);
    void settledOperation.catch(() => undefined);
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
      if (input === null) return success(null);
      const result = this.#interaction.dispatch(input);
      if (!result.ok) return result;
      return compareReceiptTarget(result.value, route.value.target);
    } catch (cause: unknown) {
      return this.routeFailure(cause);
    }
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

  dispatchBatch(
    batch: SemanticEventBatch,
  ): readonly InteractionResult<NativeInteractionDispatchValue>[] {
    if (batch.events.length > this.#maxEvents) {
      const rejected = failure<NativeInteractionDispatchValue>(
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
      const rejected = failure<NativeInteractionDispatchValue>(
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

  async #awaitTeardownPolicy(
    operation: Promise<readonly InteractionResult<NativeInteractionDispatchValue>[]>,
  ): Promise<readonly InteractionResult<NativeInteractionDispatchValue>[]> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = (): void => {
        this.#closeController.signal.removeEventListener("abort", onAbort);
        if (timer !== undefined) clearTimeout(timer);
      };
      const settle = (callback: () => void): void => {
        if (settled) return;
        settled = true;
        cleanup();
        callback();
      };
      const onAbort = (): void => {
        if (timer !== undefined) return;
        timer = setTimeout(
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
    for (const [index, event] of batch.events.entries())
      results.push(await this.#dispatchAsync(event, admissions[index]));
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
    this.#lastEventSequence = sequence.value;
    if (admission !== undefined) {
      const admitted = validateInputAdmission(admission, evidence, event);
      if (!admitted.ok) return admitted;
    }
    const identity = validateEventIdentity(event, this.#sessionGeneration, artifacts, evidence);
    if (!identity.ok) return identity;
    const suppressed =
      event.kind === "resize" &&
      this.#suppressedResizeSequences.delete(event.sequence.toString(10));
    return success({ artifacts, evidence, target: identity.value, suppressed });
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

  async #dispatchAsync(
    event: SemanticEvent,
    admission?: NativeInputAdmission,
  ): Promise<InteractionResult<NativeInteractionDispatchValue>> {
    const route = this.prepareRoute(event, admission);
    if (!route.ok) return route;
    if (route.value.suppressed) return success(null);
    try {
      if (event.kind === "focus" && event.focused && route.value.target !== null) {
        const focused = this.#interaction.focusNode(route.value.target.node);
        if (!focused.ok) return focused;
      }
      const input = nativeInputEvent(event, this.#routeGeneration);
      if (input === null) return success(null);
      const result = await this.#interaction.dispatchAsync(input);
      if (!result.ok) return result;
      return compareReceiptTarget(result.value, route.value.target);
    } catch (cause: unknown) {
      return this.routeFailure(cause);
    }
  }
}

function parseSession(value: string): bigint | null {
  if (!/^(0|[1-9][0-9]*)$/u.test(value)) return null;
  try {
    const parsed = BigInt(value);
    return parsed <= MAX_UINT64 ? parsed : null;
  } catch {
    return null;
  }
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
  }
}

export function createNativeInteractionRouteBridge(
  options: NativeInteractionRouteBridgeOptions,
): NativeInteractionRouteBridge {
  return new NativeInteractionRouteBridge(options);
}
