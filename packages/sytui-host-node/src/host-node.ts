import { validateContractValue, type TerminalTransaction } from "@sytui/spec";

import type { CapabilityLedger } from "./capability.ts";
import type { InputParserEvent } from "./index.ts";
import { NodeHostReader } from "./host-node-read.ts";
import type {
  PlatformAdapter,
  PlatformAdapterAccepted,
  PlatformRouteConfiguration,
} from "./platform-adapter.ts";
import { type ProbeBroker, type ProbeBrokerSnapshot } from "./probe.ts";
import {
  type SessionCloseReport,
  type SessionOutputReceipt,
  type TerminalSession,
  type TerminalSessionSnapshot,
} from "./session.ts";
import {
  NodeTerminalHostError,
  type NodeHostCloseReport,
  type NodeHostReadReceipt,
  type NodeHostTeardownIssue,
  type NodeHostTeardownScheduler,
  type NodeHostTeardownStage,
  type NodeHostTeardownStep,
  type NodeHostTeardownTimer,
  type NodeHostWriteReceipt,
  type NodeHostClock,
  type NodeTerminalHandle,
  type NodeTerminalHandleCloseResult,
  type NodeTerminalHandleOpenResult,
  type NodeTerminalHostOptions,
  type NodeTerminalHostSnapshot,
  type NodeTerminalHostState,
  type NodeTerminalNativeInputIngress,
} from "./host-node-contracts.ts";
import {
  decodeBase64,
  hostRouteIsCurrent,
  parseProbeBrokerSnapshot,
  requireHandleCloseResult,
  requireHandleOpenResult,
  requireSessionCloseReport,
  requireTeardownTimer,
  sameCapabilitySnapshot,
  sameRouteEvidence,
  toHostError,
  validateTeardownTimeout,
} from "./host-node-validation.ts";
import {
  closeOutcome,
  lateResultIssues,
  observeOperation,
  openValidationError,
  probeCloseIssues,
  recordRejectedOrTimedOut,
  recordHandleStep,
  sessionCloseIssues,
  stepOutcome,
  teardownIssue,
  type BoundedOperation,
  type ObservedOperation,
  type TeardownDeadline,
} from "./host-node-teardown.ts";
import { SYNCHRONIZED_OUTPUT_DISABLE_BYTES } from "./writer.ts";
import {
  NativeOutputBarrierQueue,
  type NativeOutputCorrelation,
  type NativeOutputWatermarkInput,
  normalizeNativeOutputWatermark,
  nativeOutputCloseError,
} from "./native-output.ts";
import { NativeOutputCorrelationRegistry } from "./native-output-correlation.ts";
import { nativeOutputWrite, nativeSuppressedWrite } from "./native-output-host.ts";

export type {
  NativeOutputCorrelation,
  NativeOutputWatermark,
  NativeOutputWatermarkInput,
} from "./native-output.ts";

export type {
  NodeHostClock,
  NodeHostCloseReport,
  NodeHostReadReceipt,
  NodeHostTeardownIssue,
  NodeHostTeardownScheduler,
  NodeHostTeardownStage,
  NodeHostTeardownStep,
  NodeHostTeardownTimer,
  NodeHostWriteReceipt,
  NodeTerminalHandle,
  NodeTerminalHandleCloseResult,
  NodeTerminalHandleOpenResult,
  NodeTerminalNativeInputIngress,
  NodeTerminalNativeInputResult,
  NodeTerminalHandleReadResult,
  NodeTerminalHostErrorCode,
  NodeTerminalHostOptions,
  NodeTerminalHostSnapshot,
  NodeTerminalHostState,
} from "./host-node-contracts.ts";
export { NodeTerminalHostError } from "./host-node-contracts.ts";

