import { unreachable } from "./runtime/unreachable.ts";
import type { NativeSessionHandle } from "./host/index.ts";
import type {
  SytuiCapabilityContactPolicy,
  SytuiCapabilityInspection,
  SytuiCapabilityModeState,
  SytuiCapabilityRecognition,
  SytuiCapabilityRecord,
  SytuiCapabilitySnapshot,
  SytuiCapabilitySource,
  SytuiCapabilityState,
  SytuiPointerCapability,
} from "./react/index.ts";
import { isNonEmptyString } from "./runtime/guards.ts";
export type {
  SytuiCapabilityState,
  SytuiCapabilityRecognition,
  SytuiCapabilityModeState,
  SytuiCapabilitySource,
  SytuiCapabilityContactPolicy,
  SytuiCapabilityRecord,
  SytuiCapabilitySnapshot,
  SytuiCapabilityEvidence,
  SytuiPointerCapability,
  SytuiCapabilityInspection,
  SytuiClipboard,
  SytuiClipboardItem,
  SytuiClipboardReadFailure,
  SytuiClipboardReadOptions,
  SytuiClipboardReadReceipt,
  SytuiClipboardTarget,
  SytuiClipboardWriteOptions,
  SytuiClipboardWriteReceipt,
  SytuiConfidence,
  SytuiDetection,
  SytuiEnvironment,
  SytuiGraphicsRoute,
  SytuiMultiplexer,
  SytuiNotificationRoute,
  SytuiNotificationSetting,
  SytuiNotificationUrgency,
  SytuiNotify,
  SytuiNotifyOptions,
  SytuiNotifyReceipt,
  SytuiPasteOptions,
  SytuiPasteReceipt,
  SytuiReceivedFile,
  SytuiTerminalName,
  SytuiTerminalTitle,
  SytuiTerminalTitleReceipt,
} from "./react/index.ts";
export type { DetectEnvironmentOptions } from "./terminal-services/environment.ts";

/**
 * Public, route-scoped terminal capability evidence.
 *
 * The host keeps mutable evidence and probe details private. This boundary
 * copies only the bounded values applications need to choose a fallback.
 */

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
  subscribe(listener: () => void): () => void;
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
  readonly syncRoute: () => boolean;
  /** Notify subscribers when the native output owner's image proof changed since the last read. */
  readonly refresh: () => void;
  /** Call `listener` when the bound session changes, which changes the image proof. */
  readonly subscribe: (listener: () => void) => () => void;
  readonly record: (
    snapshot: CapabilityLedgerSnapshotLike,
    allowed: boolean,
  ) => SytuiCapabilityRecord;
} {
  let session: NativeGraphicsEvidenceSession | null = null;
  let boundWitness: HostRouteWitness | null = null;
  const listeners = new Set<() => void>();

  const currentWitness = (): HostRouteWitness => {
    const snapshot = ledger.snapshot;
    return hostRouteWitness(snapshot);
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
      // A throwing witness binder cannot prove image support; fail closed.
      boundWitness = null;
      return false;
    }
  };

  const syncRoute = (): boolean => {
    const currentSession = session;
    if (currentSession === null) return false;
    const witness = currentWitness();
    if (matchesWitness(boundWitness, witness)) return true;
    return bindWitness(currentSession, witness);
  };

  const currentRecord = (snapshot: CapabilityLedgerSnapshotLike, allowed: boolean) => {
    const witness = hostRouteWitness(snapshot);
    const current = currentWitness();
    if (!matchesWitness(witness, current)) return imageCapabilityRecord(witness, false);
    if (!allowed) return imageCapabilityRecord(witness, false);
    const currentSession = session;
    if (currentSession === null) return imageCapabilityRecord(witness, false);
    if (!syncRoute()) {
      return imageCapabilityRecord(witness, false);
    }
    try {
      const readEvidence = currentSession.nativeVectorGraphicsEvidence;
      if (typeof readEvidence !== "function") return imageCapabilityRecord(witness, false);
      const evidence = readEvidence.call(currentSession);
      const supported =
        evidence !== null &&
        isNonEmptyString(evidence.route) &&
        isNonEmptyString(evidence.routeGeneration) &&
        isNonEmptyString(evidence.epoch) &&
        isNonEmptyString(evidence.nativeSessionGeneration) &&
        isNonEmptyString(evidence.nativeRouteGeneration) &&
        isNonEmptyString(evidence.resizeGeneration) &&
        evidence.route === witness.route &&
        evidence.routeGeneration === witness.routeGeneration &&
        evidence.epoch === witness.epoch;
      return imageCapabilityRecord(witness, supported);
    } catch {
      // Unreadable evidence cannot prove image support; fail closed.
      return imageCapabilityRecord(witness, false);
    }
  };

  let lastProven = false;
  const refresh = (): void => {
    const proven = currentRecord(ledger.snapshot, true).state === "observed";
    if (proven === lastProven) return;
    lastProven = proven;
    for (const listener of listeners) listener();
  };

  return Object.freeze({
    refresh,
    bindSession: (next: NativeGraphicsEvidenceSession | null): void => {
      session = next;
      boundWitness = null;
      lastProven = false;
      if (session !== null) syncRoute();
      for (const listener of listeners) listener();
    },
    syncRoute,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    record: currentRecord,
  });
}

