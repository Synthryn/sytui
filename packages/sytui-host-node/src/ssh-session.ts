import type { RouteEvidence } from "@sytui/spec";

import {
  CapabilityLedger,
  type CapabilityObservation,
  type CapabilityObservationReceipt,
} from "./capability.ts";
import { InputParser } from "./input-parser.ts";
import type { InputParserEvent } from "./input-parser-types.ts";
import { rejectInteractionOnAbort } from "./interaction-handlers.ts";
import { ModeLeaseManager, NOOP_MODE_CONTROLLER } from "./mode-lease.ts";
import { DEFAULT_TERMINAL_DIMENSIONS, type TerminalDimensions } from "./platform-adapter.ts";
import {
  TerminalSession,
  type SessionCloseReport,
  type SessionOutputReceipt,
  type SessionParser,
} from "./session.ts";
import {
  sshRouteIdentity,
  type SshDisconnectEvent,
  type SshDisconnectReason,
  type SshDuplexStream,
  type SshInputReceipt,
  type SshResizeContext,
  type SshResizeReceipt,
  type SshResizeTransport,
  type SshStreamListener,
  type SshStreamWriteResult,
} from "./ssh-transport.ts";
import type {
  SshRemoteSessionClock,
  SshRemoteSessionCapabilities,
  SshRemoteSessionCloseReport,
  SshRemoteSessionFeedOptions,
  SshRemoteSessionOptions,
  SshRemoteSessionOutput,
  SshRemoteSessionSnapshot,
  SshRemoteSessionState,
  SshSessionEnvironment,
} from "./ssh-session-types.ts";
import type { SshResourceLease } from "./ssh-resource-lease.ts";
import {
  ScopedSshCapabilities,
  claimLease,
  notifySshDisconnect,
  releaseLease,
  reportsStreamBackpressure,
  resizeReceipt,
  retireLease,
} from "./ssh-session-support.ts";
import {
  SerializedWriter,
  type WriterSink,
  type WriterSnapshot,
  type WriterWriteResult,
} from "./writer.ts";
import {
  describeCause,
  inputBytes,
  isPromiseLike,
  MAX_SSH_INPUT_BYTES,
  normalizeSshEnvironment,
  normalizeStreamWrite,
  parseDimensions,
  safeByteLength,
  SshRemoteSessionError,
  validateCapabilities,
  validateResizeTransport,
  validateRoute,
  validateStream,
  type SshRemoteSessionErrorCode,
} from "./ssh-session-validation.ts";

export type { SshRemoteSessionErrorCode } from "./ssh-session-validation.ts";
export { SshRemoteSessionError } from "./ssh-session-validation.ts";
export type * from "./ssh-session-types.ts";

interface StreamBindings {
  readonly token: number;
  readonly data: SshStreamListener;
  readonly end: SshStreamListener;
  readonly close: SshStreamListener;
  readonly error: SshStreamListener;
  readonly drain: SshStreamListener;
}

interface StreamDrainWaiter {
  readonly resolve: () => void;
  readonly reject: (cause: unknown) => void;
}

/**
 * Bridges a caller-owned SSH-like duplex channel to the existing terminal
 * parser/session. It is deliberately not an SSH client: authentication,
 * process launch, channel ownership, and PTY creation remain with the caller.
 */
export class SshRemoteSession {
  readonly #owner = Object.freeze({});
  readonly #stream: SshDuplexStream;
  readonly #capabilities: CapabilityLedger;
  readonly #capabilityView: SshRemoteSessionCapabilities;
  readonly #parserLease: SshResourceLease;
  readonly #session: TerminalSession;
  readonly #streamLease: SshResourceLease;
  readonly #capabilitiesLease: SshResourceLease;
  readonly #modesLease: SshResourceLease;
  readonly #resize: SshResizeTransport | undefined;
  readonly #clock: SshRemoteSessionClock;
  readonly #onEvent: ((event: InputParserEvent) => void) | undefined;
  readonly #onDisconnect: ((event: SshDisconnectEvent) => void | PromiseLike<void>) | undefined;
  readonly #environment: SshSessionEnvironment;
  readonly #subscribers = new Set<(event: InputParserEvent) => void>();
  readonly #resizeAbortControllers = new Set<AbortController>();
  readonly #writeAbortController = new AbortController();
  readonly #streamDrainWaiters = new Set<StreamDrainWaiter>();
  readonly #route: RouteEvidence;
  #dimensions: TerminalDimensions;
  #state: SshRemoteSessionState = "new";
  #streamBindings: StreamBindings | null = null;
  #bindingToken = 0;
  #disconnectReason: SshDisconnectReason | null = null;
  #disconnectCause: unknown = null;
  #failure: SshRemoteSessionError | null = null;
  #inputBytes = 0;
  #quarantinedBytes = 0;
  #closeOperation: Promise<SshRemoteSessionCloseReport> | null = null;
  readonly #closeWaiters = new Set<(report: SshRemoteSessionCloseReport) => void>();
  #openOperation: Promise<SshRemoteSessionSnapshot> | null = null;
  #resizeTail: Promise<void> = Promise.resolve();
  #streamBackpressured = false;

