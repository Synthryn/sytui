import type { RouteEvidence } from "../spec/index.ts";

import type {
  CapabilityLedger,
  CapabilityLedgerRecord,
  CapabilityLedgerSnapshot,
  CapabilityObservation,
  CapabilityObservationReceipt,
} from "./capability.ts";
import type { InputParserEvent as ParserEvent } from "./input-parser-types.ts";
import type {
  ModeController,
  ModeLeaseManager,
  ModeRestoreReport,
  ModeSurfaceKind,
  TerminalMode,
} from "./mode-lease.ts";
import type { TerminalDimensions } from "./platform-adapter.ts";
import type {
  SessionCloseReport,
  SessionOutput,
  SessionOutputReceipt,
  SessionParser,
  TerminalSessionSnapshot,
} from "./session.ts";
import type {
  SshDisconnectEvent,
  SshDisconnectReason,
  SshDuplexStream,
  SshResizeTransport,
} from "./ssh-transport.ts";
import type { SshResourceLease } from "./ssh-resource-lease.ts";
import type { SerializedWriter, WriterSnapshot } from "./writer.ts";
import type { SshRemoteSessionError } from "./ssh-session-validation.ts";

export type SshRemoteSessionState = "active" | "closed" | "closing" | "failed" | "new" | "opening";

export interface SshRemoteSessionClock {
  now(): number;
}

export type SshSessionEnvironment = Readonly<Record<string, string>>;

export interface SshRemoteSessionOptions {
  /** One duplex stream per session; the session never ends or destroys it. */
  readonly stream: SshDuplexStream;
  /** Route identity and generation that fence all input and resize operations. */
  readonly route: RouteEvidence;
  /** Optional remote PTY/model resize callback. */
  readonly resize?: SshResizeTransport;
  /** Explicit terminal environment forwarded by the caller-owned boundary. */
  readonly environment?: Readonly<Record<string, string | undefined>>;
  /** Alias for environment used by SSH channel APIs. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Optional dedicated capability ledger; its route must match `route`. */
  readonly capabilities?: CapabilityLedger;
  /** Legacy compatibility field; the host always creates its own capability lease. */
  readonly capabilitiesLease?: SshResourceLease;
  /** Optional parser with the same route generation; one parser per session. */
  readonly parser?: SessionParser;
  /** Legacy compatibility field; the host always creates its own parser lease. */
  readonly parserLease?: SshResourceLease;
  /** A dedicated mode manager for this session. */
  readonly modes?: ModeLeaseManager;
  /** Legacy compatibility field; the host always creates its own mode lease. */
  readonly modesLease?: SshResourceLease;
  /** Builds a dedicated mode manager when `modes` is omitted. */
  readonly modeController?: ModeController;
  readonly initialModes?: readonly TerminalMode[];
  readonly surfaceId?: string;
  readonly surfaceKind?: ModeSurfaceKind;
  readonly dimensions?: TerminalDimensions;
  readonly clock?: SshRemoteSessionClock;
  /** Legacy compatibility field; the host always creates its own stream lease. */
  readonly streamLease?: SshResourceLease;
  /** Receives parser events from this session only. */
  readonly onEvent?: (event: ParserEvent) => void;
  /** Called once after cleanup starts; callback settlement never blocks close. */
  readonly onDisconnect?: (event: SshDisconnectEvent) => void | PromiseLike<void>;
}

export interface SshRemoteSessionSnapshot {
  readonly kind: "ssh-remote-session";
  readonly state: SshRemoteSessionState;
  readonly route: RouteEvidence;
  readonly routeGeneration: string;
  readonly dimensions: TerminalDimensions;
  readonly environment: SshSessionEnvironment;
  readonly capabilities: CapabilityLedgerSnapshot;
  readonly terminal: TerminalSessionSnapshot;
  readonly disconnectReason: SshDisconnectReason | null;
  readonly failure: SshRemoteSessionError | null;
  readonly inputBytes: number;
  readonly quarantinedBytes: number;
}

export interface SshRemoteSessionCloseReport {
  readonly state: "closed";
  readonly reason: SshDisconnectReason;
  readonly route: RouteEvidence;
  readonly terminal: SessionCloseReport;
  readonly modeReport: ModeRestoreReport;
  readonly writer: WriterSnapshot;
  readonly errors: readonly Error[];
}

export interface SshRemoteSessionFeedOptions {
  readonly atMs?: number;
  readonly routeGeneration?: string;
}

/** Session-scoped capability view; mutation is rejected after close. */
export interface SshRemoteSessionCapabilities {
  readonly snapshot: CapabilityLedgerSnapshot;
  get(feature: string): CapabilityLedgerRecord;
  observe(observation: CapabilityObservation): CapabilityObservationReceipt;
}

export type SshRemoteSessionOutput = SessionOutput;
export type SshRemoteSessionOutputReceipt = SessionOutputReceipt;
export type SshRemoteSessionWriter = SerializedWriter;
