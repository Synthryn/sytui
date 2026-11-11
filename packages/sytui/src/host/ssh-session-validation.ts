import { validateContractValue, type RouteEvidence } from "../spec/index.ts";

import { type CapabilityLedger } from "./capability.ts";
import { parseTerminalDimensions, type TerminalDimensions } from "./platform-adapter.ts";
import type { SshDuplexStream, SshStreamWriteResult } from "./ssh-transport.ts";
import type { WriterWriteResult } from "./writer.ts";

export const MAX_SSH_INPUT_BYTES = 4_194_304;
const MAX_SSH_REASON_BYTES = 512;
const MAX_SSH_ENVIRONMENT_ENTRIES = 32;
const MAX_SSH_ENVIRONMENT_VALUE_BYTES = 1_024;
const MAX_SSH_ENVIRONMENT_BYTES = 8_192;

export const SSH_SESSION_ENVIRONMENT_ALLOWLIST = Object.freeze([
  "COLORTERM",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "NO_COLOR",
  "TERM",
  "TERM_PROGRAM",
  "TERM_PROGRAM_VERSION",
] as const);

export type SshRemoteSessionErrorCode =
  | "SYTUI_SSH_CALLBACK_FAILURE"
  | "SYTUI_SSH_CAPABILITIES_IN_USE"
  | "SYTUI_SSH_CLOSED"
  | "SYTUI_SSH_ENVIRONMENT_INVALID"
  | "SYTUI_SSH_INVALID_ROUTE"
  | "SYTUI_SSH_INVALID_STATE"
  | "SYTUI_SSH_INVALID_STREAM"
  | "SYTUI_SSH_MODES_IN_USE"
  | "SYTUI_SSH_PARSER_IN_USE"
  | "SYTUI_SSH_PAYLOAD_LIMIT"
  | "SYTUI_SSH_RESIZE_UNAVAILABLE"
  | "SYTUI_SSH_ROUTE_STALE"
  | "SYTUI_SSH_STREAM_IN_USE"
  | "SYTUI_SSH_TRANSPORT_FAILURE";

const SSH_ERROR_SUMMARIES: Readonly<
  Record<
    SshRemoteSessionErrorCode,
    Readonly<{ readonly expected: string; readonly remedy: string }>
  >
> = Object.freeze({
  SYTUI_SSH_CALLBACK_FAILURE: Object.freeze({
    expected: "a callback that completes without throwing",
    remedy: "repair the caller-owned callback before opening another remote session",
  }),
  SYTUI_SSH_CAPABILITIES_IN_USE: Object.freeze({
    expected: "a capability ledger not already bound to another remote session",
    remedy: "create a dedicated capability ledger for each remote session",
  }),
  SYTUI_SSH_CLOSED: Object.freeze({
    expected: "an active remote SSH session",
    remedy: "create a fresh session after disconnect or close",
  }),
  SYTUI_SSH_ENVIRONMENT_INVALID: Object.freeze({
    expected: "a bounded allowlisted terminal environment",
    remedy: "forward only validated terminal environment names and values",
  }),
  SYTUI_SSH_INVALID_ROUTE: Object.freeze({
    expected: "validated route evidence with a stable route generation",
    remedy: "construct the session from current RouteEvidence",
  }),
  SYTUI_SSH_INVALID_STATE: Object.freeze({
    expected: "a valid remote SSH session lifecycle state",
    remedy: "finish the current lifecycle or create a fresh session",
  }),
  SYTUI_SSH_INVALID_STREAM: Object.freeze({
    expected: "a caller-owned duplex stream boundary",
    remedy: "provide a stream with listener and write methods",
  }),
  SYTUI_SSH_MODES_IN_USE: Object.freeze({
    expected: "a mode manager not already bound to another remote session",
    remedy: "create a dedicated mode manager for each remote session",
  }),
  SYTUI_SSH_PARSER_IN_USE: Object.freeze({
    expected: "a parser not already bound to another remote session",
    remedy: "create a dedicated parser for each remote session",
  }),
  SYTUI_SSH_PAYLOAD_LIMIT: Object.freeze({
    expected: `at most ${MAX_SSH_INPUT_BYTES} input bytes per remote stream chunk`,
    remedy: "split the remote stream chunk before feeding the session",
  }),
  SYTUI_SSH_RESIZE_UNAVAILABLE: Object.freeze({
    expected: "a caller-owned remote resize transport",
    remedy: "provide a resize transport or handle the local-only receipt",
  }),
  SYTUI_SSH_ROUTE_STALE: Object.freeze({
    expected: "the current SSH route generation",
    remedy: "drop delayed bytes and retry against the current session",
  }),
  SYTUI_SSH_STREAM_IN_USE: Object.freeze({
    expected: "a stream not already bound to another remote session",
    remedy: "close the existing session or provide a separate duplex stream",
  }),
  SYTUI_SSH_TRANSPORT_FAILURE: Object.freeze({
    expected: "a remote stream or resize transport that accepts the operation",
    remedy: "repair the caller-owned transport and create a fresh session",
  }),
});

