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
  type NativeIdentityIndex,
  type NativeInteractionEvidence,
} from "./native-interaction-evidence.ts";

export type {
  NativeInteractionEvidence,
  NativeInteractionFocusCandidate,
  NativeInteractionHitRegion,
  NativeInteractionTarget,
} from "./native-interaction-evidence.ts";

const MAX_NATIVE_EVENTS = 4_096;
const MAX_NATIVE_POINTER_ID = 0x7fffffff;
const MAX_UINT64 = (1n << 64n) - 1n;

export type NativeInteractionDispatchValue = InputInteractionReceipt | null;

export interface NativeInteractionRouteBridgeOptions {
  readonly interaction: InputInteractionHost;
  readonly sessionGeneration: bigint | string;
  readonly routeGeneration?: string;
  readonly maxEvents?: number;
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
  return Object.freeze({
    type: "key",
    key: event.key,
    modifiers: Object.freeze(
      event.modifiers.map((modifier) => (modifier === "control" ? "ctrl" : modifier)),
    ),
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
  #routeGeneration: string;
  #evidence: NativeIdentityIndex | null = null;
  #closed = false;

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

  setRouteGeneration(routeGeneration: string): void {
    if (typeof routeGeneration !== "string" || routeGeneration.length === 0)
      throw new TypeError("routeGeneration must not be empty");
    this.#routeGeneration = routeGeneration;
    this.#evidence = null;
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
    if (evidence.hitRegions === undefined && evidence.focusCandidates === undefined) {
      this.#evidence = checked.value;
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
    return success(true);
  }

  clear(): void {
    this.#evidence = null;
  }

  close(): void {
    this.#closed = true;
    this.#evidence = null;
  }

  dispatch(event: SemanticEvent): InteractionResult<NativeInteractionDispatchValue> {
    const route = this.prepareRoute(event);
    if (!route.ok) return route;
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
  ): Promise<readonly InteractionResult<NativeInteractionDispatchValue>[]> {
    if (batch.events.length > this.#maxEvents) return this.dispatchBatch(batch);
    const results: InteractionResult<NativeInteractionDispatchValue>[] = [];
    for (const event of batch.events) results.push(await this.#dispatchAsync(event));
    return Object.freeze(results);
  }

  readonly onInput = async (batch: SemanticEventBatch): Promise<void> => {
    const results = await this.dispatchBatchAsync(batch);
    const failureResult = results.find((result) => !result.ok);
    if (failureResult !== undefined && !failureResult.ok)
      throw new Error(failureResult.error.remedy);
  };

  private prepareRoute(event: SemanticEvent): InteractionResult<{
    readonly artifacts: NonNullable<InputInteractionHost["artifacts"]>;
    readonly evidence: NativeIdentityIndex;
    readonly target: SemanticEventTarget | null;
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
    const identity = validateEventIdentity(event, this.#sessionGeneration, artifacts, evidence);
    if (!identity.ok) return identity;
    return success({ artifacts, evidence, target: identity.value });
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
  ): Promise<InteractionResult<NativeInteractionDispatchValue>> {
    const route = this.prepareRoute(event);
    if (!route.ok) return route;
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
