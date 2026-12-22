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
  assertOpen,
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
    assertOpen(this.#owner);
    validateRequest(mode, request);
    return acquire(this.#owner, mode, request);
  }

  /** For Node's stdio streams, which open and close synchronously; needs a synchronous controller. */
  acquireSync(mode: TerminalMode, request: ModeLeaseRequest): ModeLeaseToken {
    assertOpen(this.#owner);
    validateRequest(mode, request);
    assertSynchronous(this.#owner);
    return acquireSync(this.#owner, mode, request);
  }

  suspend(): Promise<ModeRestoreReport> {
    return suspend(this.#owner);
  }

  suspendSync(): ModeRestoreReport {
    return suspendSync(this.#owner);
  }

  resume(): Promise<ModeRestoreReport> {
    return resume(this.#owner);
  }

  resumeSync(): ModeRestoreReport {
    return resumeSync(this.#owner);
  }

  restoreAll(): Promise<ModeRestoreReport> {
    return restoreAll(this.#owner);
  }

  /** Releases every lease on one mode, so a caller can tell its failure apart from the others. */
  restoreModeSync(mode: TerminalMode): ModeRestoreReport {
    return restoreModeSync(this.#owner, mode);
  }

  /** For stream APIs that must close synchronously. */
  closeSync(): ModeRestoreReport {
    return closeSync(this.#owner);
  }

  close(): Promise<ModeRestoreReport> {
    return close(this.#owner);
  }
}
