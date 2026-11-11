import type { RouteEvidence } from "../spec/index.ts";

import type { InputParserEvent } from "./input-parser-types.ts";

/** Revisioned label for the caller-owned remote terminal boundary. */
export const SSH_TRANSPORT_PROTOCOL = "sytui.ssh" as const;
export const SSH_TRANSPORT_PROTOCOL_REVISION = "0.1" as const;

/** Stream events consumed by the SSH session without taking stream ownership. */
export type SshStreamEvent = "close" | "data" | "drain" | "end" | "error";

/** The structural listener accepted by Node streams and deterministic fixtures. */
export type SshStreamListener = (...arguments_: readonly unknown[]) => void;

/** Optional explicit accepted-byte result for non-Node writable adapters. */
export interface SshStreamWriteReceipt {
  readonly acceptedBytes: number;
  readonly backpressured?: boolean;
}

export type SshStreamWriteResult = boolean | void | SshStreamWriteReceipt;

/**
 * A caller-owned duplex channel. The host only registers/removes listeners and
 * writes terminal bytes; it never ends or destroys this stream.
 */
export interface SshDuplexStream {
  on(event: SshStreamEvent, listener: SshStreamListener): unknown;
  removeListener(event: SshStreamEvent, listener: SshStreamListener): unknown;
  write(bytes: Uint8Array): SshStreamWriteResult | PromiseLike<SshStreamWriteResult>;
}

/** Compatibility names matching the stdio input/resize vocabulary. */
export type SshInputStream = SshDuplexStream;
export type SshOutputStream = SshDuplexStream;

/** Stable route identity supplied to a resize callback. */
export interface SshRouteIdentity {
  readonly routeId: string;
  readonly routeGeneration: string;
}

/** Context proving that a resize belongs to the current remote route. */
export interface SshResizeContext extends SshRouteIdentity {
  readonly signal: AbortSignal;
}

/** Caller-owned remote PTY/model resize boundary. */
export interface SshResizeTransport {
  resize(columns: number, rows: number, context: SshResizeContext): void | PromiseLike<void>;
}

export type SshResizeSource = SshResizeTransport;

/** Reasons a remote stream stopped delivering bytes. */
export type SshDisconnectReason = "close" | "end" | "error" | "explicit";

/** Result of feeding bytes into one route-scoped remote session. */
export interface SshInputReceipt {
  readonly acceptedBytes: number;
  readonly events: readonly InputParserEvent[];
  readonly outcome: "accepted" | "quarantined";
  readonly reason: "closed" | "inactive" | "stale-generation" | null;
  readonly routeGeneration: string;
}

/** Result of forwarding a viewport change to the caller-owned remote PTY. */
export interface SshResizeReceipt {
  readonly columns: number;
  readonly events: readonly InputParserEvent[];
  readonly outcome: "forwarded" | "local-only" | "quarantined";
  readonly reason: "closed" | "inactive" | "resize-unavailable" | "stale-generation" | null;
  readonly routeGeneration: string;
  readonly rows: number;
}

/** Data supplied to an optional remote disconnect callback. */
export interface SshDisconnectEvent {
  readonly cause: unknown;
  readonly reason: SshDisconnectReason;
  readonly route: SshRouteIdentity;
}

/** Internal helper shared by the public session module. */
export function sshRouteIdentity(route: RouteEvidence): SshRouteIdentity {
  return Object.freeze({
    routeId: route.routeId,
    routeGeneration: route.routeGeneration,
  });
}