export class SshRemoteSessionError extends Error {
  readonly code: SshRemoteSessionErrorCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(code: SshRemoteSessionErrorCode, received?: string) {
    const summary = SSH_ERROR_SUMMARIES[code];
    const safeReceived = boundReason(received ?? code);
    super(`${code}: ${safeReceived}`);
    this.name = "SshRemoteSessionError";
    this.code = code;
    this.expected = summary.expected;
    this.received = safeReceived;
    this.remedy = summary.remedy;
  }
}

export function createSshRemoteSessionError(
  code: SshRemoteSessionErrorCode,
  received: unknown,
): SshRemoteSessionError {
  return new SshRemoteSessionError(code, describeCause(received));
}

export function validateStream(stream: SshDuplexStream): SshDuplexStream {
  if (
    stream === null ||
    (typeof stream !== "object" && typeof stream !== "function") ||
    typeof stream.on !== "function" ||
    typeof stream.removeListener !== "function" ||
    typeof stream.write !== "function"
  ) {
    throw new SshRemoteSessionError("SYTUI_SSH_INVALID_STREAM");
  }
  return stream;
}

export function validateResizeTransport<T extends { readonly resize: unknown }>(
  resize: T | undefined,
): T | undefined {
  if (resize !== undefined && (resize === null || typeof resize.resize !== "function")) {
    throw new SshRemoteSessionError("SYTUI_SSH_INVALID_STREAM", "invalid resize transport");
  }
  return resize;
}

export function validateRoute(route: RouteEvidence): RouteEvidence {
  const result = validateContractValue("RouteEvidence", route);
  if (!result.ok) throw new SshRemoteSessionError("SYTUI_SSH_INVALID_ROUTE");
  if (!route.topology.some((hop) => hop.kind === "ssh")) {
    throw new SshRemoteSessionError("SYTUI_SSH_INVALID_ROUTE", "an SSH route hop is required");
  }
  return Object.freeze({
    routeId: route.routeId,
    routeGeneration: route.routeGeneration,
    observedAt: route.observedAt,
    topology: Object.freeze(
      route.topology.map((hop) =>
        Object.freeze({
          kind: hop.kind,
          name: hop.name,
          version: hop.version,
          configurationHash: hop.configurationHash,
        }),
      ),
    ),
  });
}

export function validateCapabilities(capabilities: CapabilityLedger, route: RouteEvidence): void {
  const snapshot = capabilities.snapshot;
  if (snapshot.route !== route.routeId || snapshot.routeGeneration !== route.routeGeneration) {
    throw new SshRemoteSessionError(
      "SYTUI_SSH_INVALID_ROUTE",
      "capability ledger route does not match the remote session route",
    );
  }
}

export function parseDimensions(value: unknown): TerminalDimensions | null {
  return parseTerminalDimensions(value);
}

