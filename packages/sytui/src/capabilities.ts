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
  SytuiTerminalReplies,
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
  SytuiProgramStatusSupport,
  SytuiProgress,
  SytuiTerminalProgress,
  SytuiTerminalProgressReceipt,
  SytuiReceivedFile,
  SytuiSequenceReceipt,
  SytuiTerminalColors,
  SytuiTerminalColorsRead,
  SytuiTerminalName,
  SytuiTerminalReplies,
  SytuiTerminalTitle,
  SytuiTerminalTitleReceipt,
  SytuiWriteSequence,
} from "./react/index.ts";
export type { DetectEnvironmentOptions } from "./terminal-services/environment.ts";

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
  "bindHostRouteWitness" | "nativeVectorGraphicsEvidence" | "terminalObservation"
>;
type ImageState = "observed" | "unsupported" | "unknown";

/**
 * How the engine lays out the next frame: for `pixels`, for `cells`, or still `expected` from what
 * the terminal is, before the first frame while the start questions are out.
 */
export type DrawnRoute = "pixels" | "cells" | "expected";

const replyReaders = new WeakMap<object, () => SytuiTerminalReplies | null>();
const drawnReaders = new WeakMap<object, () => DrawnRoute | null>();

/** The terminal's answers to the start-up questions of the app that owns `capabilities`. */
export function terminalReplies(capabilities: object): SytuiTerminalReplies | null {
  return replyReaders.get(capabilities)?.() ?? null;
}

/** The route the app that owns `capabilities` draws on; null while no terminal session says. */
export function drawnRoute(capabilities: object): DrawnRoute | null {
  return drawnReaders.get(capabilities)?.() ?? null;
}

type Observation = ReturnType<NonNullable<NativeSessionHandle["terminalObservation"]>>;

export function readObservation(session: NativeGraphicsEvidenceSession | null): Observation | null {
  try {
    return session?.terminalObservation?.() ?? null;
  } catch {
    // A session disposed by an earlier failure has no answers; that failure is the one to report.
    return null;
  }
}

function drawnBy(observation: Observation | null): DrawnRoute | null {
  if (observation === null) return null;
  if (observation.renderBackend === "kitty" || observation.graphicsProof === "pending") {
    return "pixels";
  }
  return observation.graphicsProof === "holding" ? "expected" : "cells";
}

export function readReplies(observation: Observation | null): SytuiTerminalReplies | null {
  if (observation === null) return null;
  const replies = {
    version: observation.terminalVersion ?? null,
    keyboardProtocol: observation.keyboardProtocol === true,
    primaryAttributes: observation.deviceAttributes ?? null,
    secondaryAttributes: observation.secondaryAttributes ?? null,
    graphicsAttributes: observation.graphicsAttributes ?? null,
    colorScheme: observation.colorScheme ?? null,
  };
  return Object.values(replies).some(Boolean) ? Object.freeze(replies) : null;
}

/**
 * Image support comes only from the native output owner's current proof for the ledger's route:
 * `unknown` while a proof runs, except that a route settled on cells stays `unsupported` until proven.
 */
export function createNativeVectorGraphicsEvidenceSource(ledger: CapabilityLedgerLike): {
  readonly bindSession: (session: NativeGraphicsEvidenceSession | null) => void;
  readonly syncRoute: () => boolean;
  /** The terminal's answers as of the last `bindSession` or `refresh`. */
  readonly replies: () => SytuiTerminalReplies | null;
  /** The drawn route as of the last `bindSession` or `refresh`. */
  readonly drawn: () => DrawnRoute | null;
  /** Notify subscribers when the image state, the drawn route or the terminal's answers changed. */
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
  let onCells: HostRouteWitness | null = null;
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
    const unknown = (): SytuiCapabilityRecord => imageCapabilityRecord(witness, "unknown");
    if (!matchesWitness(witness, current) || !allowed) return unknown();
    const currentSession = session;
    if (currentSession === null || !syncRoute()) return unknown();
    try {
      const readEvidence = currentSession.nativeVectorGraphicsEvidence;
      if (typeof readEvidence !== "function") return unknown();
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
      if (supported) {
        onCells = null;
        return imageCapabilityRecord(witness, "observed");
      }
      const proof = currentSession.terminalObservation?.call(currentSession)?.graphicsProof;
      if (proof === "cells") onCells = witness;
      else if (proof !== "open" || !matchesWitness(onCells, witness)) return unknown();
      return imageCapabilityRecord(witness, "unsupported");
    } catch {
      // Unreadable evidence cannot prove image support; fail closed.
      return unknown();
    }
  };

  let lastState: SytuiCapabilityRecord["state"] = "unknown";
  let replies: SytuiTerminalReplies | null = null;
  let repliesKey = "null";
  let drawn: DrawnRoute | null = null;
  const refresh = (): void => {
    const { state } = currentRecord(ledger.snapshot, true);
    const observation = readObservation(session);
    const answers = readReplies(observation);
    const answersKey = JSON.stringify(answers);
    const route = drawnBy(observation);
    if (state === lastState && answersKey === repliesKey && route === drawn) return;
    lastState = state;
    drawn = route;
    replies = answers;
    repliesKey = answersKey;
    for (const listener of listeners) listener();
  };

  return Object.freeze({
    refresh,
    bindSession: (next: NativeGraphicsEvidenceSession | null): void => {
      session = next;
      boundWitness = null;
      onCells = null;
      lastState = "unknown";
      const observation = readObservation(session);
      replies = readReplies(observation);
      repliesKey = JSON.stringify(replies);
      drawn = drawnBy(observation);
      if (session !== null) syncRoute();
      for (const listener of listeners) listener();
    },
    syncRoute,
    replies: () => replies,
    drawn: () => drawn,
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
  state: ImageState,
): SytuiCapabilityRecord {
  const supported = state === "observed";
  return Object.freeze({
    feature: "images",
    state,
    route: witness.route,
    routeGeneration: witness.routeGeneration,
    epoch: witness.epoch,
    source: "probe",
    observedAt: "0",
    recognition: state === "unknown" ? "unknown" : "confirmed",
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

export function unsupportedImageRecord(
  snapshot: CapabilityLedgerSnapshotLike,
): SytuiCapabilityRecord {
  return imageCapabilityRecord(hostRouteWitness(snapshot), "unsupported");
}

export function createCapabilityInspection(
  ledger: CapabilityLedgerLike,
  imageRecord: (snapshot: CapabilityLedgerSnapshotLike) => SytuiCapabilityRecord = (snapshot) =>
    imageCapabilityRecord(hostRouteWitness(snapshot), "unknown"),
  subscribeImages: (listener: () => void) => () => void = () => () => undefined,
  readTerminalReplies?: () => SytuiTerminalReplies | null,
  readDrawnRoute?: () => DrawnRoute | null,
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
        immutableRecords.map((record) =>
          Object.freeze({
            feature: record.feature,
            state: record.state,
            source: record.source,
            routeGeneration: record.routeGeneration,
            recognition: record.recognition,
            conflict: record.conflict,
          }),
        ),
      ),
      quarantinedObservations: snapshot.quarantinedObservations,
    });
  };

  const read = (feature: string): SytuiCapabilityRecord =>
    feature === "images" ? imageRecord(ledger.snapshot) : projectRecord(ledger.get(feature));

  const inspection: SytuiCapabilityInspection = Object.freeze({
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
  if (readTerminalReplies !== undefined) replyReaders.set(inspection, readTerminalReplies);
  if (readDrawnRoute !== undefined) drawnReaders.set(inspection, readDrawnRoute);
  return inspection;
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
