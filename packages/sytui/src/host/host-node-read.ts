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
import {
  observeOperation,
  teardownIssue,
  type ObservedOperation,
} from "./host-node-teardown.ts";
import {
  clearNativeInputDeadline,
  nativeInputDeadlineExpired,
  settledInput,
  refreshNativeInputDeadline,
  type InputDeadlineTimer,
  type NativeInputDeadlineState,
} from "./native-input-deadline.ts";
import {
  eventsReceipt,
  hasFeedRemainder,
  isRemainderContinuation,
  mergeNativeInputResults,
  nativeEventsReceipt,
} from "./host-node-read-receipts.ts";
import { feedNativeInputInParts } from "./native-input-parts.ts";
import { inputArrivalRanges } from "./stdio-utils.ts";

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
  readonly nativeInputIngressToken: object | null;
}

interface HandleReadContext {
  readonly operation: Promise<ObservedOperation<NodeTerminalHandleReadResult>>;
  readonly nativeInputIngress: NodeTerminalNativeInputIngress | null;
  readonly nativeInputIngressEpoch: number;
  readonly nativeInputIngressToken: object | null;
}

type NativeInputPreparation = Readonly<{
  readonly kind: "native";
  readonly input: Uint8Array;
}>;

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
  #activeHandleRead: Promise<
    ObservedOperation<NodeTerminalHandleReadResult>
  > | null = null;
  #eofReceipt: NodeHostReadReceipt | null = null;
  #pendingHandleRead: PendingHandleRead | null = null;
  #pendingInput: PendingInput[] = [];
  #parserDrainPending = false;
  #nativeInputIngress: NodeTerminalNativeInputIngress | null = null;
  #nativeInputIngressEpoch = 0;
  #nativeInputIngressToken: object | null = null;
  #nativeInputIngressStopping = false;
  readonly #nativeDeadline: NativeInputDeadlineState = {
    generation: null,
    atMs: null,
  };
  readonly #nativeInputAdmissions = new Set<Promise<void>>();
  readonly #trackedLateReads = new Set<
    Promise<ObservedOperation<NodeTerminalHandleReadResult>>
  >();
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

  get activeHandleRead(): Promise<
    ObservedOperation<NodeTerminalHandleReadResult>
  > | null {
    return this.#activeHandleRead;
  }

  get nativeInputIngress(): NodeTerminalNativeInputIngress | null {
    return this.#nativeInputIngress;
  }

  attachNativeInputIngress(
    ingress: NodeTerminalNativeInputIngress | null,
    token: object | null = null,
  ): void {
    if (ingress === null) {
      this.stopNativeInputIngress(token);
      return;
    }
    if (this.#closing) return;
    this.#nativeInputIngress = ingress;
    this.#nativeInputIngressToken = token ?? ingress;
    clearNativeInputDeadline(this.#nativeDeadline);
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

  /** Whether native input is being routed to handlers, between the first event and the read's receipt. */
  get nativeInputRouting(): boolean {
    return this.#nativeInputAdmissions.size > 0;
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
    const token = this.#nativeInputIngressToken;
    return this.trackNativeInputAdmission(() =>
      ingress.resize(columns, rows),
    ).then((result) => {
      if (!this.canContinueNativeInput(ingress, epoch, token)) return undefined;
      return result;
    });
  }

  clearPendingInput(): void {
    this.#pendingInput = [];
    this.#parserDrainPending = false;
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
    const context = await this.beginHandleRead();
    if (context === null) return this.inactiveInputReceipt();
    const deadlineAtMs =
      this.#nativeInputIngress === null
        ? this.#session.pendingInputDeadlineAtMs
        : this.#nativeDeadline.atMs;
    let deadline: InputDeadlineTimer | null = null;
    if (deadlineAtMs !== null) {
      try {
        deadline = this.createInputDeadline(deadlineAtMs, this.#readClock());
      } catch (cause: unknown) {
        this.#pendingHandleRead = context;
        return unavailableReceipt(
          toHostError(
            "schedule parser deadline",
            cause,
            "SYTUI_HOST_TEARDOWN_FAILURE",
          ),
        );
      }
    }
    let observed: ReadRace;
    try {
      observed = await this.awaitHandleRead(context.operation, deadline);
    } catch (cause: unknown) {
      this.#pendingHandleRead = context;
      return unavailableReceipt(
        toHostError(
          "await parser deadline",
          cause,
          "SYTUI_HOST_TEARDOWN_FAILURE",
        ),
      );
    } finally {
      deadline?.cancel();
    }
    return this.consumeHandleRead(context, observed, deadlineAtMs);
  }

  private async beginHandleRead(): Promise<HandleReadContext | null> {
    const fenceChanged = this.nativeInputFenceChanged.bind(this);
    if (
      fenceChanged(
        this.#nativeInputIngress,
        this.#nativeInputIngressEpoch,
        this.#nativeInputIngressToken,
      )
    ) {
      return null;
    }
    const pending = this.#pendingHandleRead;
    if (pending !== null && this.handleReadFenceChanged(pending)) {
      const settled = await Promise.race([
        pending.operation,
        this.#readCancellation,
      ]);
      if (settled === undefined) return null;
      if (this.#pendingHandleRead?.operation === pending.operation)
        this.#pendingHandleRead = null;
      return this.beginHandleRead();
    }
    this.#pendingHandleRead = null;
    const nativeInputIngress =
      pending === null ? this.#nativeInputIngress : pending.nativeInputIngress;
    const nativeInputIngressEpoch =
      pending === null
        ? this.#nativeInputIngressEpoch
        : pending.nativeInputIngressEpoch;
    const nativeInputIngressToken =
      pending === null
        ? this.#nativeInputIngressToken
        : pending.nativeInputIngressToken;
    if (
      pending !== null &&
      fenceChanged(
        nativeInputIngress,
        nativeInputIngressEpoch,
        nativeInputIngressToken,
      )
    ) {
      return null;
    }
    const operation =
      pending?.operation ?? observeOperation(() => this.#handle.read());
    if (pending === null) {
      this.#activeHandleRead = operation;
      void operation.then(() => {
        if (this.#activeHandleRead === operation) this.#activeHandleRead = null;
        return undefined;
      });
    }
    if (
      fenceChanged(
        nativeInputIngress,
        nativeInputIngressEpoch,
        nativeInputIngressToken,
      )
    ) {
      if (this.#closing) this.trackLateRead(operation);
      return null;
    }
    return {
      operation,
      nativeInputIngress,
      nativeInputIngressEpoch,
      nativeInputIngressToken,
    };
  }

  private async awaitHandleRead(
    operation: Promise<ObservedOperation<NodeTerminalHandleReadResult>>,
    deadline: InputDeadlineTimer | null,
  ): Promise<ReadRace> {
    const races: Promise<ReadRace>[] = [
      operation.then((result) =>
        Object.freeze({ kind: "read" as const, result }),
      ),
      this.#readCancellation.then(() =>
        Object.freeze({ kind: "closed" as const }),
      ),
    ];
    if (deadline !== null) {
      races.push(
        deadline.expired.then(() =>
          Object.freeze({ kind: "deadline" as const }),
        ),
      );
    }
    return Promise.race(races);
  }

  private async consumeHandleRead(
    context: HandleReadContext,
    observed: ReadRace,
    deadlineAtMs: number | null,
  ): Promise<NodeHostReadReceipt> {
    if (observed.kind === "deadline") {
      this.#pendingHandleRead = context;
      if (this.handleReadFenceChanged(context)) {
        return this.inactiveHandleRead(context);
      }
      const deadlineError = this.inputDeadlineError(deadlineAtMs);
      if (deadlineError !== null) return unavailableReceipt(deadlineError);
      const result =
        context.nativeInputIngress === null
          ? null
          : await settledInput(context.operation, () =>
              this.createInputDeadline(0, 0),
            );
      if (result !== null) {
        this.#pendingHandleRead = null;
        const read = Object.freeze({ kind: "read" as const, result });
        return this.consumeHandleRead(context, read, deadlineAtMs);
      }
      if (this.handleReadFenceChanged(context)) {
        return this.inactiveHandleRead(context);
      }
      const now = deadlineAtMs === null ? this.#readClock() : deadlineAtMs;
      try {
        const timestamp = deadlineAtMs ?? now;
        const nativeInputIngress = context.nativeInputIngress;
        if (nativeInputIngress === null)
          return eventsReceipt(this.#session.advanceInput(timestamp));
        const generation = this.#nativeDeadline.generation;
        if (
          generation === null ||
          nativeInputIngress.advanceInput === undefined
        ) {
          clearNativeInputDeadline(this.#nativeDeadline);
          return eventsReceipt([]);
        }
        const nativeResult = await this.advanceNativeInput(
          nativeInputIngress,
          context.nativeInputIngressEpoch,
          context.nativeInputIngressToken,
          timestamp,
        );
        if (
          !this.canContinueNativeInput(
            nativeInputIngress,
            context.nativeInputIngressEpoch,
            context.nativeInputIngressToken,
          )
        )
          return this.inactiveHandleRead(context);
        return nativeResult === undefined
          ? eventsReceipt([])
          : nativeEventsReceipt(nativeResult);
      } catch (cause: unknown) {
        return unavailableReceipt(
          toHostError("advance terminal input parser", cause),
        );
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
      return unavailableReceipt(
        toHostError("read terminal input", observed.result.cause),
      );
    }
    if (this.handleReadFenceChanged(context)) {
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
        this.#pendingHandleRead = {
          operation: Promise.resolve(observed.result),
          nativeInputIngress: context.nativeInputIngress,
          nativeInputIngressEpoch: context.nativeInputIngressEpoch,
          nativeInputIngressToken: context.nativeInputIngressToken,
        };
      }
      return unavailableReceipt(toHostError("read terminal input", cause));
    }
    try {
      return await this.handleReadResult(
        result,
        timestamp,
        context.nativeInputIngress,
        context.nativeInputIngressEpoch,
        context.nativeInputIngressToken,
      );
    } catch (cause: unknown) {
      return unavailableReceipt(toHostError("read terminal input", cause));
    }
  }

  private inputDeadlineError(
    deadlineAtMs: number | null,
  ): NodeTerminalHostError | null {
    if (deadlineAtMs === null) return null;
    try {
      if (this.#readClock() >= deadlineAtMs) return null;
    } catch (cause: unknown) {
      return toHostError(
        "verify parser deadline",
        cause,
        "SYTUI_HOST_TEARDOWN_FAILURE",
      );
    }
    return new NodeTerminalHostError(
      "SYTUI_HOST_TEARDOWN_FAILURE",
      "a parser deadline timer that expires no earlier than its deadline",
      "the parser deadline timer expired early",
      "repair or replace the injected teardown scheduler",
    );
  }

  private nativeInputFenceChanged(
    ingress: NodeTerminalNativeInputIngress | null,
    epoch: number,
    token: object | null,
  ): boolean {
    return (
      this.#state() !== "active" ||
      this.#closing ||
      this.#nativeInputIngressStopping ||
      this.#nativeInputIngress !== ingress ||
      this.#nativeInputIngressEpoch !== epoch ||
      this.#nativeInputIngressToken !== token
    );
  }

  private handleReadFenceChanged(context: HandleReadContext): boolean {
    return this.nativeInputFenceChanged(
      context.nativeInputIngress,
      context.nativeInputIngressEpoch,
      context.nativeInputIngressToken,
    );
  }

  private inactiveHandleRead(context: HandleReadContext): NodeHostReadReceipt {
    if (this.#closing) this.trackLateRead(context.operation);
    return this.inactiveInputReceipt();
  }

  private async handleReadResult(
    result: NodeTerminalHandleReadResult,
    timestamp: number,
    ingressAtStart: NodeTerminalNativeInputIngress | null,
    ingressEpochAtStart: number,
    ingressTokenAtStart: object | null,
  ): Promise<NodeHostReadReceipt> {
    if (
      this.nativeInputFenceChanged(
        ingressAtStart,
        ingressEpochAtStart,
        ingressTokenAtStart,
      )
    ) {
      return this.inactiveInputReceipt();
    }
    if (result.outcome === "input") {
      const nativeInputIngress = this.#nativeInputIngress;
      if (nativeInputIngress !== null) {
        const ingressEpoch = this.#nativeInputIngressEpoch;
        const ingressToken = this.#nativeInputIngressToken;
        const canContinue = (): boolean =>
          this.canContinueNativeInput(
            nativeInputIngress,
            ingressEpoch,
            ingressToken,
          );
        if (!canContinue()) return this.inactiveInputReceipt();
        const arrivalRanges =
          result.input instanceof Uint8Array
            ? inputArrivalRanges(result.input)
            : undefined;
        const prepared = this.prepareNativeInput(result.input);
        try {
          // Bytes that may be the rest of a pending ESC's sequence are fed, not timed out first.
          const expired = nativeInputDeadlineExpired(
            this.#nativeDeadline,
            nativeInputIngress,
            timestamp,
            canContinue,
            prepared.input,
          );
          const timeoutResult = expired
            ? await this.advanceNativeInput(
                nativeInputIngress,
                ingressEpoch,
                ingressToken,
                timestamp,
              )
            : undefined;
          if (!canContinue()) return this.inactiveInputReceipt();
          const nativeResult = await this.trackNativeInputAdmission(() =>
            feedNativeInputInParts(
              nativeInputIngress,
              prepared.input,
              arrivalRanges,
              canContinue,
            ),
          );
          if (!canContinue()) return this.inactiveInputReceipt();
          refreshNativeInputDeadline(
            this.#nativeDeadline,
            nativeInputIngress,
            timestamp,
          );
          if (!canContinue()) return this.inactiveInputReceipt();
          const merged = mergeNativeInputResults(timeoutResult, nativeResult);
          return merged === null
            ? eventsReceipt([])
            : nativeEventsReceipt(merged);
        } catch (cause: unknown) {
          if (!canContinue()) return this.inactiveInputReceipt();
          throw cause;
        }
      }
      if (
        this.nativeInputFenceChanged(
          ingressAtStart,
          ingressEpochAtStart,
          ingressTokenAtStart,
        )
      ) {
        return this.inactiveInputReceipt();
      }
      this.enqueueInput(result.input);
      const events = this.drainPendingInput(timestamp);
      if (
        this.nativeInputFenceChanged(
          ingressAtStart,
          ingressEpochAtStart,
          ingressTokenAtStart,
        )
      ) {
        return this.inactiveInputReceipt();
      }
      if (events !== null) return events;
      if (this.#session.pendingInputDeadlineAtMs !== null)
        return this.readFromHandle();
      return eventsReceipt([]);
    }
    if (result.outcome === "resize") {
      const nativeInputIngress = this.#nativeInputIngress;
      if (nativeInputIngress !== null) {
        // Keep the host-owned screen geometry current even when native input
        // owns parser events and therefore bypasses the host parser result.
        this.#session.resize(result.columns, result.rows, timestamp);
        const nativeResult = await this.resizeNativeInput(
          result.columns,
          result.rows,
        );
        return nativeResult === undefined
          ? eventsReceipt([])
          : nativeEventsReceipt(nativeResult);
      }
      return Object.freeze({
        outcome: "events",
        events: this.#session.resize(result.columns, result.rows, timestamp),
        error: null,
      });
    }
    const nativeInputIngress = this.#nativeInputIngress;
    if (nativeInputIngress !== null) {
      if (nativeInputIngress.eof === undefined) {
        return unavailableReceipt(
          new NodeTerminalHostError(
            "SYTUI_HOST_HANDLE_FAILURE",
            "a native input ingress with EOF ownership",
            "native EOF ingress is unavailable",
            "provide an EOF-capable native input ingress before reading terminal EOF",
          ),
        );
      }
      const ingressEpoch = this.#nativeInputIngressEpoch;
      const ingressToken = this.#nativeInputIngressToken;
      const nativeResult = await this.trackNativeInputAdmission(() =>
        nativeInputIngress.eof?.(),
      );
      if (
        !this.canContinueNativeInput(
          nativeInputIngress,
          ingressEpoch,
          ingressToken,
        )
      ) {
        return this.inactiveInputReceipt();
      }
      const receipt =
        nativeResult === undefined
          ? Object.freeze({ outcome: "eof" as const, events: [], error: null })
          : Object.freeze({
              outcome: "eof" as const,
              events: Object.freeze([...nativeResult.events]),
              error: null,
              nativeRouted: true as const,
              routedReceipts: Object.freeze([...nativeResult.receipts]),
            });
      this.#eofReceipt = receipt;
      return receipt;
    }
    const receipt = Object.freeze({
      outcome: "eof" as const,
      events: this.#session.eof(timestamp),
      error: null,
    });
    this.#eofReceipt = receipt;
    return receipt;
  }

  private prepareNativeInput(
    input: Uint8Array | string,
  ): NativeInputPreparation {
    return Object.freeze({
      kind: "native" as const,
      input: nativeInputBytes(input),
    });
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
        const feed = this.#session.feedInput(new Uint8Array(), {
          atMs: timestamp,
        });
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
      if (chunk.continuation !== null)
        this.#pendingInput.unshift(chunk.continuation);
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
      (event) =>
        event.type === "error" && event.code === "SYTUI_INPUT_LIMIT_EXCEEDED",
    );
    if (feed.remainderContinuation !== null) {
      this.#pendingInput.unshift(feed.remainderContinuation);
    }
    const remainder = toInputRemainder(feed.remainder);
    if (!isInputRemainderEmpty(remainder))
      this.#pendingInput.unshift(remainder);
  }

  private createInputDeadline(
    deadlineAtMs: number,
    now: number,
  ): InputDeadlineTimer {
    const timeoutMs = Math.max(0, deadlineAtMs - now);
    const timer: NodeHostTeardownTimer = requireTeardownTimer(
      this.#scheduler.schedule(timeoutMs),
    );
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

  private trackLateRead(
    operation: Promise<ObservedOperation<NodeTerminalHandleReadResult>>,
  ): void {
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

  private async advanceNativeInput(
    ingress: NodeTerminalNativeInputIngress,
    epoch: number,
    token: object | null,
    timestamp: number,
  ): Promise<NodeTerminalNativeInputResult | undefined> {
    const generation = this.#nativeDeadline.generation;
    if (
      generation === null ||
      ingress.advanceInput === undefined ||
      !this.canContinueNativeInput(ingress, epoch, token)
    ) {
      return undefined;
    }
    const result = await this.trackNativeInputAdmission(() =>
      ingress.advanceInput?.(generation),
    );
    if (!this.canContinueNativeInput(ingress, epoch, token)) return undefined;
    clearNativeInputDeadline(this.#nativeDeadline);
    refreshNativeInputDeadline(this.#nativeDeadline, ingress, timestamp);
    if (result === undefined) return undefined;
    return result;
  }

  private stopNativeInputIngress(expectedToken: object | null = null): void {
    if (
      expectedToken !== null &&
      this.#nativeInputIngressToken !== expectedToken
    )
      return;
    this.#nativeInputIngressStopping = true;
    this.#nativeInputIngressEpoch += 1;
    this.clearPendingInput();
    const ingress = this.#nativeInputIngress;
    const token = this.#nativeInputIngressToken;
    if (ingress === null) {
      this.#nativeInputIngressToken = null;
      clearNativeInputDeadline(this.#nativeDeadline);
      return;
    }
    if (this.#nativeInputAdmissions.size === 0) {
      this.#nativeInputIngress = null;
      this.#nativeInputIngressToken = null;
      clearNativeInputDeadline(this.#nativeDeadline);
      return;
    }
    void this.whenNativeInputSettled().then(() => {
      if (
        this.#nativeInputIngress === ingress &&
        this.#nativeInputIngressToken === token
      ) {
        this.#nativeInputIngress = null;
        this.#nativeInputIngressToken = null;
        clearNativeInputDeadline(this.#nativeDeadline);
      }
      return undefined;
    });
  }

  private canContinueNativeInput(
    ingress: NodeTerminalNativeInputIngress,
    epoch: number,
    token: object | null,
  ): boolean {
    return (
      !this.#closing &&
      this.#state() === "active" &&
      !this.#nativeInputIngressStopping &&
      this.#nativeInputIngress === ingress &&
      this.#nativeInputIngressEpoch === epoch &&
      this.#nativeInputIngressToken === token
    );
  }

  private async stopNativeInputAdmissionsBounded(): Promise<void> {
    if (this.#nativeInputAdmissions.size === 0) return;

    let timer: NodeHostTeardownTimer;
    try {
      timer = requireTeardownTimer(
        this.#scheduler.schedule(this.#teardownTimeoutMs),
      );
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
    const settle = (): void => {
      this.#nativeInputAdmissions.delete(admission);
      settleAdmission?.();
    };
    void result.then(settle, settle);
    return result;
  }
}

function nativeInputBytes(input: Uint8Array | string): Uint8Array {
  return typeof input === "string"
    ? new TextEncoder().encode(input)
    : new Uint8Array(input);
}
