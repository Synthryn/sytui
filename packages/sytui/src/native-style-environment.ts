/** What a native session says about its terminal, and the app style that follows from it. */
import { SytuiAppError } from "./errors.ts";
import type {
  NativeOutputProfile,
  NativeSessionHandle,
  NativeTerminalObservation,
  NodeTerminalApp,
  NodeTerminalOutputOwnership,
} from "./host/index.ts";
import { colorProofHolds, recordColorProof } from "./native-color-proof.ts";
import type { NativeFacadeBridge } from "./native-facade.ts";
import type * as PublicTypes from "./public-types.ts";

export const CONSERVATIVE_NATIVE_OBSERVATION: NativeTerminalObservation = Object.freeze({
  route: "headless",
  columns: 0,
  rows: 0,
  colorDepth: null,
  inputIsTerminal: false,
  outputIsTerminal: false,
  headless: true,
  hostRoute: null,
  hostRouteGeneration: null,
  hostRouteEpoch: null,
  nativeSessionGeneration: "0",
  nativeRouteGeneration: "unknown",
  resizeGeneration: "0",
  graphicsReuploadGeneration: "0",
  renderBackend: "cell",
  graphicsLossReason: null,
  graphicsProof: "open",
});

export function nativeObservation(session: NativeSessionHandle): NativeTerminalObservation {
  const observation = session.terminalObservation;
  if (observation === undefined) {
    return Object.freeze({
      route: "native",
      columns: 0,
      rows: 0,
      colorDepth: null,
      inputIsTerminal: true,
      outputIsTerminal: true,
      headless: false,
      hostRoute: null,
      hostRouteGeneration: null,
      hostRouteEpoch: null,
      nativeSessionGeneration: "0",
      nativeRouteGeneration: "unknown",
      resizeGeneration: "0",
      graphicsReuploadGeneration: "0",
      renderBackend: "cell",
      graphicsLossReason: null,
      graphicsProof: "open",
    });
  }
  const value = observation.call(session);
  if (value === null) {
    throw invalidNativeSession("native terminal observation was unavailable");
  }
  return Object.freeze(value);
}

export function updatePublicNativeStyleEnvironment<State>(
  session: NativeSessionHandle,
  assembled: NodeTerminalApp<State, PublicTypes.UIElement>,
  bridge: NativeFacadeBridge<State> | null,
  syncRoute: () => boolean,
): void {
  const live = bridge?.session === session;
  const ssh = assembled.selection.route === "ssh";
  // The witness the proof compares is the ledger's current one; bind it before reading.
  syncRoute();
  const raw = ssh && live ? nativeObservation(session) : null;
  if (raw !== null && colorProofHolds(assembled.app, raw)) return;
  const observation = live
    ? currentNativeObservation(session, assembled)
    : CONSERVATIVE_NATIVE_OBSERVATION;
  const snapshot = assembled.capabilities.snapshot;
  assembled.app.setNativeObservation(
    observation,
    ssh
      ? {
          session,
          route: snapshot.route,
          routeGeneration: snapshot.routeGeneration,
          epoch: snapshot.epoch,
        }
      : undefined,
  );
  if (raw !== null && assembled.app.styleEnvironment.colorDepth !== "monochrome") {
    recordColorProof(assembled.app, raw);
  }
  bridge?.setStyleEnvironment(assembled.app.styleEnvironment);
  bridge?.setOutputProfile(nativeOutputProfile(observation, assembled.selection.profile));
}

function currentNativeObservation<State>(
  session: NativeSessionHandle,
  assembled: NodeTerminalApp<State, PublicTypes.UIElement>,
): NativeTerminalObservation {
  const before = assembled.session.snapshot;
  const observation = nativeObservation(session);
  const current = assembled.session.snapshot;
  const nativeRoute = process.platform === "win32" ? "windows" : "posix";
  // The size is not compared: the native owner reads it from the terminal while the host
  // waits for its resize event, so the two legitimately differ for a moment after a resize.
  if (
    before.routeGeneration !== current.routeGeneration ||
    observation.route !== nativeRoute ||
    observation.headless ||
    !observation.inputIsTerminal ||
    !observation.outputIsTerminal
  ) {
    return CONSERVATIVE_NATIVE_OBSERVATION;
  }
  return observation;
}

export function nativeOutputProfile(
  observation: NativeTerminalObservation | undefined,
  profile: NativeOutputProfile,
): NativeOutputProfile {
  if (
    observation?.headless !== false ||
    !observation.outputIsTerminal ||
    profile.kind !== "plain"
  ) {
    return profile;
  }
  if (observation.colorDepth === null || observation.colorDepth === "monochrome") {
    return { kind: "plain" };
  }
  return { kind: "ansi", colorDepth: observation.colorDepth };
}

const STYLE_KEYS = ["colorDepth", "noColor", "colorScheme", "reducedMotion", "contrast"] as const;

export async function refreshStyleEnvironment<State>(
  session: NativeSessionHandle,
  assembled: NodeTerminalApp<State, PublicTypes.UIElement>,
  bridge: NativeFacadeBridge<State>,
  witness: NodeTerminalApp<State, PublicTypes.UIElement>["capabilities"]["snapshot"],
  syncRoute: () => boolean,
  terminalOwnership: NodeTerminalOutputOwnership,
): Promise<boolean> {
  const current = assembled.capabilities.snapshot;
  if (
    bridge.disposed ||
    bridge.session !== session ||
    assembled.app.snapshot.state !== "active" ||
    current.route !== witness.route ||
    current.routeGeneration !== witness.routeGeneration ||
    current.epoch !== witness.epoch
  )
    return false;
  const before = assembled.app.styleEnvironment;
  if (terminalOwnership === "native") {
    updatePublicNativeStyleEnvironment(session, assembled, bridge, syncRoute);
  } else {
    // The session only paints for the host writer, so it knows nothing about the terminal.
    assembled.app.setNativeObservation(undefined);
    bridge.setStyleEnvironment(assembled.app.styleEnvironment);
  }
  const after = assembled.app.styleEnvironment;
  if (STYLE_KEYS.some((key) => before[key] !== after[key])) {
    await assembled.app.invalidate();
  }
  return true;
}

export function invalidNativeSession(reason: string): SytuiAppError {
  return new SytuiAppError({
    code: "SYTUI_APP_INVALID_STATE",
    message: "native session injection was rejected",
    remedy: "provide a live physical native session with framed output support",
    cause: reason,
  });
}
