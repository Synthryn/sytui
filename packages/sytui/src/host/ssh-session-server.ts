import { observeRejection } from "../runtime/promise-observation.ts";
import { createSshRemoteSession, type SshRemoteSession } from "./ssh-session.ts";
import type { SshRemoteSessionOptions, SshRemoteSessionSnapshot } from "./ssh-session-types.ts";
import {
  normalizeSshEnvironment,
  SSH_SESSION_ENVIRONMENT_ALLOWLIST,
} from "./ssh-session-validation.ts";
import type { SshDuplexStream } from "./ssh-transport.ts";

export const SSH_SESSION_SERVER_PROTOCOL = "sytui.ssh.session-server" as const;
export const SSH_SESSION_SERVER_PROTOCOL_REVISION = "0.1" as const;

export type SshSessionServerState = "open" | "closed";

export type SshAcceptedChannel = Omit<SshRemoteSessionOptions, "environment" | "stream"> & {
  /** Accepted channel object; stream is the preferred spelling. */
  readonly stream?: SshDuplexStream;
  /** Alias used by SSH adapters that call the accepted duplex a channel. */
  readonly channel?: SshDuplexStream;
  /** Optional caller-owned identity used only for duplicate admission checks. */
  readonly channelId?: string;
  /** Alias for channelId accepted by adapters that expose an id field. */
  readonly id?: string;
  readonly environment?: Readonly<Record<string, string | undefined>>;
  /** Alias for environment used by SSH channel APIs. */
  readonly env?: Readonly<Record<string, string | undefined>>;
};

export interface SshSessionServerOptions {
  /** Maximum concurrently admitted channels. */
  readonly maxSessions?: number;
  /** A narrower subset of the built-in terminal environment allowlist. */
  readonly environmentAllowlist?: readonly string[];
}

export interface SshSessionServerSnapshot {
  readonly protocol: typeof SSH_SESSION_SERVER_PROTOCOL;
  readonly protocolRevision: typeof SSH_SESSION_SERVER_PROTOCOL_REVISION;
  readonly state: SshSessionServerState;
  readonly activeSessions: number;
  readonly sessions: readonly SshRemoteSessionSnapshot[];
}

export type SshSessionServerErrorCode =
  | "SYTUI_SSH_SERVER_CHANNEL_IN_USE"
  | "SYTUI_SSH_SERVER_CLOSED"
  | "SYTUI_SSH_SERVER_LIMIT"
  | "SYTUI_SSH_SERVER_INVALID_CHANNEL";

const SERVER_ERROR_SUMMARIES: Readonly<
  Record<
    SshSessionServerErrorCode,
    Readonly<{ readonly expected: string; readonly remedy: string }>
  >
> = Object.freeze({
  SYTUI_SSH_SERVER_CHANNEL_IN_USE: Object.freeze({
    expected: "a channel identity not already admitted",
    remedy: "close the existing session or provide a fresh channel identity",
  }),
  SYTUI_SSH_SERVER_CLOSED: Object.freeze({
    expected: "an open SSH session-server adapter",
    remedy: "create a fresh adapter before admitting another channel",
  }),
  SYTUI_SSH_SERVER_LIMIT: Object.freeze({
    expected: "a channel count within the configured admission limit",
    remedy: "close an active session or raise the bounded session limit",
  }),
  SYTUI_SSH_SERVER_INVALID_CHANNEL: Object.freeze({
    expected: "a caller-owned accepted SSH-like channel",
    remedy: "provide a route and duplex stream from the authenticated caller",
  }),
});

export class SshSessionServerError extends Error {
  readonly code: SshSessionServerErrorCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(code: SshSessionServerErrorCode, received: string = code) {
    const summary = SERVER_ERROR_SUMMARIES[code];
    super(`${code}: ${received}`);
    this.name = "SshSessionServerError";
    this.code = code;
    this.expected = summary.expected;
    this.received = received;
    this.remedy = summary.remedy;
  }
}

/**
 * Admits already-authenticated caller-owned channels. This is not an SSH
 * daemon: it never listens, authenticates, launches a process, or closes a
 * channel supplied by the caller.
 */
export class SshSessionServer {
  readonly #maxSessions: number;
  readonly #environmentAllowlist: readonly string[];
  readonly #sessions = new Set<SshRemoteSession>();
  readonly #channelIds = new Set<string>();
  #state: SshSessionServerState = "open";
  #closeOperation: Promise<void> | null = null;

