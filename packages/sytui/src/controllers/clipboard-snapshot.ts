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

interface ClipboardError {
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

/** Route identity carried into host adapters so stale terminal owners fail closed. */
export interface ClipboardRoute {
  readonly routeId: string;
  readonly routeGeneration: string;
}

export interface ClipboardOperationOptions {
  /** Cancels the host operation and prevents a late result from being applied. */
  readonly signal?: AbortSignal;
  /** Per-operation deadline in milliseconds, at most 30000. */
  readonly timeoutMs?: number;
  /** Route identity expected by a route-scoped host adapter. */
  readonly route?: ClipboardRoute;
  /** Whether the payload may leave the local terminal route. */
  readonly privacy?: "public" | "private";
  /** Set only for a user-initiated copy/cut/paste gesture. */
  readonly userGesture?: boolean;
}

export interface ClipboardReadReceipt {
  readonly operation: "read-text";
  readonly status: "accepted";
  readonly text: string;
  readonly bytes: number;
  readonly removedControls: number;
}

export interface ClipboardWriteReceipt {
  readonly operation: "write-text";
  readonly status: "accepted";
  readonly bytes: number;
  readonly removedControls: number;
}
