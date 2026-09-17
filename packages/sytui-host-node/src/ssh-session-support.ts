import type {
  CapabilityLedger,
  CapabilityLedgerRecord,
  CapabilityObservation,
  CapabilityObservationReceipt,
  CapabilityLedgerSnapshot,
} from "./capability.ts";
import type { InputParserEvent } from "./input-parser-types.ts";
import type { TerminalDimensions } from "./platform-adapter.ts";
import type { SshRemoteSessionCapabilities } from "./ssh-session-types.ts";
import { claimSshResourceLease, type SshResourceLease } from "./ssh-resource-lease.ts";
import type {
  SshDisconnectEvent,
  SshDisconnectReason,
  SshResizeReceipt,
  SshRouteIdentity,
  SshStreamWriteResult,
} from "./ssh-transport.ts";
import {
  describeCause,
  SshRemoteSessionError,
  type SshRemoteSessionErrorCode,
} from "./ssh-session-validation.ts";
import type { WriterWriteResult } from "./writer.ts";

export class ScopedSshCapabilities implements SshRemoteSessionCapabilities {
  readonly #ledger: CapabilityLedger;
  readonly #closed: () => boolean;

  constructor(ledger: CapabilityLedger, closed: () => boolean) {
    this.#ledger = ledger;
    this.#closed = closed;
  }

  get snapshot(): CapabilityLedgerSnapshot {
    return this.#ledger.snapshot;
  }

  get(feature: string): CapabilityLedgerRecord {
    return this.#ledger.get(feature);
  }

  observe(observation: CapabilityObservation): CapabilityObservationReceipt {
    if (this.#closed())
      throw new SshRemoteSessionError("SYTUI_SSH_CLOSED", "capability observation");
    return this.#ledger.observe(observation);
  }
}

export function claimLease(
  resource: object,
  owner: object,
  conflictCode: SshRemoteSessionErrorCode,
): SshResourceLease {
  try {
    return claimSshResourceLease(resource, owner);
  } catch (cause: unknown) {
    throw new SshRemoteSessionError(conflictCode, describeCause(cause));
  }
}

export function releaseLease(lease: SshResourceLease, owner: object, errors: Error[]): void {
  try {
    lease.release(owner);
  } catch (cause: unknown) {
    errors.push(new SshRemoteSessionError("SYTUI_SSH_TRANSPORT_FAILURE", describeCause(cause)));
  }
}

export function retireLease(lease: SshResourceLease, owner: object, errors: Error[]): void {
  try {
    lease.retire(owner);
  } catch (cause: unknown) {
    errors.push(new SshRemoteSessionError("SYTUI_SSH_TRANSPORT_FAILURE", describeCause(cause)));
  }
}

export function reportsStreamBackpressure(
  value: SshStreamWriteResult,
  normalized: WriterWriteResult,
): boolean {
  return (
    value === false ||
    (value !== null &&
      typeof value === "object" &&
      value.backpressured === true &&
      normalized.status === "accepted")
  );
}

export function resizeReceipt(
  dimensions: TerminalDimensions,
  events: readonly InputParserEvent[],
  outcome: SshResizeReceipt["outcome"],
  reason: SshResizeReceipt["reason"],
  routeGeneration: string,
): SshResizeReceipt {
  return Object.freeze({
    columns: dimensions.columns,
    events: Object.freeze([...events]),
    outcome,
    reason,
    routeGeneration,
    rows: dimensions.rows,
  });
}

export function notifySshDisconnect(
  callback: ((event: SshDisconnectEvent) => void | PromiseLike<void>) | undefined,
  route: SshRouteIdentity,
  reason: SshDisconnectReason,
  cause: unknown,
  onFailure: (cause: unknown) => void,
): void {
  if (callback === undefined) return;
  const event = Object.freeze({ cause, reason, route });
  try {
    void Promise.resolve(callback(event)).catch(onFailure);
  } catch (callbackCause: unknown) {
    onFailure(callbackCause);
  }
}