  constructor(options: SshSessionServerOptions = {}) {
    const maxSessions = options.maxSessions ?? 64;
    if (!Number.isSafeInteger(maxSessions) || maxSessions <= 0 || maxSessions > 256) {
      throw new SshSessionServerError(
        "SYTUI_SSH_SERVER_LIMIT",
        `${maxSessions} is not a bounded session limit`,
      );
    }
    const allowlist = options.environmentAllowlist ?? SSH_SESSION_ENVIRONMENT_ALLOWLIST;
    if (!isEnvironmentAllowlist(allowlist)) {
      throw new SshSessionServerError(
        "SYTUI_SSH_SERVER_INVALID_CHANNEL",
        "invalid environment allowlist",
      );
    }
    this.#maxSessions = maxSessions;
    this.#environmentAllowlist = Object.freeze([...allowlist]);
  }

  get snapshot(): SshSessionServerSnapshot {
    return Object.freeze({
      protocol: SSH_SESSION_SERVER_PROTOCOL,
      protocolRevision: SSH_SESSION_SERVER_PROTOCOL_REVISION,
      state: this.#state,
      activeSessions: this.#sessions.size,
      sessions: Object.freeze([...this.#sessions].map((session) => session.snapshot)),
    });
  }

  get sessions(): readonly SshRemoteSession[] {
    return Object.freeze([...this.#sessions]);
  }

  async accept(channel: SshAcceptedChannel): Promise<SshRemoteSession> {
    if (this.#state === "closed") {
      throw new SshSessionServerError("SYTUI_SSH_SERVER_CLOSED");
    }
    validateChannel(channel);
    const channelId = channel.channelId ?? channel.id;
    if (channelId !== undefined) {
      validateChannelId(channelId);
      if (this.#channelIds.has(channelId)) {
        throw new SshSessionServerError("SYTUI_SSH_SERVER_CHANNEL_IN_USE", channelId);
      }
    }
    if (this.#sessions.size >= this.#maxSessions) {
      throw new SshSessionServerError(
        "SYTUI_SSH_SERVER_LIMIT",
        `${this.#sessions.size} active sessions`,
      );
    }
    const stream = channelStream(channel);
    const environment = normalizeSshEnvironment(
      channel.environment ?? channel.env,
      this.#environmentAllowlist,
    );
    let session: SshRemoteSession | null = null;
    const onDisconnect = channel.onDisconnect;
    const admitted = {
      ...channel,
      stream,
      environment,
      onDisconnect: (event: Parameters<NonNullable<typeof onDisconnect>>[0]) => {
        if (session !== null) this.remove(session, channelId);
        try {
          // The session is already closing; no caller is left to receive a callback failure.
          observeRejection(Promise.resolve(onDisconnect?.(event)));
        } catch {
          // The session close contract is detached from caller callbacks.
        }
      },
    } satisfies SshRemoteSessionOptions;
    session = createSshRemoteSession(admitted);
    this.#sessions.add(session);
    if (channelId !== undefined) this.#channelIds.add(channelId);
    try {
      await session.open();
      return session;
    } catch (cause: unknown) {
      this.remove(session, channelId);
      throw cause;
    }
  }

  close(): Promise<void> {
    if (this.#closeOperation !== null) return this.#closeOperation;
    this.#state = "closed";
    const sessions = [...this.#sessions];
    this.#closeOperation = Promise.all(sessions.map((session) => session.close())).then(() => {
      this.#sessions.clear();
      this.#channelIds.clear();
      return undefined;
    });
    return this.#closeOperation;
  }

  private remove(session: SshRemoteSession, channelId: string | undefined): void {
    this.#sessions.delete(session);
    if (channelId !== undefined) this.#channelIds.delete(channelId);
  }
}

export function createSshSessionServer(options: SshSessionServerOptions = {}): SshSessionServer {
  return new SshSessionServer(options);
}

export const createRemoteTerminalSessionServer = createSshSessionServer;
export const SshRemoteSessionServer = SshSessionServer;
export type SshRemoteSessionServer = SshSessionServer;

function validateChannel(channel: SshAcceptedChannel): void {
  channelStream(channel);
  if (channel === null || typeof channel !== "object" || channel.route === undefined) {
    throw new SshSessionServerError("SYTUI_SSH_SERVER_INVALID_CHANNEL");
  }
}

function channelStream(channel: SshAcceptedChannel): SshDuplexStream {
  const stream = channel?.stream ?? channel?.channel;
  if ((typeof stream !== "object" && typeof stream !== "function") || stream === null) {
    throw new SshSessionServerError("SYTUI_SSH_SERVER_INVALID_CHANNEL");
  }
  return stream;
}

function validateChannelId(value: string): void {
  if (value.length === 0 || value.length > 128) {
    throw new SshSessionServerError("SYTUI_SSH_SERVER_INVALID_CHANNEL", "invalid channel ID");
  }
}

function isEnvironmentAllowlist(value: readonly string[]): value is readonly string[] {
  if (!Array.isArray(value) || value.length > 32) return false;
  const allowed = new Set<string>(SSH_SESSION_ENVIRONMENT_ALLOWLIST);
  return value.every((name) => typeof name === "string" && allowed.has(name));
}
