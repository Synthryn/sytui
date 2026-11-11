import { readClipboardText, writeClipboardText } from "./clipboard-command.ts";
import {
  DEFAULT_CLIPBOARD_MAX_BYTES,
  DEFAULT_CLIPBOARD_TIMEOUT_MS,
  MAX_CLIPBOARD_BYTES,
  normalizePolicy,
  normalizeRoute,
  validateTimeout,
} from "./clipboard-validation.ts";
import type {
  ClipboardCapabilityOptions,
  ClipboardOperationOptions,
  ClipboardPrivacyPolicy,
  ClipboardTextAdapter,
  ClipboardTextReader,
  ClipboardTextWriter,
  ClipboardResult,
  ClipboardReadReceipt,
  ClipboardRoute,
  ClipboardWriteReceipt,
  SynchronousClipboardAdapter,
} from "./clipboard-snapshot.ts";

export interface ClipboardCapabilityState {
  readonly reader: ClipboardTextReader | undefined;
  readonly writer: ClipboardTextWriter | undefined;
  readonly maxBytes: number;
  readonly policy: Required<ClipboardPrivacyPolicy>;
  readonly timeoutMs: number;
  readonly route: ClipboardRoute | null;
}

function createClipboardState(options: ClipboardCapabilityOptions): ClipboardCapabilityState {
  const maxBytes = options.maxBytes ?? DEFAULT_CLIPBOARD_MAX_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_CLIPBOARD_BYTES) {
    throw new TypeError(`maxBytes must be between 1 and ${MAX_CLIPBOARD_BYTES}`);
  }
  const adapter = options.adapter;
  if (adapter !== undefined && (options.readText !== undefined || options.read !== undefined)) {
    throw new TypeError("adapter cannot be combined with readText or read");
  }
  if (adapter !== undefined && (options.writeText !== undefined || options.write !== undefined)) {
    throw new TypeError("adapter cannot be combined with writeText or write");
  }
  return {
    reader: adapter?.readText ?? adapter?.read ?? options.readText ?? options.read,
    writer: adapter?.writeText ?? adapter?.write ?? options.writeText ?? options.write,
    maxBytes,
    policy: normalizePolicy(options.policy),
    timeoutMs: validateTimeout(options.timeoutMs ?? DEFAULT_CLIPBOARD_TIMEOUT_MS),
    route: normalizeRoute(options.route),
  };
}

/**
 * Framework-neutral text clipboard boundary.
 *
 * The host owns the actual clipboard implementation. This boundary keeps
 * terminal control bytes, malformed UTF-16, and unbounded payloads out of
 * editor state while returning deterministic, redacted operation receipts.
 */
export class ClipboardCapability {
  readonly #state: ClipboardCapabilityState;

  constructor(options: ClipboardCapabilityOptions = {}) {
    this.#state = createClipboardState(options);
  }

  get maxBytes(): number {
    return this.#state.maxBytes;
  }

  get timeoutMs(): number {
    return this.#state.timeoutMs;
  }

  get policy(): ClipboardPrivacyPolicy {
    return this.#state.policy;
  }

  get route(): ClipboardRoute | null {
    return this.#state.route;
  }

  readText(
    options: ClipboardOperationOptions = {},
  ): Promise<ClipboardResult<ClipboardReadReceipt>> {
    return readClipboardText(this.#state, options);
  }

  read(options: ClipboardOperationOptions = {}): Promise<ClipboardResult<ClipboardReadReceipt>> {
    return readClipboardText(this.#state, options);
  }

  writeText(
    text: string,
    options: ClipboardOperationOptions = {},
  ): Promise<ClipboardResult<ClipboardWriteReceipt>> {
    return writeClipboardText(this.#state, text, options);
  }

  write(
    text: string,
    options: ClipboardOperationOptions = {},
  ): Promise<ClipboardResult<ClipboardWriteReceipt>> {
    return writeClipboardText(this.#state, text, options);
  }
}

export function createClipboardCapability(
  options: ClipboardCapabilityOptions = {},
): ClipboardCapability {
  return new ClipboardCapability(options);
}

/** Explicitly adapts legacy synchronous clipboard callbacks to the async boundary. */
export function createSynchronousClipboardAdapter(
  adapter: SynchronousClipboardAdapter,
): ClipboardTextAdapter {
  return Object.freeze({
    ...(adapter.readText === undefined ? {} : { readText: () => adapter.readText?.() ?? "" }),
    ...(adapter.writeText === undefined
      ? {}
      : { writeText: (text: string) => adapter.writeText?.(text) }),
  });
}
