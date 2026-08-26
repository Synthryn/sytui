/**
 * Public, route-scoped terminal capability evidence.
 *
 * The host keeps mutable evidence and probe details private. This boundary
 * copies only the bounded values applications need to choose a fallback.
 */

export type SytuiCapabilityState = "disabled" | "observed" | "unknown" | "unsupported";

export type SytuiCapabilityRecognition = "confirmed" | "unknown";

export type SytuiCapabilityModeState = "disabled" | "enabled" | "unknown";

export type SytuiCapabilitySource =
  | "configuration"
  | "environment"
  | "probe"
  | "route-observation"
  | "user";

export type SytuiCapabilityContactPolicy = "single-primary";

export interface SytuiCapabilityRecord {
  readonly feature: string;
  readonly state: SytuiCapabilityState;
  readonly route: string;
  readonly routeGeneration: string;
  readonly epoch: string;
  readonly source: SytuiCapabilitySource;
  readonly observedAt: string;
  readonly recognition: SytuiCapabilityRecognition;
  readonly modeState: SytuiCapabilityModeState;
  readonly immediatePeer: string | null;
  readonly presentationObservation: boolean;
  readonly conflict: boolean;
  /** Mouse input is admitted as one primary contact at a time. */
  readonly contactPolicy: SytuiCapabilityContactPolicy | null;
}

export interface SytuiCapabilitySnapshot {
  readonly route: string;
  readonly routeGeneration: string;
  readonly epoch: string;
  readonly records: readonly SytuiCapabilityRecord[];
  /** Canonical evidence spelling for callers that only need support state. */
  readonly evidence: readonly SytuiCapabilityEvidence[];
  readonly quarantinedObservations: number;
}

export interface SytuiCapabilityEvidence {
  readonly feature: string;
  readonly state: SytuiCapabilityState;
  readonly source: SytuiCapabilitySource;
  readonly routeGeneration: string;
  readonly recognition: SytuiCapabilityRecognition;
  readonly conflict: boolean;
}

export interface SytuiPointerCapability {
  readonly feature: "mouse";
  readonly state: SytuiCapabilityState;
  readonly contactPolicy: SytuiCapabilityContactPolicy;
  readonly record: SytuiCapabilityRecord;
}

export interface SytuiCapabilityInspection {
  /** The latest immutable evidence, including route and generation identity. */
  readonly snapshot: SytuiCapabilitySnapshot;
  /** The pointer contract is explicit even before mouse evidence is reported. */
  readonly pointer: SytuiPointerCapability;
  /** Return the latest record, or an unknown fallback for an unreported feature. */
  get(feature: string): SytuiCapabilityRecord;
  /** Check whether the feature has observed evidence without treating unknown as support. */
  supports(feature: string): boolean;
}

/** Compatibility aliases for consumers that name the terminal capability domain explicitly. */
export type SytuiTerminalCapability = SytuiCapabilityRecord;
export type SytuiTerminalCapabilityState = SytuiCapabilityState;
export type SytuiTerminalCapabilitySnapshot = SytuiCapabilitySnapshot;
export type SytuiTerminalCapabilities = SytuiCapabilityInspection;

interface CapabilityLedgerRecordLike {
  readonly feature: string;
  readonly state: SytuiCapabilityState;
  readonly route: string;
  readonly routeGeneration: string;
  readonly epoch: string;
  readonly source:
    | "environment"
    | "identity"
    | "live-behavior"
    | "platform"
    | "probe-reply"
    | "route-observation"
    | "terminfo"
    | "user-disable"
    | "user-force"
    | "fallback";
  readonly observedAt: string;
  readonly recognition: SytuiCapabilityRecognition;
  readonly modeState: SytuiCapabilityModeState;
  readonly immediatePeer: string | null;
  readonly presentationObservation: boolean;
  readonly conflict: boolean;
}

interface CapabilityLedgerSnapshotLike {
  readonly route: string;
  readonly routeGeneration: string;
  readonly epoch: string;
  readonly records: readonly CapabilityLedgerRecordLike[];
  readonly quarantinedObservations: number;
}

interface CapabilityLedgerLike {
  readonly snapshot: CapabilityLedgerSnapshotLike;
  get(feature: string): CapabilityLedgerRecordLike;
}

/**
 * Build the public projection over a host ledger without retaining a host
 * class in the generated public declarations.
 */
export function createCapabilityInspection(
  ledger: CapabilityLedgerLike,
): SytuiCapabilityInspection {
  const projectRecord = (record: CapabilityLedgerRecordLike): SytuiCapabilityRecord =>
    Object.freeze({
      feature: record.feature,
      state: record.state,
      route: record.route,
      routeGeneration: record.routeGeneration,
      epoch: record.epoch,
      source: publicSource(record.source),
      observedAt: record.observedAt,
      recognition: record.recognition,
      modeState: record.modeState,
      immediatePeer: record.immediatePeer,
      presentationObservation: record.presentationObservation,
      conflict: record.conflict,
      contactPolicy: contactPolicy(record.feature),
    });

  const readSnapshot = (): SytuiCapabilitySnapshot => {
    const snapshot = ledger.snapshot;
    const records = Object.freeze(snapshot.records.map(projectRecord));
    return Object.freeze({
      route: snapshot.route,
      routeGeneration: snapshot.routeGeneration,
      epoch: snapshot.epoch,
      records,
      evidence: Object.freeze(
        records.map((record) => {
          const projected = record;
          return Object.freeze({
            feature: projected.feature,
            state: projected.state,
            source: projected.source,
            routeGeneration: projected.routeGeneration,
            recognition: projected.recognition,
            conflict: projected.conflict,
          });
        }),
      ),
      quarantinedObservations: snapshot.quarantinedObservations,
    });
  };

  const read = (feature: string): SytuiCapabilityRecord => projectRecord(ledger.get(feature));

  return Object.freeze({
    get snapshot(): SytuiCapabilitySnapshot {
      return readSnapshot();
    },
    get pointer(): SytuiPointerCapability {
      const record = read("mouse");
      return Object.freeze({
        feature: "mouse",
        state: record.state,
        contactPolicy: "single-primary",
        record,
      });
    },
    get: read,
    supports: (feature: string): boolean => read(feature).state === "observed",
  });
}

function publicSource(source: CapabilityLedgerRecordLike["source"]): SytuiCapabilitySource {
  switch (source) {
    case "platform":
    case "terminfo":
      return "configuration";
    case "live-behavior":
    case "probe-reply":
      return "probe";
    case "route-observation":
      return "route-observation";
    case "user-disable":
    case "user-force":
      return "user";
    case "environment":
    case "identity":
    case "fallback":
      return "environment";
  }
}

function contactPolicy(feature: string): SytuiCapabilityContactPolicy | null {
  return feature === "mouse" ? "single-primary" : null;
}