function hostRouteWitness(snapshot: CapabilityLedgerSnapshotLike): HostRouteWitness {
  return Object.freeze({
    route: snapshot.route,
    routeGeneration: snapshot.routeGeneration,
    epoch: snapshot.epoch,
  });
}

function imageCapabilityRecord(
  witness: HostRouteWitness,
  supported: boolean,
): SytuiCapabilityRecord {
  return Object.freeze({
    feature: "images",
    state: supported ? "observed" : "unknown",
    route: witness.route,
    routeGeneration: witness.routeGeneration,
    epoch: witness.epoch,
    source: "probe",
    observedAt: "0",
    recognition: supported ? "confirmed" : "unknown",
    modeState: supported ? "enabled" : "unknown",
    immediatePeer: null,
    presentationObservation: supported,
    conflict: false,
    contactPolicy: null,
  });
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

export function createCapabilityInspection(
  ledger: CapabilityLedgerLike,
  imageRecord: (snapshot: CapabilityLedgerSnapshotLike) => SytuiCapabilityRecord = (snapshot) =>
    imageCapabilityRecord(hostRouteWitness(snapshot), false),
  subscribeImages: (listener: () => void) => () => void = () => () => undefined,
): SytuiCapabilityInspection {
  const readSnapshot = (): SytuiCapabilitySnapshot => {
    const snapshot = ledger.snapshot;
    const records = snapshot.records
      .filter((record) => record.feature !== "images")
      .map(projectRecord);
    records.push(imageRecord(snapshot));
    records.sort(compareCapabilityRecords);
    const immutableRecords = Object.freeze(records);
    return Object.freeze({
      route: snapshot.route,
      routeGeneration: snapshot.routeGeneration,
      epoch: snapshot.epoch,
      records: immutableRecords,
      evidence: Object.freeze(
        immutableRecords.map((record) => {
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

  const read = (feature: string): SytuiCapabilityRecord =>
    feature === "images" ? imageRecord(ledger.snapshot) : projectRecord(ledger.get(feature));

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
    subscribe: (listener: () => void): (() => void) => {
      const stops = [ledger.subscribe(listener), subscribeImages(listener)];
      return () => {
        for (const stop of stops) stop();
      };
    },
  });
}

function compareCapabilityRecords(
  left: SytuiCapabilityRecord,
  right: SytuiCapabilityRecord,
): number {
  return left.feature < right.feature ? -1 : left.feature > right.feature ? 1 : 0;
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
    default:
      return unreachable(source);
  }
}

function contactPolicy(feature: string): SytuiCapabilityContactPolicy | null {
  return feature === "mouse" ? "single-primary" : null;
}
