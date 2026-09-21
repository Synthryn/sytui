import type { RouteEvidence } from "@sytui/spec";

import type { CapabilityObservation, CapabilityObservationReceipt } from "./capability.ts";
import type { InputParserEvent } from "./input-parser-types.ts";
import type { ModeLeaseManager } from "./mode-lease.ts";
import type { SessionOutputReceipt, TerminalSession } from "./session.ts";
import {
  createSshRemoteSessionContext,
  snapshotSshRemoteSession,
  type SshRemoteSessionContext,
} from "./ssh-session-construction.ts";
import {
  feedSshInput,
  flushSshWriter,
  observeSshCapability,
  resizeSshSession,
  sendSshOutput,
  writeSshStream,
} from "./ssh-session-io.ts";
import { openSshSession, subscribeToSshSession } from "./ssh-session-lifecycle.ts";
import { closeSshSession, recordSshFailure, whenSshSessionClosed } from "./ssh-session-shutdown.ts";
import type {
  SshRemoteSessionCapabilities,
  SshRemoteSessionCloseReport,
  SshRemoteSessionFeedOptions,
  SshRemoteSessionOptions,
  SshRemoteSessionOutput,
  SshRemoteSessionSnapshot,
  SshSessionEnvironment,
} from "./ssh-session-types.ts";
import type {
  SshDisconnectReason,
  SshDuplexStream,
  SshInputReceipt,
  SshResizeReceipt,
} from "./ssh-transport.ts";
import type { SerializedWriter, WriterSnapshot } from "./writer.ts";

export type { SshRemoteSessionErrorCode } from "./ssh-session-validation.ts";
export { SshRemoteSessionError } from "./ssh-session-validation.ts";

/**
 * Bridges a caller-owned SSH-like duplex channel to the existing terminal
 * parser/session. It is deliberately not an SSH client: authentication,
 * process launch, channel ownership, and PTY creation remain with the caller.
 */
export class SshRemoteSession {
  readonly #context: SshRemoteSessionContext;

  constructor(options: SshRemoteSessionOptions) {
    let context!: SshRemoteSessionContext;
    context = createSshRemoteSessionContext(
      options,
      {
        write: (bytes, offset) => writeSshStream(context, bytes, offset),
      },
      (reason, cause) => closeSshSession(context, reason, cause),
      (code, cause) => recordSshFailure(context, code, cause),
    );
    this.#context = context;
  }

  get stream(): SshDuplexStream {
    return this.#context.stream;
  }

  get route(): RouteEvidence {
    return this.#context.route;
  }

  get capabilities(): SshRemoteSessionCapabilities {
    return this.#context.capabilityView;
  }

  get session(): TerminalSession {
    return this.#context.session;
  }

  get snapshot(): SshRemoteSessionSnapshot {
    return snapshotSshRemoteSession(this.#context);
  }

  get writer(): SerializedWriter {
    return this.#context.session.writer;
  }

  get environment(): SshSessionEnvironment {
    return this.#context.environment;
  }

  get modes(): ModeLeaseManager {
    return this.#context.session.modes;
  }

  subscribe(listener: (event: InputParserEvent) => void): () => void {
    return subscribeToSshSession(this.#context, listener);
  }

  open(): Promise<SshRemoteSessionSnapshot> {
    return openSshSession(this.#context);
  }

  /**
   * Feed a deterministic chunk directly. A mismatched generation is consumed
   * as quarantine metadata and never reaches the parser.
   */
  feedInput(
    input: Uint8Array | string,
    options: SshRemoteSessionFeedOptions = {},
  ): SshInputReceipt {
    return feedSshInput(this.#context, input, options);
  }

  /** Forward an output transaction through this session's caller-owned stream. */
  send(output: SshRemoteSessionOutput): Promise<SessionOutputReceipt> {
    return sendSshOutput(this.#context, output);
  }

  flushWriter(): Promise<WriterSnapshot> {
    return flushSshWriter(this.#context);
  }

  resize(
    columns: number,
    rows: number,
    options: Readonly<{ readonly atMs?: number; readonly routeGeneration?: string }> = {},
  ): Promise<SshResizeReceipt> {
    return resizeSshSession(this.#context, columns, rows, options);
  }

  observeCapability(observation: CapabilityObservation): CapabilityObservationReceipt {
    return observeSshCapability(this.#context, observation);
  }

  disconnect(
    reason: SshDisconnectReason = "explicit",
    cause: unknown = null,
  ): Promise<SshRemoteSessionCloseReport> {
    return closeSshSession(this.#context, reason, cause);
  }

  close(): Promise<SshRemoteSessionCloseReport> {
    return closeSshSession(this.#context, "explicit", null);
  }

  whenClosed(): Promise<SshRemoteSessionCloseReport> {
    return whenSshSessionClosed(this.#context);
  }
}

export function createSshRemoteSession(options: SshRemoteSessionOptions): SshRemoteSession {
  return new SshRemoteSession(options);
}

export const createRemoteTerminalSession = createSshRemoteSession;
export const RemoteTerminalSession = SshRemoteSession;
export type RemoteTerminalSession = SshRemoteSession;
