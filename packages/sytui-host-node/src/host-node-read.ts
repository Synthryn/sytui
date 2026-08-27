import {
  NodeTerminalHostError,
  type NodeHostReadReceipt,
  type NodeHostTeardownIssue,
  type NodeHostTeardownScheduler,
  type NodeHostTeardownTimer,
  type NodeTerminalHandle,
  type NodeTerminalHandleReadResult,
  type NodeTerminalNativeInputIngress,
  type NodeTerminalNativeInputResult,
  type NodeTerminalHostState,
} from "./host-node-contracts.ts";
import type {
  InputParserEvent,
  InputParserFeedResult,
  InputParserRemainderContinuation,
} from "./input-parser-types.ts";
import {
  requireHandleReadResult,
  requireTeardownTimer,
  toHostError,
  unavailableReceipt,
} from "./host-node-validation.ts";
import {
  isInputRemainderEmpty,
  takeInputBytes,
  toInputRemainder,
  type InputRemainder,
} from "./input-parser-utils.ts";
import type { TerminalSession } from "./session.ts";
import { observeOperation, teardownIssue, type ObservedOperation } from "./host-node-teardown.ts";

interface InputDeadline {
  readonly expired: Promise<void>;
  readonly cancel: () => void;
}

type ReadRace =
  | Readonly<{ readonly kind: "closed" }>
  | Readonly<{ readonly kind: "deadline" }>
  | Readonly<{
      readonly kind: "read";
      readonly result: ObservedOperation<NodeTerminalHandleReadResult>;
    }>;

type PendingInput = InputRemainder | InputParserRemainderContinuation;

interface PendingHandleRead {
  readonly operation: Promise<ObservedOperation<NodeTerminalHandleReadResult>>;
  readonly nativeInputIngress: NodeTerminalNativeInputIngress | null;
  readonly nativeInputIngressEpoch: number;
}

interface HandleReadContext {
  readonly operation: Promise<ObservedOperation<NodeTerminalHandleReadResult>>;
  readonly nativeInputIngress: NodeTerminalNativeInputIngress | null;
  readonly nativeInputIngressEpoch: number;
}

type NativeInputPreparation =
  | Readonly<{ readonly kind: "deferred" }>
  | Readonly<{ readonly kind: "native"; readonly input: Uint8Array }>
  | Readonly<{ readonly kind: "typescript"; readonly input: Uint8Array }>;

const MAX_NATIVE_STRING_CANDIDATE_BYTES = 4_096;

export interface NodeHostReaderOptions {
  readonly handle: NodeTerminalHandle;
  readonly session: TerminalSession;
  readonly scheduler: NodeHostTeardownScheduler;
  readonly teardownTimeoutMs: number;
  readonly readCancellation: Promise<void>;
  readonly readClock: () => number;
  readonly state: () => NodeTerminalHostState;
  readonly onLateIssue: (issue: NodeHostTeardownIssue) => void;
}

export class NodeHostReader {
  readonly #handle: NodeTerminalHandle;
  readonly #session: TerminalSession;
  readonly #scheduler: NodeHostTeardownScheduler;
  readonly #teardownTimeoutMs: number;
  readonly #readCancellation: Promise<void>;
  readonly #readClock: () => number;
  readonly #state: () => NodeTerminalHostState;
  readonly #onLateIssue: (issue: NodeHostTeardownIssue) => void;
  #activeHandleRead: Promise<ObservedOperation<NodeTerminalHandleReadResult>> | null = null;
  #eofReceipt: NodeHostReadReceipt | null = null;
  #pendingHandleRead: PendingHandleRead | null = null;
  #pendingInput: PendingInput[] = [];
  #parserDrainPending = false;
  #nativeInputIngress: NodeTerminalNativeInputIngress | null = null;
  #nativeInputIngressEpoch = 0;
  #nativeInputIngressStopping = false;
  #nativeStringCandidate: Uint8Array | null = null;
  readonly #nativeInputAdmissions = new Set<Promise<void>>();
  readonly #trackedLateReads = new Set<Promise<ObservedOperation<NodeTerminalHandleReadResult>>>();
  #closing = false;

