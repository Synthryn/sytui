import {
  NOOP_MODE_CONTROLLER,
  type ModeController,
  type ModeLeaseRequest,
  type ModeLeaseSnapshot,
  type ModeLeaseToken,
  type ModeRestoreReport,
  type TerminalMode,
} from "./mode-lease-types.ts";
import { acquire, acquireSync } from "./mode-lease-acquisition.ts";
import {
  close,
  closeSync,
  restoreAll,
  restoreModeSync,
  resume,
  resumeSync,
  suspend,
  suspendSync,
} from "./mode-lease-lifecycle.ts";
import {
  createModeLeaseOwnership,
  snapshot,
  type ModeLeaseOwnership,
} from "./mode-lease-ownership.ts";
import {
  assertAcceptingAcquire,
  assertSynchronous,
  validateOptions,
  validateRequest,
} from "./mode-lease-validation.ts";

export {
  ModeLeaseError,
  NOOP_MODE_CONTROLLER,
  type ModeController,
  type ModeLeaseErrorCode,
  type ModeLeaseRecord,
  type ModeLeaseRequest,
  type ModeLeaseResult,
  type ModeLeaseSnapshot,
  type ModeLeaseState,
  type ModeLeaseToken,
  type ModePriorState,
  type ModeRestoreReport,
  type ModeSurfaceKind,
  type TerminalMode,
} from "./mode-lease-types.ts";

export class ModeLeaseManager {
  readonly #owner: ModeLeaseOwnership;

  constructor(
    controller: ModeController = NOOP_MODE_CONTROLLER,
    options: Readonly<{
      readonly maxLeases?: number;
      readonly maxSurfaceEntries?: number;
    }> = {},
  ) {
    const limits = validateOptions(options);
    this.#owner = createModeLeaseOwnership(controller, limits.maxLeases, limits.maxSurfaceEntries);
  }

  get snapshot(): ModeLeaseSnapshot {
    return snapshot(this.#owner);
  }

  async acquire(mode: TerminalMode, request: ModeLeaseRequest): Promise<ModeLeaseToken> {
    assertAcceptingAcquire(this.#owner);
    validateRequest(mode, request);
    return acquire(this.#owner, mode, request);
  }

  /**
   * Acquire a lease without yielding to the microtask queue.
   *
   * Node's stdio boundary has synchronous open/close methods for compatibility
   * with stream handles.  Its controller is synchronous, so keeping this
   * narrow path here lets that boundary use the same physical lease manager as
   * the asynchronous session without opening a second mode owner.
   */
  acquireSync(mode: TerminalMode, request: ModeLeaseRequest): ModeLeaseToken {
    assertAcceptingAcquire(this.#owner);
    validateRequest(mode, request);
    assertSynchronous(this.#owner);
    return acquireSync(this.#owner, mode, request);
  }

  suspend(): Promise<ModeRestoreReport> {
    return suspend(this.#owner);
  }

  /** Restore all active physical modes synchronously for a signal boundary. */
  suspendSync(): ModeRestoreReport {
    return suspendSync(this.#owner);
  }

  resume(): Promise<ModeRestoreReport> {
    return resume(this.#owner);
  }

  /** Re-enable suspended physical modes synchronously for a signal boundary. */
  resumeSync(): ModeRestoreReport {
    return resumeSync(this.#owner);
  }

  restoreAll(): Promise<ModeRestoreReport> {
    return restoreAll(this.#owner);
  }

  /**
   * Restore one physical mode and release every logical lease for it.
   *
   * This is intentionally separate from `restoreAll`: a synchronous stream
   * close needs to keep raw-mode failures distinguishable from output-mode
   * failures while still using this manager as the sole owner.
   */
  restoreModeSync(mode: TerminalMode): ModeRestoreReport {
    return restoreModeSync(this.#owner, mode);
  }

  /** Complete a manager close without yielding for synchronous stream APIs. */
  closeSync(): ModeRestoreReport {
    return closeSync(this.#owner);
  }

  close(): Promise<ModeRestoreReport> {
    return close(this.#owner);
  }
}