  constructor(options: SshRemoteSessionOptions) {
    this.#stream = validateStream(options.stream);
    this.#route = validateRoute(options.route);
    this.#resize = validateResizeTransport(options.resize);
    this.#environment = normalizeSshEnvironment(options.environment ?? options.env);
    this.#clock = options.clock ?? { now: () => performance.now() };
    this.#onEvent = options.onEvent;
    this.#onDisconnect = options.onDisconnect;
    this.#dimensions = parseDimensions(options.dimensions) ?? DEFAULT_TERMINAL_DIMENSIONS;
    this.#capabilities =
      options.capabilities ??
      new CapabilityLedger({
        route: this.#route.routeId,
        routeGeneration: this.#route.routeGeneration,
      });
    validateCapabilities(this.#capabilities, this.#route);
    if (options.modes !== undefined && options.modeController !== undefined) {
      throw new SshRemoteSessionError(
        "SYTUI_SSH_INVALID_STATE",
        "modes and modeController are mutually exclusive",
      );
    }
    const modes =
      options.modes ?? new ModeLeaseManager(options.modeController ?? NOOP_MODE_CONTROLLER);
    const parser: SessionParser =
      options.parser ?? new InputParser({ routeGeneration: this.#route.routeGeneration });
    const claims: SshResourceLease[] = [];
    const sink: WriterSink = {
      write: (bytes, offset) => this.writeStream(bytes, offset),
      // Deliberately absent: the caller owns stream close/end semantics.
    };
    try {
      this.#streamLease = claimLease(this.#stream, this.#owner, "SYTUI_SSH_STREAM_IN_USE");
      claims.push(this.#streamLease);
      this.#capabilitiesLease = claimLease(
        this.#capabilities,
        this.#owner,
        "SYTUI_SSH_CAPABILITIES_IN_USE",
      );
      claims.push(this.#capabilitiesLease);
      this.#modesLease = claimLease(modes, this.#owner, "SYTUI_SSH_MODES_IN_USE");
      claims.push(this.#modesLease);
      this.#parserLease = claimLease(parser, this.#owner, "SYTUI_SSH_PARSER_IN_USE");
      claims.push(this.#parserLease);
      this.#session = new TerminalSession({
        initialModes: options.initialModes,
        modes,
        parser,
        routeGeneration: this.#route.routeGeneration,
        surfaceId: options.surfaceId ?? `sytui-ssh-${this.#route.routeId}`,
        surfaceKind: options.surfaceKind,
        terminalDimensions: this.#dimensions,
        writer: new SerializedWriter(sink),
      });
      this.#capabilityView = new ScopedSshCapabilities(
        this.#capabilities,
        () => this.#state === "closed" || this.#state === "closing",
      );
    } catch (cause: unknown) {
      for (let index = claims.length - 1; index >= 0; index -= 1) {
        claims[index]?.release(this.#owner);
      }
      throw cause;
    }
  }

  get stream(): SshDuplexStream {
    return this.#stream;
  }

  get route(): RouteEvidence {
    return this.#route;
  }

  get capabilities(): SshRemoteSessionCapabilities {
    return this.#capabilityView;
  }

  get session(): TerminalSession {
    return this.#session;
  }

  get snapshot(): SshRemoteSessionSnapshot {
    return Object.freeze({
      kind: "ssh-remote-session" as const,
      state: this.#state,
      route: this.#route,
      routeGeneration: this.#route.routeGeneration,
      dimensions: this.#dimensions,
      environment: this.#environment,
      capabilities: this.#capabilities.snapshot,
      terminal: this.#session.snapshot,
      disconnectReason: this.#disconnectReason,
      failure: this.#failure,
      inputBytes: this.#inputBytes,
      quarantinedBytes: this.#quarantinedBytes,
    });
  }

  get writer(): SerializedWriter {
    return this.#session.writer;
  }

  get environment(): SshSessionEnvironment {
    return this.#environment;
  }

  get modes(): ModeLeaseManager {
    return this.#session.modes;
  }

  subscribe(listener: (event: InputParserEvent) => void): () => void {
    if (typeof listener !== "function") {
      throw new SshRemoteSessionError(
        "SYTUI_SSH_INVALID_STATE",
        "an input event listener function",
      );
    }
    this.#subscribers.add(listener);
    let active = true;
    return (): void => {
      if (!active) return;
      active = false;
      this.#subscribers.delete(listener);
    };
  }

  open(): Promise<SshRemoteSessionSnapshot> {
    if (this.#state === "active") return Promise.resolve(this.snapshot);
    if (this.#state === "opening" && this.#openOperation !== null) return this.#openOperation;
    if (this.#state !== "new") {
      return Promise.reject(this.error("SYTUI_SSH_INVALID_STATE", this.#state));
    }
    const lifecycleToken = this.#bindingToken;
    this.#state = "opening";
    const operation = Promise.resolve().then(async () => {
      try {
        if (lifecycleToken !== this.#bindingToken || this.#state !== "opening")
          throw this.error("SYTUI_SSH_CLOSED", this.#state);
        this.attachStream();
        await this.#session.open();
        if (this.#state !== "opening") throw this.error("SYTUI_SSH_CLOSED", this.#state);
        this.#state = "active";
        return this.snapshot;
      } catch (cause: unknown) {
        const error = this.recordFailure("SYTUI_SSH_TRANSPORT_FAILURE", cause);
        await this.closeInternal("error", cause);
        throw error;
      }
    });
    this.#openOperation = operation;
    void operation.then(
      () => {
        if (this.#openOperation === operation) this.#openOperation = null;
        return undefined;
      },
      () => {
        if (this.#openOperation === operation) this.#openOperation = null;
        return undefined;
      },
    );
    return operation;
  }

  /**
   * Feed a deterministic chunk directly. A mismatched generation is consumed
   * as quarantine metadata and never reaches the parser.
   */
  feedInput(
    input: Uint8Array | string,
    options: SshRemoteSessionFeedOptions = {},
  ): SshInputReceipt {
    const bytes = inputBytes(input);
    const requestedGeneration = options.routeGeneration ?? this.#route.routeGeneration;
    if (requestedGeneration !== this.#route.routeGeneration) {
      this.#quarantinedBytes += bytes.byteLength;
      return Object.freeze({
        acceptedBytes: 0,
        events: Object.freeze([]),
        outcome: "quarantined" as const,
        reason: "stale-generation" as const,
        routeGeneration: this.#route.routeGeneration,
      });
    }
    if (this.#state === "closed" || this.#state === "closing") {
      this.#quarantinedBytes += bytes.byteLength;
      return Object.freeze({
        acceptedBytes: 0,
        events: Object.freeze([]),
        outcome: "quarantined" as const,
        reason: "closed" as const,
        routeGeneration: this.#route.routeGeneration,
      });
    }
    if (this.#state !== "active") {
      this.#quarantinedBytes += bytes.byteLength;
      return Object.freeze({
        acceptedBytes: 0,
        events: Object.freeze([]),
        outcome: "quarantined" as const,
        reason: "inactive" as const,
        routeGeneration: this.#route.routeGeneration,
      });
    }
    const events: InputParserEvent[] = [];
    let acceptedBytes = 0;
    const lifecycleToken = this.#bindingToken;
    while (acceptedBytes < bytes.byteLength) {
      if (lifecycleToken !== this.#bindingToken || this.#state !== "active") {
        this.#quarantinedBytes += bytes.byteLength - acceptedBytes;
        break;
      }
      const chunk = bytes.subarray(
        acceptedBytes,
        acceptedBytes + Math.min(this.#session.inputChunkBytes, MAX_SSH_INPUT_BYTES),
      );
      const result = this.#session.feedInput(chunk, {
        atMs: options.atMs,
        routeGeneration: this.#route.routeGeneration,
      });
      acceptedBytes += result.acceptedByteOffset;
      this.#inputBytes += result.acceptedByteOffset;
      events.push(...result.events);
      try {
        this.emitEvents(result.events, lifecycleToken);
      } catch (cause: unknown) {
        this.#quarantinedBytes += bytes.byteLength - acceptedBytes;
        throw cause;
      }
      if (lifecycleToken !== this.#bindingToken || this.#state !== "active") {
        this.#quarantinedBytes += bytes.byteLength - acceptedBytes;
        break;
      }
      if (result.acceptedByteOffset === 0) break;
    }
    return Object.freeze({
      acceptedBytes,
      events: Object.freeze(events),
      outcome: "accepted" as const,
      reason: null,
      routeGeneration: this.#route.routeGeneration,
    });
  }

  /** Forward an output transaction through this session's caller-owned stream. */
  async send(output: SshRemoteSessionOutput): Promise<SessionOutputReceipt> {
    if (
      output.routeGeneration !== undefined &&
      output.routeGeneration !== this.#route.routeGeneration
    ) {
      throw this.error("SYTUI_SSH_ROUTE_STALE", output.routeGeneration);
    }
    const receipt = await this.#session.send({
      ...output,
      routeGeneration: this.#route.routeGeneration,
    });
    if (receipt.outcome === "failed") {
      const cause = receipt.writer.error ?? new Error("remote output write failed");
      const error = this.recordFailure("SYTUI_SSH_TRANSPORT_FAILURE", cause);
      await this.closeInternal("error", cause);
      throw error;
    }
    return receipt;
  }

  flushWriter(): Promise<WriterSnapshot> {
    return this.#session.flushWriter();
  }

  resize(
    columns: number,
    rows: number,
    options: Readonly<{ readonly atMs?: number; readonly routeGeneration?: string }> = {},
  ): Promise<SshResizeReceipt> {
    const dimensions = parseDimensions({ columns, rows });
    if (dimensions === null) {
      return Promise.reject(
        this.error("SYTUI_SSH_INVALID_STATE", `${columns}x${rows} is not a positive viewport`),
      );
    }
    const token = this.#bindingToken;
    const requestedGeneration = options.routeGeneration ?? this.#route.routeGeneration;
    if (requestedGeneration !== this.#route.routeGeneration) {
      return Promise.resolve(
        resizeReceipt(
          dimensions,
          [],
          "quarantined",
          "stale-generation",
          this.#route.routeGeneration,
        ),
      );
    }
    const previous = this.#resizeTail;
    const operation = previous.then(
      () => this.resizeExclusive(dimensions, requestedGeneration, token, options.atMs),
      () => this.resizeExclusive(dimensions, requestedGeneration, token, options.atMs),
    );
    this.#resizeTail = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  observeCapability(observation: CapabilityObservation): CapabilityObservationReceipt {
    return this.#capabilityView.observe(observation);
  }

  disconnect(
    reason: SshDisconnectReason = "explicit",
    cause: unknown = null,
  ): Promise<SshRemoteSessionCloseReport> {
    return this.closeInternal(reason, cause);
  }

  close(): Promise<SshRemoteSessionCloseReport> {
    return this.closeInternal("explicit", null);
  }

  whenClosed(): Promise<SshRemoteSessionCloseReport> {
    if (this.#closeOperation !== null) return this.#closeOperation;
    return new Promise<SshRemoteSessionCloseReport>((resolve) => {
      this.#closeWaiters.add(resolve);
    });
  }

  private resizeExclusive(
    dimensions: TerminalDimensions,
    requestedGeneration: string,
    token: number,
    atMs: number | undefined,
  ): Promise<SshResizeReceipt> {
    if (requestedGeneration !== this.#route.routeGeneration || token !== this.#bindingToken) {
      return Promise.resolve(
        resizeReceipt(
          dimensions,
          [],
          "quarantined",
          "stale-generation",
          this.#route.routeGeneration,
        ),
      );
    }
    if (this.#state === "closed" || this.#state === "closing") {
      return Promise.resolve(
        resizeReceipt(dimensions, [], "quarantined", "closed", this.#route.routeGeneration),
      );
    }
    if (this.#state !== "active") {
      return Promise.resolve(
        resizeReceipt(dimensions, [], "quarantined", "inactive", this.#route.routeGeneration),
      );
    }
    const events = this.#session.resize(dimensions.columns, dimensions.rows, atMs);
    this.#dimensions = dimensions;
    this.emitEvents(events);
    if (token !== this.#bindingToken || this.#state !== "active") {
      return Promise.resolve(
        resizeReceipt(
          dimensions,
          events,
          "quarantined",
          "stale-generation",
          this.#route.routeGeneration,
        ),
      );
    }
    const resize = this.#resize;
    if (resize === undefined) {
      return Promise.resolve(
        resizeReceipt(
          dimensions,
          events,
          "local-only",
          "resize-unavailable",
          this.#route.routeGeneration,
        ),
      );
    }
    const resizeAbortController = new AbortController();
    this.#resizeAbortControllers.add(resizeAbortController);
    const context: SshResizeContext = Object.freeze({
      routeId: this.#route.routeId,
      routeGeneration: this.#route.routeGeneration,
      signal: resizeAbortController.signal,
    });
    const operation = Promise.resolve().then(() =>
      resize.resize(dimensions.columns, dimensions.rows, context),
    );
    return rejectInteractionOnAbort(operation, context.signal, () =>
      this.error("SYTUI_SSH_CLOSED", "resize cancelled during shutdown"),
    )
      .then(
        () => {
          if (token !== this.#bindingToken || this.#state !== "active") {
            return resizeReceipt(
              dimensions,
              events,
              "quarantined",
              "stale-generation",
              this.#route.routeGeneration,
            );
          }
          return resizeReceipt(dimensions, events, "forwarded", null, this.#route.routeGeneration);
        },
        (cause: unknown) => {
          if (token !== this.#bindingToken || this.#state !== "active" || context.signal.aborted) {
            return resizeReceipt(
              dimensions,
              events,
              "quarantined",
              "stale-generation",
              this.#route.routeGeneration,
            );
          }
          const error = this.recordFailure("SYTUI_SSH_TRANSPORT_FAILURE", cause);
          void this.closeInternal("error", cause);
          throw error;
        },
      )
      .finally(() => {
        this.#resizeAbortControllers.delete(resizeAbortController);
      });
  }

  private writeStream(
    bytes: Uint8Array,
    offset: number,
  ): WriterWriteResult | Promise<WriterWriteResult> {
    if (this.#state === "closed" || this.#state === "closing") {
      throw this.error("SYTUI_SSH_CLOSED", this.#state);
    }
    if (this.#streamBackpressured) {
      return this.waitForStreamDrain().then(() => this.writeStream(bytes, offset));
    }
    return this.writeStreamNow(bytes, offset);
  }

  private writeStreamNow(
    bytes: Uint8Array,
    offset: number,
  ): WriterWriteResult | Promise<WriterWriteResult> {
    const remaining = bytes.byteLength - offset;
    if (offset < 0 || offset > bytes.byteLength) {
      throw this.error("SYTUI_SSH_TRANSPORT_FAILURE", `invalid write offset ${offset}`);
    }
    const chunk = bytes.slice(offset);
    const lifecycleToken = this.#bindingToken;
    let result: SshStreamWriteResult | PromiseLike<SshStreamWriteResult>;
    try {
      result = this.#stream.write(chunk);
    } catch (cause: unknown) {
      throw this.error("SYTUI_SSH_TRANSPORT_FAILURE", cause);
    }
    if (isPromiseLike(result)) {
      const operation = Promise.resolve(result).then((accepted) => {
        if (lifecycleToken !== this.#bindingToken || this.#state !== "active") {
          throw this.error("SYTUI_SSH_CLOSED", "stream write cancelled during shutdown");
        }
        const normalized = normalizeStreamWrite(accepted, remaining);
        if (
          !this.#writeAbortController.signal.aborted &&
          reportsStreamBackpressure(accepted, normalized)
        ) {
          this.#streamBackpressured = true;
        }
        return normalized;
      });
      return rejectInteractionOnAbort(operation, this.#writeAbortController.signal, () =>
        this.error("SYTUI_SSH_CLOSED", "stream write cancelled during shutdown"),
      );
    }
    if (lifecycleToken !== this.#bindingToken || this.#state !== "active") {
      throw this.error("SYTUI_SSH_CLOSED", "stream write cancelled during shutdown");
    }
    const normalized = normalizeStreamWrite(result, remaining);
    if (reportsStreamBackpressure(result, normalized)) this.#streamBackpressured = true;
    return normalized;
  }

  private waitForStreamDrain(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.#streamDrainWaiters.add({ resolve, reject });
    });
  }

  private releaseStreamDrain(cause?: unknown): void {
    this.#streamBackpressured = false;
    const waiters = [...this.#streamDrainWaiters];
    this.#streamDrainWaiters.clear();
    for (const waiter of waiters) {
      if (cause === undefined) waiter.resolve();
      else waiter.reject(cause);
    }
  }

  private attachStream(): void {
    if (this.#streamBindings !== null) return;
    const token = ++this.#bindingToken;
    const bindings: StreamBindings = {
      token,
      data: (...arguments_) => this.handleData(token, arguments_[0]),
      end: () => this.handleEnd(token),
      close: () => this.handleClose(token),
      error: (...arguments_) => this.handleError(token, arguments_[0]),
      drain: () => this.handleDrain(token),
    };
    const attached: {
      readonly event: "data" | "end" | "close" | "error" | "drain";
      readonly listener: SshStreamListener;
    }[] = [];
    try {
      for (const [event, listener] of [
        ["data", bindings.data],
        ["end", bindings.end],
        ["close", bindings.close],
        ["error", bindings.error],
        ["drain", bindings.drain],
      ] as const) {
        this.#stream.on(event, listener);
        attached.push({ event, listener });
      }
      this.#streamBindings = bindings;
    } catch (cause: unknown) {
      for (const { event, listener } of attached) {
        try {
          this.#stream.removeListener(event, listener);
        } catch {
          // Preserve the original attach failure; the caller still owns cleanup.
        }
      }
      throw this.error("SYTUI_SSH_INVALID_STREAM", cause);
    }
  }

  private detachStream(): Error[] {
    const bindings = this.#streamBindings;
    this.#streamBindings = null;
    this.invalidateBinding();
    if (bindings === null) return [];
    const errors: Error[] = [];
    for (const [event, listener] of [
      ["data", bindings.data],
      ["end", bindings.end],
      ["close", bindings.close],
      ["error", bindings.error],
      ["drain", bindings.drain],
    ] as const) {
      try {
        this.#stream.removeListener(event, listener);
      } catch (cause: unknown) {
        errors.push(this.error("SYTUI_SSH_TRANSPORT_FAILURE", cause));
      }
    }
    return errors;
  }

  private invalidateBinding(): void {
    this.#bindingToken += 1;
  }

  private handleData(token: number, value: unknown): void {
    if (token !== this.#bindingToken) {
      this.#quarantinedBytes += safeByteLength(value);
      return;
    }
    try {
      if (typeof value !== "string" && !(value instanceof Uint8Array)) {
        throw new SshRemoteSessionError(
          "SYTUI_SSH_INVALID_STREAM",
          "stream data was not bytes or text",
        );
      }
      const receipt = this.feedInput(value, { atMs: this.#clock.now() });
      if (receipt.outcome === "quarantined" && receipt.reason === "stale-generation") {
        this.#quarantinedBytes += safeByteLength(value);
      }
    } catch (cause: unknown) {
      this.recordFailure("SYTUI_SSH_TRANSPORT_FAILURE", cause);
      void this.closeInternal("error", cause);
    }
  }

  private handleEnd(token: number): void {
    if (token !== this.#bindingToken) return;
    try {
      if (this.#state === "active") this.emitEvents(this.#session.eof(this.#clock.now()));
    } catch (cause: unknown) {
      this.recordFailure("SYTUI_SSH_TRANSPORT_FAILURE", cause);
    }
    void this.closeInternal("end", null);
  }

  private handleClose(token: number): void {
    if (token !== this.#bindingToken) return;
    void this.closeInternal("close", null);
  }

  private handleError(token: number, cause: unknown): void {
    if (token !== this.#bindingToken) return;
    this.recordFailure("SYTUI_SSH_TRANSPORT_FAILURE", cause);
    void this.closeInternal("error", cause);
  }

  private handleDrain(token: number): void {
    if (token !== this.#bindingToken) return;
    this.releaseStreamDrain();
    if (this.#state !== "active") return;
    if (this.#session.writer.snapshot.state !== "backpressure") return;
    try {
      this.#session.writer.resume();
    } catch (cause: unknown) {
      this.recordFailure("SYTUI_SSH_TRANSPORT_FAILURE", cause);
      void this.closeInternal("error", cause);
    }
  }

  private emitEvents(
    events: readonly InputParserEvent[],
    lifecycleToken = this.#bindingToken,
  ): void {
    if (events.length === 0) return;
    for (const event of events) {
      if (lifecycleToken !== this.#bindingToken || this.#state !== "active") return;
      try {
        this.#onEvent?.(event);
        if (lifecycleToken !== this.#bindingToken || this.#state !== "active") return;
        for (const listener of this.#subscribers) {
          if (lifecycleToken !== this.#bindingToken || this.#state !== "active") return;
          listener(event);
        }
      } catch (cause: unknown) {
        const error = this.recordFailure("SYTUI_SSH_CALLBACK_FAILURE", cause);
        void this.closeInternal("error", cause);
        throw error;
      }
    }
  }

  private closeInternal(
    reason: SshDisconnectReason,
    cause: unknown,
  ): Promise<SshRemoteSessionCloseReport> {
    if (this.#closeOperation !== null) return this.#closeOperation;
    this.#disconnectReason = reason;
    this.#disconnectCause = cause;
    this.#state = "closing";
    this.invalidateBinding();
    this.#writeAbortController.abort();
    this.abortResizeOperations();
    this.#resizeTail = Promise.resolve();
    this.releaseStreamDrain(this.error("SYTUI_SSH_CLOSED", this.#state));
    const detachErrors = this.detachStream();
    const operation = Promise.resolve().then(async () => {
      const errors: Error[] = [...detachErrors];
      let terminal: SessionCloseReport;
      try {
        terminal = await this.#session.close();
      } catch (closeCause: unknown) {
        const error = this.recordFailure("SYTUI_SSH_TRANSPORT_FAILURE", closeCause);
        errors.push(error);
        terminal = {
          state: "closed",
          modeReport: Object.freeze({ restored: [], errors: [] }),
          writer: this.#session.writer.snapshot,
          errors: Object.freeze([]),
        };
      }
      errors.push(...terminal.errors);
      this.#state = "closed";
      retireLease(this.#streamLease, this.#owner, errors);
      releaseLease(this.#capabilitiesLease, this.#owner, errors);
      retireLease(this.#modesLease, this.#owner, errors);
      releaseLease(this.#parserLease, this.#owner, errors);
      const report = Object.freeze({
        state: "closed" as const,
        reason: this.#disconnectReason ?? reason,
        route: this.#route,
        terminal,
        modeReport: terminal.modeReport,
        writer: terminal.writer,
        errors: Object.freeze(errors),
      });
      for (const resolve of this.#closeWaiters) resolve(report);
      this.#closeWaiters.clear();
      notifySshDisconnect(
        this.#onDisconnect,
        sshRouteIdentity(this.#route),
        this.#disconnectReason ?? reason,
        this.#disconnectCause,
        (callbackCause) => {
          this.#failure ??= this.error("SYTUI_SSH_CALLBACK_FAILURE", callbackCause);
        },
      );
      return report;
    });
    this.#closeOperation = operation;
    return operation;
  }

  private recordFailure(code: SshRemoteSessionErrorCode, cause: unknown): SshRemoteSessionError {
    const error = cause instanceof SshRemoteSessionError ? cause : this.error(code, cause);
    this.#failure ??= error;
    this.#state = this.#state === "new" || this.#state === "opening" ? "failed" : this.#state;
    return error;
  }

  private abortResizeOperations(): void {
    for (const controller of this.#resizeAbortControllers) controller.abort();
    this.#resizeAbortControllers.clear();
  }

  private error(code: SshRemoteSessionErrorCode, received: unknown): SshRemoteSessionError {
    return new SshRemoteSessionError(code, describeCause(received));
  }
}

export function createSshRemoteSession(options: SshRemoteSessionOptions): SshRemoteSession {
  return new SshRemoteSession(options);
}

export const createRemoteTerminalSession = createSshRemoteSession;
export const RemoteTerminalSession = SshRemoteSession;
