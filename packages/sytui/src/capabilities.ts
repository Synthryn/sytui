import type { NativeSessionHandle } from "@sytui/host-node";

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

type HostRouteWitness = Readonly<{
  readonly route: string;
  readonly routeGeneration: string;
  readonly epoch: string;
}>;
type NativeGraphicsEvidenceSession = Pick<
  NativeSessionHandle,
  "bindHostRouteWitness" | "nativeVectorGraphicsEvidence"
>;
/**
 * Read current vector-graphics proof from the native output owner. The host
 * ledger supplies the witness; neither a terminal hint nor cached proof can
 * promote image support.
 */
export function createNativeVectorGraphicsEvidenceSource(ledger: CapabilityLedgerLike): {
  readonly bindSession: (session: NativeGraphicsEvidenceSession | null) => void;
  readonly supports: () => boolean;
} {
  let session: NativeGraphicsEvidenceSession | null = null;
  let boundWitness: HostRouteWitness | null = null;

  const currentWitness = (): HostRouteWitness => {
    const snapshot = ledger.snapshot;
    return Object.freeze({
      route: snapshot.route,
      routeGeneration: snapshot.routeGeneration,
      epoch: snapshot.epoch,
    });
  };

  const bindWitness = (
    target: NativeGraphicsEvidenceSession,
    witness: HostRouteWitness,
  ): boolean => {
    try {
      const bind = target.bindHostRouteWitness;
      if (typeof bind !== "function" || typeof bind.call(target, witness) !== "boolean") {
        boundWitness = null;
        return false;
      }
      boundWitness = witness;
      return true;
    } catch {
      boundWitness = null;
      return false;
    }
  };

  return Object.freeze({
    bindSession: (next: NativeGraphicsEvidenceSession | null): void => {
      session = next;
      boundWitness = null;
      if (session === null) return;
      try {
        bindWitness(session, currentWitness());
      } catch {
        boundWitness = null;
      }
    },
    supports: (): boolean => {
      const currentSession = session;
      if (currentSession === null) return false;
      let witness: HostRouteWitness;
      try {
        witness = currentWitness();
      } catch {
        return false;
      }
      if (!matchesWitness(boundWitness, witness) && !bindWitness(currentSession, witness)) {
        return false;
      }
      try {
        const readEvidence = currentSession.nativeVectorGraphicsEvidence;
        if (typeof readEvidence !== "function") return false;
        const evidence = readEvidence.call(currentSession);
        if (evidence === null) return false;
        return (
          isNonEmptyString(evidence.route) &&
          isNonEmptyString(evidence.routeGeneration) &&
          isNonEmptyString(evidence.epoch) &&
          isNonEmptyString(evidence.nativeSessionGeneration) &&
          isNonEmptyString(evidence.nativeRouteGeneration) &&
          isNonEmptyString(evidence.resizeGeneration) &&
          evidence.route === witness.route &&
          evidence.routeGeneration === witness.routeGeneration &&
          evidence.epoch === witness.epoch
        );
      } catch {
        return false;
      }
    },
  });
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function matchesWitness(left: HostRouteWitness | null, right: HostRouteWitness): boolean {
  return (
    left !== null &&
    left.route === right.route &&
    left.routeGeneration === right.routeGeneration &&
    left.epoch === right.epoch
  );
}

/**
 * Build the public projection over a host ledger without retaining a host
 * class in the generated public declarations.
 */
export function createCapabilityInspection(
  ledger: CapabilityLedgerLike,
  supportsImages: () => boolean = () => false,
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
    supports: (feature: string): boolean =>
      feature === "images" ? supportsImages() : read(feature).state === "observed",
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