  constructor(options: NodeHostReaderOptions) {
    this.#handle = options.handle;
    this.#session = options.session;
    this.#scheduler = options.scheduler;
    this.#teardownTimeoutMs = options.teardownTimeoutMs;
    this.#readCancellation = options.readCancellation;
    this.#readClock = options.readClock;
    this.#state = options.state;
    this.#onLateIssue = options.onLateIssue;
  }

  get activeHandleRead(): Promise<ObservedOperation<NodeTerminalHandleReadResult>> | null {
    return this.#activeHandleRead;
  }

  get nativeInputIngress(): NodeTerminalNativeInputIngress | null {
    return this.#nativeInputIngress;
  }

  attachNativeInputIngress(ingress: NodeTerminalNativeInputIngress | null): void {
    if (ingress === null) {
      this.stopNativeInputIngress();
      return;
    }
    if (this.#closing) return;
    this.#nativeInputIngress = ingress;
    this.#nativeInputIngressEpoch += 1;
    this.#nativeInputIngressStopping = false;
    this.clearPendingInput();
  }

  beginClose(): void {
    this.#closing = true;
    this.#pendingHandleRead = null;
    this.stopNativeInputIngress();
  }

  stopNativeInputAdmissions(): Promise<void> {
    this.stopNativeInputIngress();
    return this.stopNativeInputAdmissionsBounded();
  }

  async whenNativeInputSettled(): Promise<void> {
    while (this.#nativeInputAdmissions.size > 0) {
      await Promise.all(this.#nativeInputAdmissions);
    }
  }

  resizeNativeInput(
    columns: number,
    rows: number,
  ): void | Promise<NodeTerminalNativeInputResult | void> {
    const ingress = this.#nativeInputIngress;
    if (ingress === null) return;
    if (this.#closing || this.#nativeInputIngressStopping) {
      return Promise.reject(this.inactiveInputError());
    }
    const epoch = this.#nativeInputIngressEpoch;
    return this.trackNativeInputAdmission(() => ingress.resize(columns, rows)).then((result) => {
      if (!this.canContinueNativeInput(ingress, epoch)) return undefined;
      return result;
    });
  }

  clearPendingInput(): void {
    this.#pendingInput = [];
    this.#parserDrainPending = false;
    this.#nativeStringCandidate = null;
  }

  async read(): Promise<NodeHostReadReceipt> {
    if (this.#eofReceipt !== null) return this.#eofReceipt;
    if (this.#state() !== "active") {
      return this.inactiveInputReceipt();
    }
    if (this.#closing || this.#nativeInputIngressStopping) {
      return this.inactiveInputReceipt();
    }
    if (this.#pendingInput.length > 0 || this.#parserDrainPending) {
      try {
        const queued = this.drainPendingInput(this.#readClock());
        if (queued !== null) return queued;
      } catch (cause: unknown) {
        return unavailableReceipt(toHostError("read terminal input", cause));
      }
    }
    return this.readFromHandle();
  }

  private async readFromHandle(): Promise<NodeHostReadReceipt> {
    const context = this.beginHandleRead();
    if (context === null) return this.inactiveInputReceipt();
    const deadlineAtMs =
      this.#nativeInputIngress === null ? this.#session.pendingInputDeadlineAtMs : null;
    let deadline: InputDeadline | null = null;
    if (deadlineAtMs !== null) {
      try {
        deadline = this.createInputDeadline(deadlineAtMs, this.#readClock());
      } catch (cause: unknown) {
        this.rememberHandleRead(
          context.operation,
          context.nativeInputIngress,
          context.nativeInputIngressEpoch,
        );
        return unavailableReceipt(toHostError("schedule parser deadline", cause));
      }
    }
    const observed = await this.awaitHandleRead(context.operation, deadline);
    deadline?.cancel();
    return this.consumeHandleRead(context, observed, deadlineAtMs);
  }

  private beginHandleRead(): HandleReadContext | null {
    if (this.nativeInputFenceChanged(this.#nativeInputIngress, this.#nativeInputIngressEpoch)) {
      return null;
    }
    const pending = this.#pendingHandleRead;
    this.#pendingHandleRead = null;
    const nativeInputIngress =
      pending === null ? this.#nativeInputIngress : pending.nativeInputIngress;
    const nativeInputIngressEpoch =
      pending === null ? this.#nativeInputIngressEpoch : pending.nativeInputIngressEpoch;
    if (
      pending !== null &&
      this.nativeInputFenceChanged(nativeInputIngress, nativeInputIngressEpoch)
    ) {
      return null;
    }
    const operation = pending?.operation ?? observeOperation(() => this.#handle.read());
    if (pending === null) {
      this.#activeHandleRead = operation;
      void operation.then(() => {
        if (this.#activeHandleRead === operation) this.#activeHandleRead = null;
        return undefined;
      });
    }
    if (this.nativeInputFenceChanged(nativeInputIngress, nativeInputIngressEpoch)) {
      if (this.#closing) this.trackLateRead(operation);
      return null;
    }
    return { operation, nativeInputIngress, nativeInputIngressEpoch };
  }

  private async awaitHandleRead(
    operation: Promise<ObservedOperation<NodeTerminalHandleReadResult>>,
    deadline: InputDeadline | null,
  ): Promise<ReadRace> {
    const races: Promise<ReadRace>[] = [
      operation.then((result) => Object.freeze({ kind: "read" as const, result })),
      this.#readCancellation.then(() => Object.freeze({ kind: "closed" as const })),
    ];
    if (deadline !== null) {
      races.push(deadline.expired.then(() => Object.freeze({ kind: "deadline" as const })));
    }
    return Promise.race(races);
  }

  private async consumeHandleRead(
    context: HandleReadContext,
    observed: ReadRace,
    deadlineAtMs: number | null,
  ): Promise<NodeHostReadReceipt> {
    if (observed.kind === "deadline") {
      if (
        this.nativeInputFenceChanged(context.nativeInputIngress, context.nativeInputIngressEpoch)
      ) {
        if (this.#closing) this.trackLateRead(context.operation);
        return this.inactiveInputReceipt();
      }
      this.rememberHandleRead(
        context.operation,
        context.nativeInputIngress,
        context.nativeInputIngressEpoch,
      );
      try {
        return eventsReceipt(this.#session.advanceInput(deadlineAtMs ?? this.#readClock()));
      } catch (cause: unknown) {
        return unavailableReceipt(toHostError("advance terminal input parser", cause));
      }
    }
    if (observed.kind === "closed") {
      this.trackLateRead(context.operation);
      return unavailableReceipt(
        new NodeTerminalHostError(
          "SYTUI_HOST_INVALID_STATE",
          "an active terminal host",
          this.#state(),
          "discard the late read result and create a fresh route after close",
        ),
      );
    }
    if (observed.result.kind === "rejected") {
      if (this.#closing) this.trackLateRead(context.operation);
      return unavailableReceipt(toHostError("read terminal input", observed.result.cause));
    }
    if (this.nativeInputFenceChanged(context.nativeInputIngress, context.nativeInputIngressEpoch)) {
      if (this.#closing) this.trackLateRead(context.operation);
      return this.inactiveInputReceipt();
    }
    let result: NodeTerminalHandleReadResult;
    try {
      result = requireHandleReadResult(observed.result.value);
    } catch (cause: unknown) {
      return unavailableReceipt(toHostError("read terminal input", cause));
    }
    if (result.outcome === "unavailable") {
      return unavailableReceipt(
        new NodeTerminalHostError(
          "SYTUI_HOST_HANDLE_FAILURE",
          "an available injected terminal handle",
          result.reason,
          "repair or replace the injected terminal handle",
        ),
      );
    }
    let timestamp: number;
    try {
      timestamp = this.#readClock();
    } catch (cause: unknown) {
      if (result.outcome === "input") {
        this.enqueueInput(result.input);
      } else {
        this.rememberHandleRead(
          Promise.resolve(observed.result),
          context.nativeInputIngress,
          context.nativeInputIngressEpoch,
        );
      }
      return unavailableReceipt(toHostError("read terminal input", cause));
    }
    try {
      return await this.handleReadResult(
        result,
        timestamp,
        context.nativeInputIngress,
        context.nativeInputIngressEpoch,
      );
    } catch (cause: unknown) {
      return unavailableReceipt(toHostError("read terminal input", cause));
    }
  }

  private rememberHandleRead(
    operation: Promise<ObservedOperation<NodeTerminalHandleReadResult>>,
    nativeInputIngress: NodeTerminalNativeInputIngress | null,
    nativeInputIngressEpoch: number,
  ): void {
    this.#pendingHandleRead = { operation, nativeInputIngress, nativeInputIngressEpoch };
  }

  private nativeInputFenceChanged(
    ingress: NodeTerminalNativeInputIngress | null,
    epoch: number,
  ): boolean {
    return (
      this.#state() !== "active" ||
      this.#closing ||
      this.#nativeInputIngressStopping ||
      this.#nativeInputIngress !== ingress ||
      this.#nativeInputIngressEpoch !== epoch
    );
  }

  private async handleReadResult(
    result: NodeTerminalHandleReadResult,
    timestamp: number,
    ingressAtStart: NodeTerminalNativeInputIngress | null,
    ingressEpochAtStart: number,
  ): Promise<NodeHostReadReceipt> {
    if (this.nativeInputFenceChanged(ingressAtStart, ingressEpochAtStart)) {
      return this.inactiveInputReceipt();
    }
    if (result.outcome === "input") {
      const nativeInputIngress = this.#nativeInputIngress;
      if (nativeInputIngress !== null) {
        const ingressEpoch = this.#nativeInputIngressEpoch;
        if (!this.canContinueNativeInput(nativeInputIngress, ingressEpoch)) {
          return this.inactiveInputReceipt();
        }
        const prepared = this.prepareNativeInput(result.input);
        if (prepared.kind === "deferred") return eventsReceipt([]);
        if (prepared.kind === "typescript") {
          return this.handleTypeScriptInput(
            prepared.input,
            timestamp,
            ingressAtStart,
            ingressEpochAtStart,
          );
        }
        try {
          const nativeResult = await this.trackNativeInputAdmission(() =>
            nativeInputIngress.feedInput(prepared.input),
          );
          if (!this.canContinueNativeInput(nativeInputIngress, ingressEpoch)) {
            return this.inactiveInputReceipt();
          }
          return nativeResult === undefined ? eventsReceipt([]) : nativeEventsReceipt(nativeResult);
        } catch (cause: unknown) {
          if (!this.canContinueNativeInput(nativeInputIngress, ingressEpoch)) {
            return this.inactiveInputReceipt();
          }
          // Native parsers may reject a sequence that the TypeScript parser
          // supports; retry that physical read through the canonical fallback.
          if (!isNativeInputFallback(cause)) throw cause;
          if (this.nativeInputFenceChanged(ingressAtStart, ingressEpochAtStart)) {
            return this.inactiveInputReceipt();
          }
          return this.handleTypeScriptInput(
            prepared.input,
            timestamp,
            ingressAtStart,
            ingressEpochAtStart,
          );
        }
      }
      if (this.nativeInputFenceChanged(ingressAtStart, ingressEpochAtStart)) {
        return this.inactiveInputReceipt();
      }
      this.enqueueInput(result.input);
      const events = this.drainPendingInput(timestamp);
      if (this.nativeInputFenceChanged(ingressAtStart, ingressEpochAtStart)) {
        return this.inactiveInputReceipt();
      }
      if (events !== null) return events;
      if (this.#session.pendingInputDeadlineAtMs !== null) return this.readFromHandle();
      return eventsReceipt([]);
    }
    if (result.outcome === "resize") {
      const nativeInputIngress = this.#nativeInputIngress;
      if (nativeInputIngress !== null) {
        const nativeResult = await this.resizeNativeInput(result.columns, result.rows);
        return nativeResult === undefined ? eventsReceipt([]) : nativeEventsReceipt(nativeResult);
      }
      return Object.freeze({
        outcome: "events",
        events: this.#session.resize(result.columns, result.rows, timestamp),
        error: null,
      });
    }
    const receipt = Object.freeze({
      outcome: "eof" as const,
      events: this.#session.eof(timestamp),
      error: null,
    });
    this.#eofReceipt = receipt;
    return receipt;
  }

  private async handleTypeScriptInput(
    input: Uint8Array,
    timestamp: number,
    ingressAtStart: NodeTerminalNativeInputIngress | null,
    ingressEpochAtStart: number,
  ): Promise<NodeHostReadReceipt> {
    if (this.nativeInputFenceChanged(ingressAtStart, ingressEpochAtStart)) {
      return this.inactiveInputReceipt();
    }
    this.enqueueInput(input);
    const events = this.drainPendingInput(timestamp);
    if (this.nativeInputFenceChanged(ingressAtStart, ingressEpochAtStart)) {
      return this.inactiveInputReceipt();
    }
    if (events !== null) return events;
    if (this.#session.pendingInputDeadlineAtMs !== null) return this.readFromHandle();
    return eventsReceipt([]);
  }

  private prepareNativeInput(input: Uint8Array | string): NativeInputPreparation {
    const incoming = nativeInputBytes(input);
    const candidate = this.#nativeStringCandidate;
    const combined = candidate === null ? incoming : concatInputBytes(candidate, incoming);
    const stringStart = nativeStringStart(combined);
    if (stringStart >= 0) {
      if (nativeStringTerminator(combined, stringStart) < 0) {
        if (combined.byteLength > MAX_NATIVE_STRING_CANDIDATE_BYTES) {
          this.#nativeStringCandidate = null;
          return Object.freeze({ kind: "typescript" as const, input: combined });
        }
        this.#nativeStringCandidate = combined;
        return Object.freeze({ kind: "deferred" as const });
      }
      this.#nativeStringCandidate = null;
      return Object.freeze({ kind: "typescript" as const, input: combined });
    }
    if (candidate !== null) {
      this.#nativeStringCandidate = null;
      return Object.freeze({ kind: "native" as const, input: combined });
    }
    if (incoming.at(-1) === 0x1b) {
      this.#nativeStringCandidate = incoming;
      const prefix = incoming.subarray(0, incoming.byteLength - 1);
      if (prefix.byteLength === 0) return Object.freeze({ kind: "deferred" as const });
      return Object.freeze({ kind: "native" as const, input: new Uint8Array(prefix) });
    }
    return Object.freeze({ kind: "native" as const, input: incoming });
  }

  private enqueueInput(input: Uint8Array | string): void {
    const remainder = toInputRemainder(input);
    if (!isInputRemainderEmpty(remainder)) this.#pendingInput.push(remainder);
  }

  private drainPendingInput(timestamp: number): NodeHostReadReceipt | null {
    let consumedInput = false;
    while (true) {
      const chunk = this.takeInputChunk();
      if (chunk === null) {
        if (!consumedInput && !this.#parserDrainPending) return null;
        this.#parserDrainPending = false;
        const feed = this.#session.feedInput(new Uint8Array(), { atMs: timestamp });
        this.recordFeedRemainder(feed);
        if (feed.length > 0) return eventsReceipt(feed.events);
        return null;
      }
      consumedInput = true;
      let feed: InputParserFeedResult;
      try {
        feed = this.#session.feedInput(chunk, { atMs: timestamp });
      } catch (cause: unknown) {
        this.#pendingInput.unshift(chunk);
        throw cause;
      }
      this.recordFeedRemainder(feed);
      if (feed.length > 0) return eventsReceipt(feed.events);
      if (feed.acceptedByteOffset === 0 && hasFeedRemainder(feed)) {
        return eventsReceipt([]);
      }
    }
  }

  private takeInputChunk(): Uint8Array | null {
    const first = this.#pendingInput[0];
    if (first === undefined) return null;
    if (isRemainderContinuation(first)) {
      this.#pendingInput.shift();
      const chunk = first.next();
      if (chunk.bytes.byteLength === 0) return null;
      if (chunk.continuation !== null) this.#pendingInput.unshift(chunk.continuation);
      return chunk.bytes;
    }
    const taken = takeInputBytes(first, this.#session.inputChunkBytes);
    const chunk = taken.bytes;
    if (isInputRemainderEmpty(taken.remainder)) {
      this.#pendingInput.shift();
    } else {
      this.#pendingInput[0] = taken.remainder;
    }
    return chunk.byteLength > 0 ? chunk : null;
  }

  private recordFeedRemainder(feed: InputParserFeedResult): void {
    this.#parserDrainPending = feed.some(
      (event) => event.type === "error" && event.code === "SYTUI_INPUT_LIMIT_EXCEEDED",
    );
    if (feed.remainderContinuation !== null) {
      this.#pendingInput.unshift(feed.remainderContinuation);
    }
    const remainder = toInputRemainder(feed.remainder);
    if (!isInputRemainderEmpty(remainder)) this.#pendingInput.unshift(remainder);
  }

  private createInputDeadline(deadlineAtMs: number, now: number): InputDeadline {
    const timeoutMs = Math.max(0, deadlineAtMs - now);
    let timer: NodeHostTeardownTimer;
    try {
      timer = requireTeardownTimer(this.#scheduler.schedule(timeoutMs));
    } catch {
      return Object.freeze({
        expired: Promise.resolve(),
        cancel: () => undefined,
      });
    }
    return Object.freeze({
      expired: timer.expired,
      cancel: () => {
        try {
          timer.cancel();
        } catch {
          return;
        }
      },
    });
  }

  private trackLateRead(operation: Promise<ObservedOperation<NodeTerminalHandleReadResult>>): void {
    if (this.#trackedLateReads.has(operation)) return;
    this.#trackedLateReads.add(operation);
    void operation
      .then((result) => {
        const outcome = result.kind === "rejected" ? "failed" : "uncertain";
        this.#onLateIssue(
          teardownIssue(
            "handle",
            outcome,
            new NodeTerminalHostError(
              outcome === "failed"
                ? "SYTUI_HOST_TEARDOWN_FAILURE"
                : "SYTUI_HOST_TEARDOWN_UNCERTAIN",
              "a terminal handle with no active read after close",
              "a terminal handle read settled after close",
              "discard the route and verify terminal input cleanup before reopening it",
            ),
          ),
        );
        return undefined;
      })
      .finally(() => {
        this.#trackedLateReads.delete(operation);
      });
  }

  private stopNativeInputIngress(): void {
    this.#nativeInputIngressStopping = true;
    this.#nativeInputIngressEpoch += 1;
    this.clearPendingInput();
    const ingress = this.#nativeInputIngress;
    if (ingress === null) {
      return;
    }
    if (this.#nativeInputAdmissions.size === 0) {
      this.#nativeInputIngress = null;
      return;
    }
    void this.whenNativeInputSettled().then(() => {
      if (this.#nativeInputIngress === ingress) {
        this.#nativeInputIngress = null;
      }
      return undefined;
    });
  }

  private canContinueNativeInput(ingress: NodeTerminalNativeInputIngress, epoch: number): boolean {
    return (
      !this.#closing &&
      this.#state() === "active" &&
      !this.#nativeInputIngressStopping &&
      this.#nativeInputIngress === ingress &&
      this.#nativeInputIngressEpoch === epoch
    );
  }

  private async stopNativeInputAdmissionsBounded(): Promise<void> {
    if (this.#nativeInputAdmissions.size === 0) return;

    let timer: NodeHostTeardownTimer;
    try {
      timer = requireTeardownTimer(this.#scheduler.schedule(this.#teardownTimeoutMs));
    } catch (cause: unknown) {
      throw toHostError(
        "schedule native input teardown deadline",
        cause,
        "SYTUI_HOST_TEARDOWN_FAILURE",
      );
    }

    const settled = this.whenNativeInputSettled().then(() =>
      Object.freeze({ kind: "settled" as const }),
    );
    const deadline = observeOperation(() => timer.expired).then((result) =>
      result.kind === "fulfilled"
        ? Object.freeze({ kind: "expired" as const })
        : Object.freeze({ kind: "failed" as const, cause: result.cause }),
    );
    const result = await Promise.race([settled, deadline]);
    let cancellationError: NodeTerminalHostError | null = null;
    try {
      timer.cancel();
    } catch (cause: unknown) {
      cancellationError = toHostError(
        "cancel native input teardown deadline",
        cause,
        "SYTUI_HOST_TEARDOWN_FAILURE",
      );
    }
    if (result.kind === "settled") {
      if (cancellationError !== null) throw cancellationError;
      return;
    }
    if (result.kind === "failed") {
      throw toHostError(
        "await native input teardown deadline",
        result.cause,
        "SYTUI_HOST_TEARDOWN_FAILURE",
      );
    }
    if (cancellationError !== null) throw cancellationError;
    throw new NodeTerminalHostError(
      "SYTUI_HOST_TEARDOWN_TIMEOUT",
      `native input admissions within ${this.#teardownTimeoutMs}ms`,
      "native input admission teardown deadline elapsed",
      "discard the route and wait for native input callbacks before reopening it",
    );
  }

  private inactiveInputReceipt(): NodeHostReadReceipt {
    return unavailableReceipt(this.inactiveInputError());
  }

  private inactiveInputError(): NodeTerminalHostError {
    return new NodeTerminalHostError(
      "SYTUI_HOST_INVALID_STATE",
      "an active terminal host",
      this.#state(),
      "discard the late read result and create a fresh route after close",
    );
  }

  private trackNativeInputAdmission<Value>(
    operation: () => Value | PromiseLike<Value>,
  ): Promise<Value> {
    let settleAdmission: (() => void) | undefined;
    const admission = new Promise<void>((resolve) => {
      settleAdmission = resolve;
    });
    this.#nativeInputAdmissions.add(admission);
    let result: Promise<Value>;
    try {
      result = Promise.resolve(operation());
    } catch (cause: unknown) {
      result = Promise.reject(cause);
    }
    void result.then(
      () => {
        this.#nativeInputAdmissions.delete(admission);
        settleAdmission?.();
        return undefined;
      },
      () => {
        this.#nativeInputAdmissions.delete(admission);
        settleAdmission?.();
        return undefined;
      },
    );
    return result;
  }
}

function isRemainderContinuation(value: PendingInput): value is InputParserRemainderContinuation {
  return typeof value === "object" && value !== null && "next" in value;
}

function hasFeedRemainder(feed: InputParserFeedResult): boolean {
  return feed.remainder.byteLength > 0 || feed.remainderContinuation !== null;
}

function eventsReceipt(events: readonly InputParserEvent[]): NodeHostReadReceipt {
  return Object.freeze({ outcome: "events" as const, events, error: null });
}

function nativeEventsReceipt(result: NodeTerminalNativeInputResult): NodeHostReadReceipt {
  return Object.freeze({
    outcome: "events" as const,
    events: Object.freeze([...result.events]),
    error: null,
    nativeRouted: true as const,
    routedReceipts: Object.freeze([...result.receipts]),
  });
}

function nativeInputBytes(input: Uint8Array | string): Uint8Array {
  return typeof input === "string" ? new TextEncoder().encode(input) : new Uint8Array(input);
}

function concatInputBytes(first: Uint8Array, second: Uint8Array): Uint8Array {
  const combined = new Uint8Array(first.byteLength + second.byteLength);
  combined.set(first);
  combined.set(second, first.byteLength);
  return combined;
}

function nativeStringStart(bytes: Uint8Array): number {
  for (let index = 0; index < bytes.byteLength; index += 1) {
    const byte = bytes[index];
    if (byte === 0x9d || byte === 0x90 || byte === 0x9f) return index;
    if (byte === 0x1b && isStringIntroducer(bytes[index + 1])) return index;
  }
  return -1;
}

function isStringIntroducer(byte: number | undefined): boolean {
  return byte === 0x5d || byte === 0x50 || byte === 0x5f;
}

function nativeStringTerminator(bytes: Uint8Array, start: number): number {
  const c1Start = bytes[start];
  const payloadStart = c1Start === 0x1b ? start + 2 : start + 1;
  for (let index = payloadStart; index < bytes.byteLength; index += 1) {
    const byte = bytes[index];
    if (byte === 0x07 || byte === 0x9c) return index;
    if (byte === 0x1b && bytes[index + 1] === 0x5c) return index + 1;
  }
  return -1;
}

function isNativeInputFallback(cause: unknown): boolean {
  if (typeof cause !== "object" || cause === null || !("message" in cause)) return false;
  const message = cause.message;
  return (
    typeof message === "string" && message.includes("terminal key escape sequence is unsupported")
  );
}