export class NodeTerminalHost {
  readonly #adapter: PlatformAdapter;
  readonly #capabilities: CapabilityLedger;
  readonly #clock: NodeHostClock;
  readonly #handle: NodeTerminalHandle;
  readonly #probes: ProbeBroker;
  readonly #route: PlatformRouteConfiguration;
  readonly #session: TerminalSession;
  readonly #teardownScheduler: NodeHostTeardownScheduler;
  readonly #teardownTimeoutMs: number;
  readonly #lateTeardownIssues: NodeHostTeardownIssue[] = [];
  #accepted: PlatformAdapterAccepted | null = null;
  #closeOperation: Promise<NodeHostCloseReport> | null = null;
  #handleCloseOperation: Promise<NodeTerminalHandleCloseResult> | null = null;
  #handleOpenAttempt: Promise<ObservedOperation<NodeTerminalHandleOpenResult>> | null = null;
  #handleOwnershipAttempted = false;
  #lastClockValue: number | null = null;
  readonly #reader: NodeHostReader;
  readonly #openCancellation: Promise<void>;
  #openCancellationResolve: (() => void) | null = null;
  #openOperation: Promise<NodeTerminalHostSnapshot> | null = null;
  readonly #readCancellation: Promise<void>;
  #readCancellationResolve: (() => void) | null = null;
  #readTail: Promise<void> = Promise.resolve();
  #nativeInputIngress: NodeTerminalNativeInputIngress | null = null;
  #sessionCloseOperation: Promise<SessionCloseReport> | null = null;
  #sessionOpenAttempt: Promise<ObservedOperation<TerminalSessionSnapshot>> | null = null;
  #state: NodeTerminalHostState = "new";
  #writeTail: Promise<void> = Promise.resolve();
  #nativeOutputSequence = 0;
  #nativeOutputAuthoritative = false;
  #nativeOutputAuthorityStarter: (() => void | Promise<void>) | null = null;
  #nativeOutputAuthorityRequested = false;
  #nativeInputIngressToken: object | null = null;
  readonly #nativeOutputCorrelations = new NativeOutputCorrelationRegistry();
  readonly #nativeOutputBarriers = new NativeOutputBarrierQueue();

