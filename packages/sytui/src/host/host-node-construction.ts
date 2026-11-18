import type { CapabilityLedger } from "./capability.ts";
import { NodeHostReader } from "./host-node-read.ts";
import {
  NodeTerminalHostError,
  type NodeHostClock,
  type NodeHostCloseReport,
  type NodeHostReadReceipt,
  type NodeHostTeardownIssue,
  type NodeHostTeardownScheduler,
  type NodeTerminalHandle,
  type NodeTerminalHandleCloseResult,
  type NodeTerminalHandleOpenResult,
  type NodeTerminalHostOptions,
  type NodeTerminalHostSnapshot,
  type NodeTerminalHostState,
  type NodeTerminalNativeInputIngress,
} from "./host-node-contracts.ts";
import { validateTeardownTimeout } from "./host-node-validation.ts";
import type {
  PlatformAdapter,
  PlatformAdapterAccepted,
  PlatformRouteConfiguration,
} from "./platform-adapter.ts";
import type { ProbeBroker } from "./probe.ts";
import type { SessionCloseReport, TerminalSession, TerminalSessionSnapshot } from "./session.ts";
import type { ObservedOperation } from "./host-node-teardown.ts";
import { NativeOutputBarrierQueue } from "./native-output.ts";
import { NativeOutputCorrelationRegistry } from "./native-output-correlation.ts";

/** Owns host dependencies and mutable coordination state shared by facade domains. */
export class NodeTerminalHostRuntime {
  readonly adapter: PlatformAdapter;
  readonly capabilities: CapabilityLedger;
  readonly clock: NodeHostClock;
  readonly handle: NodeTerminalHandle;
  readonly probes: ProbeBroker;
  readonly route: PlatformRouteConfiguration;
  readonly session: TerminalSession;
  readonly teardownScheduler: NodeHostTeardownScheduler;
  readonly teardownTimeoutMs: number;
  readonly lateTeardownIssues: NodeHostTeardownIssue[] = [];
  accepted: PlatformAdapterAccepted | null = null;
  closeOperation: Promise<NodeHostCloseReport> | null = null;
  handleCloseOperation: Promise<NodeTerminalHandleCloseResult> | null = null;
  handleOpenAttempt: Promise<ObservedOperation<NodeTerminalHandleOpenResult>> | null = null;
  handleOwnershipAttempted = false;
  lastClockValue: number | null = null;
  readonly reader: NodeHostReader;
  readonly openCancellation: Promise<void>;
  openCancellationResolve: (() => void) | null = null;
  openOperation: Promise<NodeTerminalHostSnapshot> | null = null;
  readonly readCancellation: Promise<void>;
  readCancellationResolve: (() => void) | null = null;
  readTail: Promise<void> = Promise.resolve();
  /** Reads begun ahead of the first `read()` call, oldest first; later calls consume them in order. */
  readonly primedReads: Promise<NodeHostReadReceipt>[] = [];
  nativeInputIngress: NodeTerminalNativeInputIngress | null = null;
  sessionCloseOperation: Promise<SessionCloseReport> | null = null;
  sessionOpenAttempt: Promise<ObservedOperation<TerminalSessionSnapshot>> | null = null;
  state: NodeTerminalHostState = "new";
  writeTail: Promise<void> = Promise.resolve();
  nativeOutputSequence = 0;
  nativeOutputAuthoritative = false;
  nativeOutputAuthorityStarter: (() => void | Promise<void>) | null = null;
  nativeOutputAuthorityRequested = false;
  nativeInputIngressToken: object | null = null;
  readonly nativeOutputCorrelations = new NativeOutputCorrelationRegistry();
  readonly nativeOutputBarriers = new NativeOutputBarrierQueue();

  constructor(options: NodeTerminalHostOptions) {
    this.adapter = options.adapter;
    this.capabilities = options.capabilities;
    this.clock = options.clock;
    this.handle = options.handle;
    this.probes = options.probes;
    this.route = options.route;
    this.session = options.session;
    this.teardownScheduler = options.teardown.scheduler;
    this.teardownTimeoutMs = validateTeardownTimeout(options.teardown.timeoutMs);
    const openCancellation = Promise.withResolvers<void>();
    this.openCancellation = openCancellation.promise;
    this.openCancellationResolve = openCancellation.resolve;
    const readCancellation = Promise.withResolvers<void>();
    this.readCancellation = readCancellation.promise;
    this.readCancellationResolve = readCancellation.resolve;
    this.reader = new NodeHostReader({
      handle: this.handle,
      session: this.session,
      scheduler: this.teardownScheduler,
      teardownTimeoutMs: this.teardownTimeoutMs,
      readCancellation: this.readCancellation,
      readClock: () => this.readClock(),
      state: () => this.state,
      onLateIssue: (issue) => {
        this.lateTeardownIssues.push(issue);
      },
    });
  }

  get snapshot(): NodeTerminalHostSnapshot {
    return Object.freeze({
      acceptedRoute: this.accepted,
      capabilities: this.capabilities.snapshot,
      lateTeardownIssues: Object.freeze([...this.lateTeardownIssues]),
      probes: this.probes.snapshot,
      session: this.session.snapshot,
      state: this.state,
    });
  }

  readClock(): number {
    const value = this.clock.now();
    if (
      !Number.isFinite(value) ||
      value < 0 ||
      (this.lastClockValue !== null && value < this.lastClockValue)
    ) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_CLOCK_INVALID",
        "a finite non-negative injected monotonic clock value",
        `${value}`,
        "inject a finite monotonic clock",
      );
    }
    this.lastClockValue = value;
    return value;
  }
}