export function normalizeSshEnvironment(
  value: unknown,
  allowlist: readonly string[] = SSH_SESSION_ENVIRONMENT_ALLOWLIST,
): Readonly<Record<string, string>> {
  if (value === undefined) return Object.freeze({});
  if (!isRecord(value)) {
    throw new SshRemoteSessionError("SYTUI_SSH_ENVIRONMENT_INVALID", "invalid environment object");
  }
  const allowed = new Set<string>(allowlist);
  const entries = Object.entries(value);
  const values = new Map(entries);
  const names = entries
    .map(([name]) => name)
    .filter((name) => allowed.has(name))
    .toSorted();
  if (names.length > MAX_SSH_ENVIRONMENT_ENTRIES) {
    throw new SshRemoteSessionError(
      "SYTUI_SSH_ENVIRONMENT_INVALID",
      `${names.length} forwarded environment entries`,
    );
  }
  let totalBytes = 0;
  const environment: Record<string, string> = {};
  for (const name of names) {
    const candidate = values.get(name);
    if (candidate === undefined) continue;
    if (typeof candidate !== "string") {
      throw new SshRemoteSessionError("SYTUI_SSH_ENVIRONMENT_INVALID", `${name} is not a string`);
    }
    const bytes = new TextEncoder().encode(candidate).byteLength;
    if (bytes > MAX_SSH_ENVIRONMENT_VALUE_BYTES || totalBytes + bytes > MAX_SSH_ENVIRONMENT_BYTES) {
      throw new SshRemoteSessionError(
        "SYTUI_SSH_ENVIRONMENT_INVALID",
        `${name} exceeds the environment byte budget`,
      );
    }
    totalBytes += bytes;
    environment[name] = candidate;
  }
  return Object.freeze(environment);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function inputBytes(input: unknown): Uint8Array {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  if (!(bytes instanceof Uint8Array)) throw new SshRemoteSessionError("SYTUI_SSH_INVALID_STREAM");
  if (bytes.byteLength > MAX_SSH_INPUT_BYTES) {
    throw new SshRemoteSessionError("SYTUI_SSH_PAYLOAD_LIMIT", `${bytes.byteLength} input bytes`);
  }
  return bytes.slice();
}

export function safeByteLength(value: unknown): number {
  if (value instanceof Uint8Array) return Math.min(value.byteLength, MAX_SSH_INPUT_BYTES);
  if (typeof value !== "string") return 0;
  return Math.min(new TextEncoder().encode(value).byteLength, MAX_SSH_INPUT_BYTES);
}

export function isPromiseLike(value: unknown): value is PromiseLike<SshStreamWriteResult> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { readonly then?: unknown }).then === "function"
  );
}

export function normalizeStreamWrite(
  value: SshStreamWriteResult,
  remaining: number,
): WriterWriteResult {
  if (value === undefined || typeof value === "boolean") {
    return Object.freeze({
      // Node's `write()` false means the supplied chunk was accepted; it is a
      // future-drain hint, not a partial-write signal.
      status: "accepted",
      acceptedBytes: remaining,
    });
  }
  if (
    value === null ||
    typeof value !== "object" ||
    !Number.isSafeInteger(value.acceptedBytes) ||
    value.acceptedBytes < 0 ||
    value.acceptedBytes > remaining ||
    (value.backpressured !== undefined && typeof value.backpressured !== "boolean")
  ) {
    throw new SshRemoteSessionError(
      "SYTUI_SSH_TRANSPORT_FAILURE",
      "stream.write returned an invalid accepted-byte result",
    );
  }
  return Object.freeze({
    status: value.backpressured === true && value.acceptedBytes === 0 ? "blocked" : "accepted",
    acceptedBytes: value.acceptedBytes,
  });
}

export function describeCause(cause: unknown): string {
  if (cause instanceof Error) return boundReason(cause.message);
  if (typeof cause === "string") return boundReason(cause);
  return boundReason(String(cause));
}

function boundReason(value: string): string {
  const bytes = new TextEncoder().encode(value);
  if (bytes.byteLength <= MAX_SSH_REASON_BYTES) return value;
  return new TextDecoder().decode(bytes.slice(0, MAX_SSH_REASON_BYTES));
}