  constructor(options: NodeTerminalHostOptions) {
    this.#adapter = options.adapter;
    this.#capabilities = options.capabilities;
    this.#clock = options.clock;
    this.#handle = options.handle;
    this.#probes = options.probes;
    this.#route = options.route;
    this.#session = options.session;
    this.#teardownScheduler = options.teardown.scheduler;
    this.#teardownTimeoutMs = validateTeardownTimeout(options.teardown.timeoutMs);
    this.#openCancellation = new Promise<void>((resolve) => {
      this.#openCancellationResolve = resolve;
    });
    this.#readCancellation = new Promise<void>((resolve) => {
      this.#readCancellationResolve = resolve;
    });
    this.#reader = new NodeHostReader({
      handle: this.#handle,
      session: this.#session,
      scheduler: this.#teardownScheduler,
      teardownTimeoutMs: this.#teardownTimeoutMs,
      readCancellation: this.#readCancellation,
      readClock: () => this.readClock(),
      state: () => this.#state,
      onLateIssue: (issue) => {
        this.#lateTeardownIssues.push(issue);
      },
    });
  }

  get snapshot(): NodeTerminalHostSnapshot {
    return Object.freeze({
      acceptedRoute: this.#accepted,
      capabilities: this.#capabilities.snapshot,
      lateTeardownIssues: Object.freeze([...this.#lateTeardownIssues]),
      probes: this.#probes.snapshot,
      session: this.#session.snapshot,
      state: this.#state,
    });
  }

  open(): Promise<NodeTerminalHostSnapshot> {
    if (this.#state === "active") return Promise.resolve(this.snapshot);
    if (this.#state === "opening" && this.#openOperation !== null) return this.#openOperation;
    if (this.#state !== "new") {
      return Promise.reject(
        new NodeTerminalHostError(
          "SYTUI_HOST_INVALID_STATE",
          "a new or active host",
          this.#state,
          "create a new host after closing or resolving the failed route",
        ),
      );
    }
    let accepted: PlatformAdapterAccepted;
    try {
      accepted = this.validateBeforeOpen();
    } catch (cause: unknown) {
      return Promise.reject(openValidationError(cause));
    }
    this.#accepted = accepted;
    this.#state = "opening";
    const operation = Promise.resolve().then(() => this.finishOpen(accepted));
    this.#openOperation = operation;
    return operation;
  }

  async read(): Promise<NodeHostReadReceipt> {
    this.assertActive();
    const operation = this.#readTail.then(() => this.#reader.read());
    this.#readTail = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  /**
   * Route physical terminal bytes through the native session. The returned
   * release function prevents a disposed facade from receiving late reads.
   */
  attachNativeInputIngress(ingress: NodeTerminalNativeInputIngress): () => void {
    if (this.#state !== "new" && this.#state !== "opening" && this.#state !== "active") {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_INVALID_STATE",
        "a host before terminal teardown",
        this.#state,
        "attach native input before closing the terminal host",
      );
    }
    if (this.#nativeInputIngress !== null) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_INVALID_STATE",
        "a host without another native input ingress",
        "native input ingress is already attached",
        "release the existing native input ingress before attaching another",
      );
    }
    this.#nativeInputIngress = ingress;
    const token = Object.freeze({});
    this.#nativeInputIngressToken = token;
    this.#reader.attachNativeInputIngress(ingress, token);
    let active = true;
    return (): void => {
      if (!active) return;
      active = false;
      if (this.#nativeInputIngress === ingress && this.#nativeInputIngressToken === token) {
        this.#nativeInputIngress = null;
        this.#nativeInputIngressToken = null;
        this.#reader.attachNativeInputIngress(null, token);
      }
    };
  }

  stopNativeInputAdmissions = (): Promise<void> => this.#reader.stopNativeInputAdmissions();

  /** Enable barriers for renders submitted after native startup has drained. */
  markNativeOutputReady = (): void => this.#nativeOutputBarriers.markReady();

  /** Defer native render barriers until the public bridge has started. */
  deferNativeOutputBarriers = (): void => this.#nativeOutputBarriers.deferUntilReady();

  /** Stage the public frame/root witness before its native transaction is admitted. */
  stageNativeOutputCorrelation = this.#nativeOutputCorrelations.stage;

  cancelNativeOutputCorrelation = (correlation: NativeOutputCorrelation): void => {
    this.#nativeOutputCorrelations.cancel(correlation);
    this.#nativeOutputBarriers.cancel(correlation.frame, correlation.rootEpoch);
  };

  /** Bind the applied native witness to a staged public output barrier. */
  bindNativeOutputCorrelation = (watermark: NativeOutputWatermarkInput): void => {
    this.#nativeOutputBarriers.bind(watermark);
  };

  /** Acknowledge an applied native commit after its output record has drained. */
  acknowledgeNativeOutput = (watermark?: NativeOutputWatermarkInput): void => {
    if (watermark === undefined) return;
    const normalized = normalizeNativeOutputWatermark(watermark);
    const stagedRootEpoch = this.#nativeOutputCorrelations.peek(normalized.frame);
    if (stagedRootEpoch === normalized.rootEpoch) {
      // Native-only commits do not reserve a suppressed TypeScript barrier;
      // their staged witness is the settlement record. Avoid counting the
      // output callback twice when its physical bytes already completed the
      // queue's watermark.
      this.#nativeOutputCorrelations.consume(normalized.frame);
      return;
    }
    this.#nativeOutputBarriers.complete(normalized);
  };

  /** Enable native frame output as the sole physical writer before opening. */
  enableNativeOutputAuthority(): void {
    if (this.#state !== "new") {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_INVALID_STATE",
        "a new host before native output authority is enabled",
        this.#state,
        "enable native output authority before opening the terminal host",
      );
    }
    this.#nativeOutputAuthoritative = true;
  }

  /** Attach the bridge that can admit native output for native-only renders. */
  attachNativeOutputAuthority(starter: () => void | Promise<void>): () => void {
    if (this.#state !== "new") {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_INVALID_STATE",
        "a new host before native output authority is attached",
        this.#state,
        "attach native output authority before opening the terminal host",
      );
    }
    if (!this.#nativeOutputAuthoritative) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_INVALID_STATE",
        "a host with native output authority enabled",
        "native output authority is not enabled",
        "enable native output authority before attaching its native bridge",
      );
    }
    if (this.#nativeOutputAuthorityStarter !== null) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_INVALID_STATE",
        "a host without another native output authority",
        "native output authority is already attached",
        "release the existing native output authority before attaching another",
      );
    }
    this.#nativeOutputAuthorityStarter = starter;
    let active = true;
    return (): void => {
      if (!active) return;
      active = false;
      if (this.#nativeOutputAuthorityStarter === starter) {
        this.#nativeOutputAuthorityStarter = null;
      }
    };
  }

  /** Whether a native bridge is attached to admit and acknowledge native frames. */
  get nativeOutputAuthorityAttached(): boolean {
    return this.#nativeOutputAuthoritative && this.#nativeOutputAuthorityStarter !== null;
  }

  /** Reject native-only renders when their bridge reports a later failure. */
  rejectNativeOutputAuthority = (cause: unknown): void => {
    this.#nativeOutputBarriers.rejectAll(cause);
  };

  resize(columns: number, rows: number): readonly InputParserEvent[] {
    this.assertActive();
    if (this.#reader.nativeInputIngress !== null) {
      const result = this.#reader.resizeNativeInput(columns, rows);
      if (result instanceof Promise) {
        void result.catch((cause: unknown) => {
          this.#lateTeardownIssues.push(
            teardownIssue("session", "failed", toHostError("resize native terminal input", cause)),
          );
        });
      }
      return [];
    }
    return this.#session.resize(columns, rows, this.readClock());
  }

  async write(transaction: TerminalTransaction): Promise<NodeHostWriteReceipt> {
    this.assertActive();
    const operation = this.#writeTail.then(() =>
      this.#nativeOutputAuthoritative
        ? this.finishNativeSuppressedWrite(transaction)
        : this.finishWrite(transaction),
    );
    this.#writeTail = operation.then(
      () => undefined,
      () => undefined,
    );
    if (!this.#nativeOutputAuthoritative) return operation;
    return operation.then((receipt) =>
      this.#nativeOutputBarriers.wait(transaction.transactionId).then(() => receipt),
    );
  }

  /** Admit a native-only render and wait for its applied output acknowledgement. */
  async writeNativeOnly(transaction: TerminalTransaction): Promise<NodeHostWriteReceipt> {
    this.assertActive();
    if (!this.nativeOutputAuthorityAttached) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_TRANSACTION_INVALID",
        "an attached native output authority",
        "native-only render has no attached native output authority",
        "attach a native output bridge before writing a native-only render",
      );
    }
    const operation = this.#writeTail.then(() =>
      this.finishNativeSuppressedWrite(transaction, true),
    );
    this.#writeTail = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation.then((receipt) =>
      this.#nativeOutputBarriers.wait(transaction.transactionId).then(() => receipt),
    );
  }

  /** Serialize bytes produced by the native frame writer through this host's sole terminal writer. */
  async writeNativeOutput(
    bytes: Uint8Array,
    watermark?: NativeOutputWatermarkInput,
  ): Promise<NodeHostWriteReceipt> {
    this.assertActive();
    if (this.#nativeOutputAuthoritative && watermark === undefined) {
      const error = new NodeTerminalHostError(
        "SYTUI_HOST_TRANSACTION_INVALID",
        "native output with an applied frame and root epoch watermark",
        "native output was submitted without its frame/root receipt",
        "drain a commit-framed native output record and forward its complete watermark",
      );
      this.#nativeOutputBarriers.rejectAll(error);
      throw error;
    }
    const operation = this.#writeTail.then(() =>
      this.finishNativeOutput(new Uint8Array(bytes), watermark),
    );
    this.#writeTail = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  close(): Promise<NodeHostCloseReport> {
    if (this.#closeOperation !== null) return this.#closeOperation;
    this.#state = "closing";
    const cancelOpen = this.#openCancellationResolve;
    this.#openCancellationResolve = null;
    if (cancelOpen !== null) cancelOpen();
    const cancelReads = this.#readCancellationResolve;
    this.#readCancellationResolve = null;
    if (cancelReads !== null) cancelReads();
    this.#nativeOutputBarriers.rejectAll(nativeOutputCloseError());
    this.#reader.beginClose();
    const operation = Promise.resolve().then(() => this.finishClose());
    this.#closeOperation = operation;
    return operation;
  }

  private async finishOpen(accepted: PlatformAdapterAccepted): Promise<NodeTerminalHostSnapshot> {
    try {
      if (this.#state !== "opening") {
        throw new NodeTerminalHostError(
          "SYTUI_HOST_OPEN_FAILURE",
          "an opening host that has not begun teardown",
          this.#state,
          "await close and create a fresh terminal host",
        );
      }
      this.#handleOwnershipAttempted = true;
      const handleAttempt = observeOperation(() => this.#handle.open(accepted.open)).then(
        (result) => {
          if (result.kind === "rejected") return result;
          try {
            return Object.freeze({
              kind: "fulfilled" as const,
              value: requireHandleOpenResult(result.value),
            });
          } catch (cause: unknown) {
            return Object.freeze({ kind: "rejected" as const, cause });
          }
        },
      );
      this.#handleOpenAttempt = handleAttempt;
      const handleResult = await this.waitForOpenAttempt(handleAttempt);
      if (handleResult.kind === "rejected") throw handleResult.cause;
      const opened = handleResult.value;
      if (opened.outcome !== "opened") {
        throw new NodeTerminalHostError(
          "SYTUI_HOST_HANDLE_REFUSED",
          "an opened injected terminal handle",
          opened.reason,
          "correct the route configuration or inject an available terminal handle",
        );
      }
      if (this.#state !== "opening") {
        throw new NodeTerminalHostError(
          "SYTUI_HOST_OPEN_FAILURE",
          "an opening host that has not begun teardown",
          this.#state,
          "await close and create a fresh terminal host",
        );
      }
      const sessionAttempt = observeOperation(() => this.#session.open());
      this.#sessionOpenAttempt = sessionAttempt;
      const sessionResult = await this.waitForOpenAttempt(sessionAttempt);
      if (sessionResult.kind === "rejected") throw sessionResult.cause;
      if (this.#state !== "opening") {
        throw new NodeTerminalHostError(
          "SYTUI_HOST_OPEN_FAILURE",
          "an opening host that has not begun teardown",
          this.#state,
          "await close and create a fresh terminal host",
        );
      }
      this.#state = "active";
      return this.snapshot;
    } catch (cause: unknown) {
      const error = toHostError("open host", cause, "SYTUI_HOST_OPEN_FAILURE");
      if (this.#state === "opening") this.#state = "failed";
      await this.close();
      throw error;
    }
  }

  private async waitForOpenAttempt<Value>(
    attempt: Promise<ObservedOperation<Value>>,
  ): Promise<ObservedOperation<Value>> {
    const result = await Promise.race([
      attempt.then((value) => Object.freeze({ kind: "attempt" as const, value })),
      this.#openCancellation.then(() => Object.freeze({ kind: "cancelled" as const })),
    ]);
    if (result.kind === "cancelled") {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_OPEN_FAILURE",
        "an opening host that has not begun teardown",
        "host close invalidated the pending open",
        "await close and create a fresh terminal host",
      );
    }
    return result.value;
  }

  private async finishWrite(transaction: TerminalTransaction): Promise<NodeHostWriteReceipt> {
    this.assertActive();
    this.assertTransaction(transaction);
    let session: SessionOutputReceipt;
    try {
      const bytes = decodeBase64(transaction.encodedBase64);
      const synchronizedOutput = transaction.operations.some(
        (operation) =>
          operation.kind === "feature" && operation.feature === "sync-output" && operation.enabled,
      );
      session = await this.#session.send({
        transactionId: transaction.transactionId,
        targetFrameId: transaction.targetFrameId,
        bytes,
        routeGeneration: transaction.routeEvidence.routeGeneration,
        completeFrame: transaction.baselineFrameId === null,
        ...(synchronizedOutput
          ? { recoveryBytes: Uint8Array.from(SYNCHRONIZED_OUTPUT_DISABLE_BYTES) }
          : {}),
      });
    } catch (cause: unknown) {
      throw toHostError("write terminal transaction", cause);
    }
    if (session.outcome !== "completed") {
      return Object.freeze({ probeError: null, probeReadiness: "not-requested", session });
    }
    if (this.#state !== "active") {
      return Object.freeze({ probeError: null, probeReadiness: "not-requested", session });
    }
    try {
      const readiness = this.#probes.markFirstUsableFrame(
        transaction.routeEvidence.routeGeneration,
      );
      return Object.freeze({ probeError: null, probeReadiness: readiness, session });
    } catch (cause: unknown) {
      return Object.freeze({
        probeError: toHostError("mark first usable frame", cause),
        probeReadiness: "failed",
        session,
      });
    }
  }

  private finishNativeSuppressedWrite(
    transaction: TerminalTransaction,
    waitForOutput = false,
  ): Promise<NodeHostWriteReceipt> {
    this.assertActive();
    this.assertTransaction(transaction, true);
    const receipt = nativeSuppressedWrite(
      transaction,
      this.#session,
      this.#nativeOutputCorrelations,
      this.#nativeOutputBarriers,
      waitForOutput,
    );
    if (waitForOutput) this.requestNativeOutputAuthority();
    return receipt;
  }

  private requestNativeOutputAuthority(): void {
    if (this.#nativeOutputAuthorityStarter === null || this.#nativeOutputAuthorityRequested) return;
    this.#nativeOutputAuthorityRequested = true;
    try {
      const operation = this.#nativeOutputAuthorityStarter();
      if (operation !== undefined) {
        void operation.catch((cause: unknown) => this.#nativeOutputBarriers.rejectAll(cause));
      }
    } catch (cause: unknown) {
      this.#nativeOutputBarriers.rejectAll(cause);
      throw cause;
    }
  }

  private async finishNativeOutput(
    bytes: Uint8Array,
    watermark?: NativeOutputWatermarkInput,
  ): Promise<NodeHostWriteReceipt> {
    this.assertActive();
    const sequence = ++this.#nativeOutputSequence;
    return nativeOutputWrite(
      bytes,
      watermark,
      this.#session,
      sequence,
      (nextSequence) => {
        this.#nativeOutputSequence = nextSequence;
      },
      this.#nativeOutputBarriers,
    );
  }

  private async finishClose(): Promise<NodeHostCloseReport> {
    const steps: NodeHostTeardownStep[] = [];
    const issues: NodeHostTeardownIssue[] = [];
    const startedAtMs = this.tryReadClock(issues);
    const deadline = this.createTeardownDeadline();

    const probes = await this.runBounded("probes", () => this.#probes.close(), deadline);
    this.recordProbeStep(probes, steps, issues);

    const session = await this.runBounded("session", () => this.closeSession(), deadline);
    this.recordSessionStep(session, steps, issues);

    const accepted = this.#accepted;
    if (this.#handleOwnershipAttempted && accepted !== null) {
      const handle = await this.runBounded("handle", () => this.closeHandle(accepted), deadline);
      recordHandleStep(
        handle,
        steps,
        issues,
        this.#reader.activeHandleRead !== null,
        this.#teardownTimeoutMs,
      );
    } else {
      steps.push(Object.freeze({ stage: "handle", outcome: "skipped" }));
    }

    const cancellationError = deadline.cancel();
    if (cancellationError !== null) {
      issues.push(teardownIssue("session", "failed", cancellationError));
    }
    this.#state = "closed";
    const finishedAtMs = this.tryReadClock(issues);
    return Object.freeze({
      startedAtMs,
      finishedAtMs,
      steps: Object.freeze(steps),
      issues: Object.freeze(issues),
      outcome: closeOutcome(issues),
    });
  }

  private closeHandle(accepted: PlatformAdapterAccepted): Promise<NodeTerminalHandleCloseResult> {
    if (this.#handleCloseOperation !== null) return this.#handleCloseOperation;
    const operation = Promise.resolve().then(async () => {
      const openAttempt = this.#handleOpenAttempt;
      if (openAttempt !== null) await openAttempt;
      const result: unknown = await this.#handle.close(accepted.teardown);
      return requireHandleCloseResult(result);
    });
    this.#handleCloseOperation = operation;
    return operation;
  }

  private closeSession(): Promise<SessionCloseReport> {
    if (this.#sessionCloseOperation !== null) return this.#sessionCloseOperation;
    const operation = Promise.resolve().then(async () => {
      await this.#reader.whenNativeInputSettled();
      await this.#writeTail;
      const openAttempt = this.#sessionOpenAttempt;
      if (openAttempt !== null) await openAttempt;
      const result: unknown = await this.#session.close();
      return requireSessionCloseReport(result);
    });
    this.#sessionCloseOperation = operation;
    return operation;
  }

  private validateBeforeOpen(): PlatformAdapterAccepted {
    const validated = this.#adapter.validate(this.#route);
    if (validated.outcome === "refused") throw validated.error;
    const accepted = validated.value;
    const session = this.#session.snapshot;
    const capabilities = this.#capabilities.snapshot;
    const probes = this.#probes.snapshot;
    if (
      accepted.kind !== this.#adapter.kind ||
      accepted.kind !== this.#route.kind ||
      session.routeGeneration !== accepted.route.routeGeneration ||
      capabilities.route !== accepted.route.routeId ||
      capabilities.routeGeneration !== accepted.route.routeGeneration ||
      probes.route !== accepted.route.routeId ||
      probes.routeGeneration !== accepted.route.routeGeneration
    ) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_ROUTE_MISMATCH",
        "matching session, capability, probe, and platform route values",
        "one or more host primitives target a different route",
        "construct every host primitive with the declared route ID and generation",
      );
    }
    return accepted;
  }

  private assertActive(): void {
    if (this.#state !== "active") {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_INVALID_STATE",
        "an active terminal host",
        this.#state,
        "open the host before terminal I/O or create a fresh route after close",
      );
    }
  }

  private assertTransaction(transaction: TerminalTransaction, allowBaselineMismatch = false): void {
    const validation = validateContractValue("TerminalTransaction", transaction);
    if (
      !validation.ok ||
      transaction.outcome !== "pending" ||
      transaction.writerState !== "idle" ||
      transaction.acceptedByteOffset !== 0 ||
      transaction.recoveryState !== "none"
    ) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_TRANSACTION_INVALID",
        "a fresh pending idle terminal transaction with no accepted bytes",
        "an invalid, active, or already-settled terminal transaction",
        "encode a fresh terminal transaction before writing it",
      );
    }
    const accepted = this.#accepted;
    const capabilities = this.#capabilities.snapshot;
    const session = this.#session.snapshot;
    const probes = this.#probes.snapshot;
    if (accepted === null || !hostRouteIsCurrent(accepted, session, capabilities, probes)) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_ROUTE_MISMATCH",
        "matching current session, capability, probe, and platform route values",
        "one or more host primitives changed route",
        "close the stale route and construct a new host from current route evidence",
      );
    }
    if (!sameRouteEvidence(transaction.routeEvidence, accepted.route)) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_ROUTE_MISMATCH",
        "the complete current platform route evidence",
        "stale or incomplete terminal transaction route evidence",
        "re-encode after the route or capability generation changes",
      );
    }
    if (!sameCapabilitySnapshot(transaction.capabilitySnapshot, capabilities.capabilities)) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_TRANSACTION_INVALID",
        "the complete current capability evidence snapshot",
        "stale or incomplete capability evidence",
        "re-encode after capability evidence changes",
      );
    }
    if (transaction.modeEpoch !== session.mode.epoch) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_TRANSACTION_INVALID",
        "the current terminal mode epoch",
        "a stale terminal mode epoch",
        "re-encode after terminal mode leases change",
      );
    }
    if (
      !allowBaselineMismatch &&
      ((session.recoveryState === "full-frame-required" && transaction.baselineFrameId !== null) ||
        (transaction.baselineFrameId !== null &&
          transaction.baselineFrameId !== session.baselineFrameId))
    ) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_TRANSACTION_INVALID",
        "a full frame or the current writer-accepted baseline",
        "a stale terminal transaction baseline",
        "rebuild from the current writer-accepted frame or submit a complete frame",
      );
    }
  }

  private async runBounded<Value>(
    stage: NodeHostTeardownStage,
    action: () => Value | Promise<Value>,
    deadline: TeardownDeadline,
  ): Promise<BoundedOperation<Value>> {
    const operation = observeOperation(action);
    const result = await Promise.race([operation, deadline.result]);
    if (result.kind === "fulfilled" || result.kind === "rejected") return result;
    this.trackLateOperation(stage, operation);
    if (result.kind === "deadline-failed") {
      return Object.freeze({ kind: "rejected", cause: result.cause });
    }
    return Object.freeze({ kind: "timed-out" });
  }

  private recordProbeStep(
    result: BoundedOperation<ProbeBrokerSnapshot>,
    steps: NodeHostTeardownStep[],
    issues: NodeHostTeardownIssue[],
  ): void {
    if (result.kind === "fulfilled") {
      const snapshot = parseProbeBrokerSnapshot(result.value);
      if (snapshot instanceof NodeTerminalHostError) {
        steps.push(Object.freeze({ stage: "probes", outcome: "failed" }));
        issues.push(teardownIssue("probes", "failed", snapshot));
        return;
      }
      const probeIssues = probeCloseIssues(snapshot, false);
      if (probeIssues.length === 0) {
        steps.push(Object.freeze({ stage: "probes", outcome: "completed" }));
        return;
      }
      const outcome = stepOutcome(probeIssues);
      steps.push(Object.freeze({ stage: "probes", outcome }));
      issues.push(...probeIssues);
      return;
    }
    recordRejectedOrTimedOut("probes", result, steps, issues, this.#teardownTimeoutMs);
  }

  private recordSessionStep(
    result: BoundedOperation<SessionCloseReport>,
    steps: NodeHostTeardownStep[],
    issues: NodeHostTeardownIssue[],
  ): void {
    if (result.kind === "fulfilled") {
      const sessionIssues = sessionCloseIssues(result.value, false);
      const outcome = stepOutcome(sessionIssues);
      steps.push(Object.freeze({ stage: "session", outcome }));
      issues.push(...sessionIssues);
      return;
    }
    recordRejectedOrTimedOut("session", result, steps, issues, this.#teardownTimeoutMs);
  }

  private createTeardownDeadline(): TeardownDeadline {
    let timer: NodeHostTeardownTimer;
    try {
      const candidate: unknown = this.#teardownScheduler.schedule(this.#teardownTimeoutMs);
      timer = requireTeardownTimer(candidate);
    } catch (cause: unknown) {
      const error = toHostError("schedule teardown deadline", cause, "SYTUI_HOST_TEARDOWN_FAILURE");
      return Object.freeze({
        result: Promise.resolve(Object.freeze({ kind: "deadline-failed" as const, cause: error })),
        cancel: () => null,
      });
    }
    const result = observeOperation(() => timer.expired).then((observed) =>
      observed.kind === "fulfilled"
        ? Object.freeze({ kind: "deadline-expired" as const })
        : Object.freeze({ kind: "deadline-failed" as const, cause: observed.cause }),
    );
    return Object.freeze({
      result,
      cancel: () => {
        try {
          timer.cancel();
          return null;
        } catch (cause: unknown) {
          return toHostError("cancel teardown deadline", cause, "SYTUI_HOST_TEARDOWN_FAILURE");
        }
      },
    });
  }

  private tryReadClock(issues: NodeHostTeardownIssue[]): number | null {
    try {
      return this.readClock();
    } catch (cause: unknown) {
      issues.push(
        teardownIssue(
          "session",
          "failed",
          toHostError("read teardown clock", cause, "SYTUI_HOST_CLOCK_INVALID"),
        ),
      );
      return null;
    }
  }

  private readClock(): number {
    const value = this.#clock.now();
    if (
      !Number.isFinite(value) ||
      value < 0 ||
      (this.#lastClockValue !== null && value < this.#lastClockValue)
    ) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_CLOCK_INVALID",
        "a finite non-negative injected monotonic clock value",
        `${value}`,
        "inject a finite monotonic clock",
      );
    }
    this.#lastClockValue = value;
    return value;
  }

  private trackLateOperation<Value>(
    stage: NodeHostTeardownStage,
    operation: Promise<ObservedOperation<Value>>,
  ): void {
    void operation.then((result) => {
      if (result.kind === "rejected") {
        this.#lateTeardownIssues.push(
          teardownIssue(
            stage,
            "failed",
            toHostError(`${stage} teardown`, result.cause, "SYTUI_HOST_TEARDOWN_FAILURE"),
          ),
        );
        return undefined;
      }
      return this.#lateTeardownIssues.push(...lateResultIssues(stage, result.value));
    });
  }
}
