/** A redacted, stable failure code for a clipboard operation. */
export type ClipboardErrorCode =
  | "clipboard-unavailable"
  | "clipboard-invalid-input"
  | "clipboard-limit-exceeded"
  | "clipboard-adapter-failed"
  | "clipboard-rejected"
  | "clipboard-permission-denied"
  | "clipboard-cancelled"
  | "clipboard-timeout"
  | "clipboard-route-stale";

export interface ClipboardError {
  readonly code: ClipboardErrorCode;
  readonly operation: "clipboard.read-text" | "clipboard.write-text";
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly redacted: true;
}

export type ClipboardResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: ClipboardError }>;

export type ClipboardPermission = "allow" | "deny";
export type ClipboardPrivacy = "public" | "private";

/** Route identity carried into host adapters so stale terminal owners fail closed. */
export interface ClipboardRoute {
  readonly routeId: string;
  readonly routeGeneration: string;
}

export interface ClipboardOperationContext {
  readonly operation: "read-text" | "write-text";
  readonly signal: AbortSignal;
  readonly route: ClipboardRoute | null;
  readonly privacy: ClipboardPrivacy;
  readonly userGesture: boolean;
}

export interface ClipboardOperationOptions {
  /** Cancels the host operation and prevents a late result from being applied. */
  readonly signal?: AbortSignal;
  /** Per-operation deadline. The capability always clamps this to its hard ceiling. */
  readonly timeoutMs?: number;
  /** Route identity expected by a route-scoped host adapter. */
  readonly route?: ClipboardRoute;
  /** Whether the payload may leave the local terminal route. */
  readonly privacy?: ClipboardPrivacy;
  /** Set only for a user-initiated copy/cut/paste gesture. */
  readonly userGesture?: boolean;
}

export interface ClipboardPrivacyPolicy {
  /** Permission for reading the host clipboard. Defaults to `allow` with a gesture required. */
  readonly read?: ClipboardPermission;
  /** Permission for writing the host clipboard. Defaults to `allow`. */
  readonly write?: ClipboardPermission;
  /** Default classification for operations without an explicit privacy option. */
  readonly privacy?: ClipboardPrivacy;
  /** Require callers to prove a direct user gesture before any operation. */
  readonly requireUserGesture?: boolean;
  /** Allow reads without a direct gesture. Defaults to `false`. */
  readonly requireReadGesture?: boolean;
}

export type ClipboardTextReader = (
  context: ClipboardOperationContext,
) => string | PromiseLike<string>;

export type ClipboardTextWriter = (
  text: string,
  context: ClipboardOperationContext,
) => boolean | void | PromiseLike<boolean | void>;

export interface ClipboardTextAdapter {
  /** Read text from the host-owned clipboard. */
  readonly readText?: ClipboardTextReader;
  /** Write text to the host-owned clipboard. `false` rejects the write. */
  readonly writeText?: ClipboardTextWriter;
  /** Short aliases for adapters that already expose read/write names. */
  readonly read?: ClipboardTextReader;
  readonly write?: ClipboardTextWriter;
}

export interface ClipboardCapabilityOptions extends ClipboardTextAdapter {
  /** Maximum sanitized UTF-8 bytes accepted by either operation. */
  readonly maxBytes?: number;
  /** Default privacy and permission policy. No ambient permission is inferred. */
  readonly policy?: ClipboardPrivacyPolicy;
  /** Default deadline for asynchronous host operations. */
  readonly timeoutMs?: number;
  /** Default route identity passed to route-scoped adapters. */
  readonly route?: ClipboardRoute;
  /** Explicit adapter escape hatch for legacy synchronous callbacks. */
  readonly adapter?: ClipboardTextAdapter;
}

export interface ClipboardTextSanitization {
  readonly text: string;
  readonly bytes: number;
  readonly removedControls: number;
}

export interface ClipboardReadReceipt extends ClipboardTextSanitization {
  readonly operation: "read-text";
  readonly status: "accepted";
}

export interface ClipboardWriteReceipt {
  readonly operation: "write-text";
  readonly status: "accepted";
  readonly bytes: number;
  readonly removedControls: number;
}

/** Explicitly adapts legacy synchronous clipboard callbacks to the async boundary. */
export interface SynchronousClipboardAdapter {
  readonly readText?: () => string;
  readonly writeText?: (text: string) => boolean | void;
}

export function success<Value>(value: Value): ClipboardResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

export function clipboardFailure<Value>(
  code: ClipboardErrorCode,
  operation: ClipboardError["operation"],
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
): ClipboardResult<Value> {
  return Object.freeze({
    ok: false as const,
    error: Object.freeze({
      code,
      operation,
      expected: Object.freeze([...expected]),
      received: Object.freeze([...received]),
      remedy,
      redacted: true as const,
    }),
  });
}

export function adapterFailure<Value>(
  operation: ClipboardError["operation"],
  cause: unknown,
  action: string,
): ClipboardResult<Value> {
  const description =
    cause instanceof Error ? `${cause.name}:${cause.message.length}` : typeof cause;
  return clipboardFailure(
    "clipboard-adapter-failed",
    operation,
    ["a non-throwing clipboard adapter"],
    [description],
    `repair the injected adapter before retrying ${action}`,
  );
}
