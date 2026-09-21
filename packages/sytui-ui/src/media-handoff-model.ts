import { MAX_MEDIA_RELEASE_ATTEMPTS, MediaInputError } from "./media-contract.ts";
import type {
  MediaCapabilities,
  MediaHostLease,
  MediaLease,
  MediaLeaseBinding,
  MediaLeaseReleaseReceipt,
  MediaLeaseReleaseState,
  MediaRequest,
} from "./media.ts";

export interface MediaCancellation {
  readonly signal: AbortSignal;
  abort(): void;
  setAbortHandler(handler: () => void): void;
  cleanup(): void;
}

export type MediaCancellationResult =
  | { readonly ok: true; readonly value: MediaCancellation }
  | { readonly ok: false; readonly error: MediaInputError };

export interface NormalizedMediaHostLease {
  readonly id: string;
  readonly protocol: string | undefined;
  readonly release: () => void;
}

export interface ValidatedMediaHandoffOptions {
  readonly capabilities: MediaCapabilities;
  readonly acquire: (request: MediaRequest) => MediaHostLease | null;
}

export class MediaLeaseImpl implements MediaLease {
  readonly id: string;
  readonly binding: MediaLeaseBinding;
  #active = true;
  #releaseState: MediaLeaseReleaseState = "active";
  #releaseAttempts = 0;
  #lastReleaseError: Error | null = null;
  readonly #hostLease: NormalizedMediaHostLease;
  readonly #cancellation: MediaCancellation;
  readonly #onRelease: () => void;

  constructor(
    hostLease: NormalizedMediaHostLease,
    binding: MediaLeaseBinding,
    cancellation: MediaCancellation,
    onRelease: () => void,
  ) {
    this.id = hostLease.id;
    this.binding = binding;
    this.#hostLease = hostLease;
    this.#cancellation = cancellation;
    this.#onRelease = onRelease;
  }

  get active(): boolean {
    return this.#active;
  }

  get releaseState(): MediaLeaseReleaseState {
    return this.#releaseState;
  }

  get releaseAttempts(): number {
    return this.#releaseAttempts;
  }

  releaseReceipt(): MediaLeaseReleaseReceipt | null {
    if (this.#lastReleaseError === null || this.#releaseState === "released") return null;
    return Object.freeze({
      id: this.id,
      attempts: this.#releaseAttempts,
      state:
        this.#releaseState === "release-terminal"
          ? ("release-terminal" as const)
          : "release-failed",
      error: this.#lastReleaseError,
    });
  }

  release(): void {
    if (!this.#active) return;
    if (this.#releaseState === "release-terminal") {
      throw this.#lastReleaseError ?? new Error(`media lease ${this.id} release failed`);
    }
    if (this.#releaseAttempts >= MAX_MEDIA_RELEASE_ATTEMPTS) {
      this.#releaseState = "release-terminal";
      throw this.#lastReleaseError ?? new Error(`media lease ${this.id} release failed`);
    }
    this.#releaseAttempts += 1;
    this.#cancellation.abort();
    try {
      this.#hostLease.release();
      this.#releaseState = "released";
      this.#active = false;
      this.#cancellation.cleanup();
      this.#onRelease();
    } catch (cause: unknown) {
      const error = asReleaseError(cause, this.id);
      this.#lastReleaseError = error;
      this.#releaseState =
        this.#releaseAttempts >= MAX_MEDIA_RELEASE_ATTEMPTS ? "release-terminal" : "release-failed";
      this.#cancellation.cleanup();
      throw cause;
    }
  }
}

export function isReceipt(
  value: MediaLeaseReleaseReceipt | null,
): value is MediaLeaseReleaseReceipt {
  return value !== null;
}

export function asReleaseError(cause: unknown, id: string): Error {
  if (cause instanceof Error) return cause;
  return new Error(`media lease ${id} release failed`, { cause });
}

export function createMediaCancellation(signal: AbortSignal | undefined): MediaCancellationResult {
  if (signal !== undefined && !isAbortSignal(signal)) {
    return {
      ok: false,
      error: new MediaInputError(
        "invalid-media-cancellation",
        "an AbortSignal or undefined",
        "malformed cancellation signal",
        "retry media acquisition with a readable AbortSignal",
      ),
    };
  }
  let callerAborted = false;
  try {
    callerAborted = signal?.aborted === true;
  } catch {
    return {
      ok: false,
      error: new MediaInputError(
        "invalid-media-cancellation",
        "a readable AbortSignal",
        "unreadable cancellation state",
        "retry media acquisition with a readable AbortSignal",
      ),
    };
  }

  const controller = new AbortController();
  if (callerAborted) controller.abort();
  let abortHandler: () => void = noop;
  let removeAbortListener: (() => void) | undefined;
  const forwardAbort = (): void => {
    controller.abort();
    abortHandler();
  };
  try {
    if (signal !== undefined && !callerAborted) {
      signal.addEventListener("abort", forwardAbort, { once: true });
      removeAbortListener = () =>
        EventTarget.prototype.removeEventListener.call(signal, "abort", forwardAbort);
    }
  } catch {
    try {
      removeAbortListener?.();
    } catch {
      // A malformed signal has no reliable listener cleanup contract.
    }
    return {
      ok: false,
      error: new MediaInputError(
        "invalid-media-cancellation",
        "a subscribable AbortSignal",
        "malformed cancellation signal",
        "retry media acquisition with a native AbortSignal",
      ),
    };
  }
  let cleaned = false;
  return {
    ok: true,
    value: {
      signal: controller.signal,
      abort(): void {
        controller.abort();
      },
      setAbortHandler(handler: () => void): void {
        if (cleaned) return;
        abortHandler = handler;
        if (controller.signal.aborted) handler();
      },
      cleanup(): void {
        if (cleaned) return;
        cleaned = true;
        try {
          removeAbortListener?.();
        } catch {
          // Listener cleanup is best effort after the lease has settled.
        }
        removeAbortListener = undefined;
        abortHandler = noop;
      },
    },
  };
}

function noop(): void {
  return undefined;
}

function isAbortSignal(value: unknown): value is AbortSignal {
  if (value === null || typeof value !== "object") return false;
  try {
    const candidate = value as {
      readonly aborted?: unknown;
      readonly addEventListener?: unknown;
      readonly removeEventListener?: unknown;
    };
    return (
      typeof candidate.aborted === "boolean" &&
      typeof candidate.addEventListener === "function" &&
      typeof candidate.removeEventListener === "function"
    );
  } catch {
    return false;
  }
}
