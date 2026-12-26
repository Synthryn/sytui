import type { NativeFacadeBridgeOptions } from "./native-facade-options.ts";
import { lookupSystemPreferences } from "./env/preferences.ts";
import type { SelectionInputDecision } from "./selection-paint.ts";
import { environmentValue, processEnvironment } from "./env/env.ts";
import { logEvent, logSuppressedFailure } from "./core/logging.ts";
import { createNativeSession, isLoadedNativeSession } from "./host/native.ts";
import { routeCapturedOutput } from "./host/captured-output.ts";
import { bindNativeInlineScreen } from "./host/inline-screen.ts";
import { footerHeightRows } from "./host/screen.ts";
import { disposeNativeSessionWithRetry } from "./host/native-session-dispose.ts";
import type {
  NativeSessionHandle,
  NativeSessionOwnership,
  NativeCapabilitySnapshot,
  NativeOutputProfile,
  NativeAppliedCommit,
  NativeTerminalObservation,
  NativeTerminalModes,
  NodeTerminalApp,
  NodeTerminalOutputOwnership,
  TerminalDimensions,
} from "./host/index.ts";
import {
  attachNativeFacade,
  createNativeFacadeBridge,
  type NativeFacadeBridge,
  type trackNativeRoot,
} from "./native-facade.ts";
import type * as PublicTypes from "./public-types.ts";
import type { FrameSource, NativeSettings } from "./host-source.ts";
import type {
  SytuiAdvancedAppOptions,
  SytuiApp,
  SytuiNativeSessionInjection,
} from "./facade-types.ts";
import { SytuiAppError } from "./errors.ts";
import type { TextSelectionController } from "./controllers/index.ts";
import { retainedNativeFrame } from "./host/native-frame.ts";
import type { createNativeVectorGraphicsEvidenceSource } from "./capabilities.ts";
import type { PublicNativePointerAdmission } from "./public-interaction.ts";
import { omitUndefinedFor } from "./runtime/optional.ts";
import { colorProofHolds, dropColorProof, recordColorProof } from "./native-color-proof.ts";
import {
  createBackendRepaint,
  createBackendWatch,
  createCellSettleWatch,
} from "./native-backend-watch.ts";

type NativeVectorGraphicsEvidenceSource = ReturnType<
  typeof createNativeVectorGraphicsEvidenceSource
>;

const PUBLIC_NATIVE_SESSION_CONFIGURATIONS = new WeakSet<object>();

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

export interface PublicNativeSessionConfiguration {
  readonly sessionFactory: () => NativeSessionHandle;
  readonly sessionOwnership: NativeSessionOwnership;
  readonly terminalOwnership: NodeTerminalOutputOwnership;
  readonly observation?: NativeTerminalObservation;
  readonly disposeIfUnstarted?: () => void;
  readonly markHandedOff?: (session: NativeSessionHandle) => void;
}

function ownedConfiguration<Configuration extends PublicNativeSessionConfiguration>(
  configuration: Configuration,
): Configuration {
  Object.freeze(configuration);
  PUBLIC_NATIVE_SESSION_CONFIGURATIONS.add(configuration);
  return configuration;
}

export function publicNativeTerminalOwnership(injection: unknown): NodeTerminalOutputOwnership {
  if (injection === undefined) return "host";
  if (!isNativeSessionFactory(injection)) {
    if (isHeadlessProvenance(injection)) {
      throw invalidNativeSession(
        "the injected native session is headless and cannot own physical terminal output",
      );
    }
    if (isLoadedNativeSession(injection)) validateNativeSession(injection);
  }
  return "native";
}

/** Environment keys that describe the process terminal without replacing it. */
const DESCRIPTIVE_ENVIRONMENT_KEYS = new Set(["conptyBuild", "hyperlinks", "textSizing"]);

/** The environment keys that replace something about the process terminal. */
function terminalCustomizations(
  environment: SytuiAdvancedAppOptions["environment"],
): readonly string[] {
  if (environment === undefined) return [];
  return Object.keys(environment).filter((key) => !DESCRIPTIVE_ENVIRONMENT_KEYS.has(key));
}

const lostPixelReasons = new Set<string>();

/** Under `sytui dev`, say why pixels stopped once the application has given the screen back. */
function reportLostPixelsInDevelopment(reason: string | null): void {
  if (reason === null || environmentValue("SYTUI_DEV") !== "1") return;
  if (lostPixelReasons.size === 0) {
    process.once("exit", () => {
      for (const lost of lostPixelReasons)
        process.stderr.write(`sytui dev: pixels stopped, drawing cells: ${lost}\n`);
    });
  }
  lostPixelReasons.add(reason);
}

/** Why an app gets no native session of its own, or `null` when it does. Option names only. */
function nativeSessionSkipReason(advanced: SytuiAdvancedAppOptions | undefined): string | null {
  if (advanced?.nativeSession !== undefined) return "option nativeSession";
  if (advanced?.input !== undefined) return "option input";
  if (advanced?.output !== undefined) return "option output";
  const custom = terminalCustomizations(advanced?.environment);
  if (custom.length > 0) return `option environment.${custom.join(", environment.")}`;
  if (!process.stdin.isTTY) return "stdin is not a terminal";
  if (!process.stdout.isTTY) return "stdout is not a terminal";
  if ((environmentValue("TERM") ?? "").trim().toLowerCase() === "dumb") return "TERM=dumb";
  return null;
}

/**
 * Default an interactive app on the process terminal to native-owned output, the only route that
 * can prove and use Kitty graphics. Injected streams, explicit sessions, non-TTY processes and
 * custom environments (beyond `hyperlinks` or `textSizing`, which `run()` declares) keep their
 * route; a native session that cannot be created degrades to the host-writer path.
 */
export function withDefaultNativeSession(
  advanced: SytuiAdvancedAppOptions | undefined,
  settings: NativeSettings = {},
): SytuiAdvancedAppOptions | undefined {
  const skipped = nativeSessionSkipReason(advanced);
  if (skipped !== null) {
    logEvent("info", "sytui.native.session-skipped", { reason: skipped });
    return advanced;
  }
  let session: NativeSessionHandle;
  try {
    session = createNativeSession(
      advanced?.screenMode === "split-footer"
        ? { ...settings, splitFooterRows: footerHeightRows(advanced.footerHeight) }
        : settings,
    );
  } catch (error: unknown) {
    logSuppressedFailure("sytui.native.probe-session-failed", error);
    return advanced;
  }
  if (session.headless !== false) {
    logEvent("info", "sytui.native.session-skipped", { reason: "the native session is headless" });
    disposeNativeSessionWithRetry(session);
    return advanced;
  }
  return { ...advanced, nativeSession: () => session };
}

/**
 * The default headless session boundary, reporting the session it creates to `onSession`, which
 * `@synthryn/sytui/testing` uses to reach the test-only motion clock. The configuration is its own
 * factory so that it types as an injection; the registry is checked before it is ever called.
 */
export function observedHeadlessNativeSession(
  onSession: (session: NativeSessionHandle) => void,
): SytuiNativeSessionInjection {
  const sessionFactory = (): NativeSessionHandle => {
    const session = createNativeSession({ headless: true });
    onSession(session);
    return session;
  };
  return ownedConfiguration(
    Object.assign(sessionFactory, {
      sessionFactory,
      sessionOwnership: "app" as const,
      terminalOwnership: "host" as const,
    }),
  );
}

/** Resolve one bounded native-session boundary for a public app. */
export function resolvePublicNativeSession(injection: unknown): PublicNativeSessionConfiguration {
  if (isPublicNativeSessionConfiguration(injection)) return injection;
  if (injection === undefined) {
    return ownedConfiguration({
      sessionFactory: () => createNativeSession({ headless: true }),
      sessionOwnership: "app" as const,
      terminalOwnership: "host" as const,
    });
  }
  if (!isNativeSessionFactory(injection)) {
    validateNativeSession(injection);
    const observation = nativeObservation(injection);
    return ownedConfiguration({
      sessionFactory: () => injection,
      sessionOwnership: "caller" as const,
      terminalOwnership: "native" as const,
      observation,
    });
  }
  let created = false;
  let session: NativeSessionHandle | null = null;
  let handedOff = false;
  let disposed = false;
  return ownedConfiguration({
    sessionFactory: (): NativeSessionHandle => {
      if (created) {
        throw new SytuiAppError({
          code: "SYTUI_APP_INVALID_STATE",
          message: "native session factory was invoked more than once",
          remedy: "provide one native session factory per application instance",
        });
      }
      created = true;
      const candidate = injection();
      try {
        validateNativeSession(candidate);
      } catch (cause: unknown) {
        disposeInvalidNativeSession(candidate);
        throw cause;
      }
      session = candidate;
      return candidate;
    },
    sessionOwnership: "app" as const,
    terminalOwnership: "native" as const,
    disposeIfUnstarted: () => {
      if (handedOff || disposed || session === null) return;
      disposeNativeSessionWithRetry(session);
      disposed = true;
    },
    markHandedOff: () => {
      handedOff = true;
    },
  });
}

function nativeObservation(session: NativeSessionHandle): NativeTerminalObservation {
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

function isPublicNativeSessionConfiguration(
  value: unknown,
): value is PublicNativeSessionConfiguration {
  return (typeof value === "object" && value !== null) || typeof value === "function"
    ? PUBLIC_NATIVE_SESSION_CONFIGURATIONS.has(value)
    : false;
}

function validateNativeSession(value: unknown): asserts value is NativeSessionHandle {
  if (!isLoadedNativeSession(value)) {
    throw invalidNativeSession("the injected value is not a loaded native session");
  }
  if (value.headless !== false) {
    throw invalidNativeSession(
      "the injected native session is headless and cannot own physical terminal output",
    );
  }
  if (
    typeof value.lastAppliedCommit !== "function" ||
    typeof value.peekOutputWithProvenance !== "function" ||
    typeof value.drainOutputWithProvenance !== "function"
  ) {
    throw invalidNativeSession("the injected native session lacks framed output support");
  }
  try {
    if (value.isDisposed()) {
      throw invalidNativeSession("the injected native session is already disposed");
    }
  } catch (cause: unknown) {
    if (cause instanceof SytuiAppError) throw cause;
    throw invalidNativeSession("the injected native session disposal state was unreadable");
  }
}

function disposeInvalidNativeSession(value: unknown): void {
  if (value === null || typeof value !== "object") return;
  try {
    if (
      "isDisposed" in value &&
      isNativeNoArgMethod(value.isDisposed) &&
      value.isDisposed.call(value) === true
    ) {
      return;
    }
    if ("dispose" in value && isNativeNoArgMethod(value.dispose)) value.dispose.call(value);
  } catch {
    // The original injection error remains the public failure.
  }
}

type NativeNoArgMethod = (this: object) => unknown;

function isNativeNoArgMethod(value: unknown): value is NativeNoArgMethod {
  return typeof value === "function";
}

function isNativeSessionFactory(value: unknown): value is () => unknown {
  return typeof value === "function";
}

function isHeadlessProvenance(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  try {
    return Reflect.get(value, "headless") === true;
  } catch {
    // A throwing getter means the value is not headless provenance.
    return false;
  }
}

function invalidNativeSession(reason: string): SytuiAppError {
  return new SytuiAppError({
    code: "SYTUI_APP_INVALID_STATE",
    message: "native session injection was rejected",
    remedy: "provide a live physical native session with framed output support",
    cause: reason,
  });
}

/** Disposes the bridge on host close, leaving a retained disposal failure to the outer lifecycle. */
async function disposeNativeBridge<State>(
  bridge: NativeFacadeBridge<State>,
  nativeVectorGraphicsEvidence: NativeVectorGraphicsEvidenceSource,
): Promise<void> {
  // A disposal failure belongs in the facade's close report: it must not stop the physical host
  // from detaching its stream listeners and flow state.
  try {
    await bridge.dispose();
  } catch (cause: unknown) {
    // Only a failure the bridge retained can reach that report.
    if (bridge.lastError === null) throw cause;
  } finally {
    nativeVectorGraphicsEvidence.bindSession(null);
  }
}

interface PublicNativeBridgeInput<State> {
  readonly source: FrameSource<State>;
  readonly dimensions: TerminalDimensions;
  readonly trackedRoot: ReturnType<typeof trackNativeRoot>;
  readonly assembled: NodeTerminalApp<State, PublicTypes.UIElement>;
  readonly suppressNativeResize: (operation: () => Promise<void>) => Promise<void>;
  readonly setNativePointerInputAdmission: (
    admitted: boolean,
    admission?: PublicNativePointerAdmission | null,
  ) => void;
  readonly consumeInterrupts: boolean;
  readonly theme: PublicTypes.SytuiTheme | undefined;
  readonly styleEnvironment: Readonly<PublicTypes.StyleEnvironment> | undefined;
  readonly nativeSession: PublicNativeSessionConfiguration;
  readonly nativeVectorGraphicsEvidence: NativeVectorGraphicsEvidenceSource;
  readonly textSelection?: TextSelectionController | undefined;
  readonly onAcceptedAppliedCommit?: ((commit: NativeAppliedCommit | null) => void) | undefined;
  readonly onAcceptedMotionCommit?: ((commit: NativeAppliedCommit) => void) | undefined;
  readonly onNativeWake: () => void;
  readonly onSessionLease?: ((session: NativeSessionHandle) => void) | undefined;
}

function createPublicNativeBridge<State>({
  source,
  dimensions,
  trackedRoot,
  assembled,
  suppressNativeResize,
  setNativePointerInputAdmission: updateNativePointerInputAdmission,
  consumeInterrupts,
  theme,
  styleEnvironment,
  nativeSession,
  nativeVectorGraphicsEvidence,
  textSelection,
  onAcceptedAppliedCommit,
  onAcceptedMotionCommit,
  onNativeWake,
  onSessionLease,
}: PublicNativeBridgeInput<State>): NativeFacadeBridge<State> {
  let stopCapturedRoute: (() => Promise<void>) | null = null;
  let nativeBridge: NativeFacadeBridge<State> | null = null;
  let closed = false;
  const updateStyleEnvironment = (session: NativeSessionHandle): void =>
    updatePublicNativeStyleEnvironment(
      session,
      assembled,
      nativeBridge,
      nativeVectorGraphicsEvidence.syncRoute,
    );
  nativeBridge = createNativeFacadeBridge(
    omitUndefinedFor({
      source,
      viewport: dimensions,
      rootCommitSource: trackedRoot,
      interaction: assembled.interaction,
      routeGeneration: assembled.session.snapshot.routeGeneration,
      sessionFactory: nativeSession.sessionFactory,
      sessionOwnership: nativeSession.sessionOwnership,
      nativeOutputOwnership: nativeSession.terminalOwnership,
      onAcceptedAppliedCommit,
      onAcceptedMotionCommit,
      onNativeWake,
      onSessionLease: (session) => {
        if (nativeSession.terminalOwnership === "native") {
          nativeVectorGraphicsEvidence.bindSession(session);
          const refresh = (): void => {
            if (!closed) updateStyleEnvironment(session);
          };
          if (assembled.selection.route === "ssh") assembled.app.setBeforeRender(refresh);
          else assembled.app.setBeforeFirstRender(refresh);
          // A session that only paints for the host writer cannot write to the terminal.
          bindNativeInlineScreen(assembled.inline, session);
          stopCapturedRoute = routeSplitFooterOutput(assembled, session);
        }
        onSessionLease?.(session);
        nativeSession.markHandedOff?.(session);
      },
      onSessionLeaseFailure: () => {
        closed = true;
        nativeVectorGraphicsEvidence.bindSession(null);
        nativeSession.disposeIfUnstarted?.();
      },
      profile: nativeOutputProfile(nativeSession.observation, assembled.selection.profile),
      capabilitySnapshot: () =>
        currentNativeCapabilitySnapshot(assembled, nativeVectorGraphicsEvidence.syncRoute),
      modes: assembled.selection.modes satisfies NativeTerminalModes,
      ...publicSelectionOptions(textSelection, source),
      consumeInterrupts,
      inputIngressHost: assembled.host,
      selectionPaintHost: {
        app: assembled.app.app,
        host: assembled.host,
        interaction: assembled.interaction,
      },
      setNativePointerInputAdmission: (admitted, suppressHostParsedPointers = false) =>
        setNativePointerAdmissionForCurrentRoute(
          assembled,
          nativeSession.terminalOwnership,
          updateNativePointerInputAdmission,
          admitted,
          suppressHostParsedPointers,
        ),
      suppressNativeResize,
      renderDimensions: () => currentRenderDimensions(assembled, dimensions),
      ...(theme === undefined ? {} : { theme }),
      ...(styleEnvironment === undefined ? {} : { styleEnvironment }),
      nativeOutputAuthority: true,
      ...(nativeSession.terminalOwnership === "host"
        ? {
            onOutput: (bytes: Uint8Array, watermark) =>
              nativeBridge?.writeSelectionPaint(bytes, watermark) ??
              assembled.host.writeNativeOutput(bytes, watermark),
          }
        : {}),
      onNativeRootPrepared: assembled.host.stageNativeOutputCorrelation,
      onNativeRootAborted: assembled.host.cancelNativeOutputCorrelation,
      onNativeOutputReady: () => assembled.host.markNativeOutputReady(),
      onNativeOutputCorrelation: assembled.host.bindNativeOutputCorrelation,
      onNativeOutputComplete: (watermark) => {
        if (nativeBridge?.completeSelectionPaint(watermark) !== true)
          assembled.host.acknowledgeNativeOutput(watermark);
      },
      onError: (error) => {
        closed = true;
        nativeVectorGraphicsEvidence.bindSession(null);
        assembled.host.rejectNativeOutputAuthority(error);
      },
    }),
  );
  const bridge = nativeBridge;
  assembled.host.enableNativeOutputAuthority();
  assembled.host.deferNativeOutputBarriers();
  assembled.host.attachNativeOutputAuthority(() => bridge.start());
  assembled.app.setBeforeHostClose(async () => {
    closed = true;
    nativeSession.disposeIfUnstarted?.();
    // Rows already sent have to reach the session before it goes.
    await stopCapturedRoute?.();
    await disposeNativeBridge(bridge, nativeVectorGraphicsEvidence);
  });
  return bridge;
}

function currentRenderDimensions<State>(
  assembled: NodeTerminalApp<State, PublicTypes.UIElement>,
  initial: TerminalDimensions,
): TerminalDimensions {
  return (
    sessionRenderDimensions(assembled.session.snapshot) ??
    assembled.interaction.snapshot.viewport ??
    initial
  );
}

// The native side owns the terminal, so captured rows go above the footer through it.
function routeSplitFooterOutput<State>(
  assembled: NodeTerminalApp<State, PublicTypes.UIElement>,
  session: NativeSessionHandle,
): (() => Promise<void>) | null {
  return assembled.session.snapshot.screenMode === "split-footer"
    ? routeCapturedOutput((rows) => session.writeAbove?.(rows))
    : null;
}

function currentNativeCapabilitySnapshot<State>(
  assembled: NodeTerminalApp<State, PublicTypes.UIElement>,
  syncRoute: () => boolean,
): NativeCapabilitySnapshot {
  const snapshot = assembled.capabilities.snapshot;
  syncRoute();
  return Object.freeze({
    route: snapshot.route,
    routeGeneration: snapshot.routeGeneration,
    evidence: snapshot.capabilities.evidence,
  });
}

function updatePublicNativeStyleEnvironment<State>(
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

function nativeOutputProfile(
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

function sessionRenderDimensions(
  snapshot: unknown,
): Readonly<{ readonly columns: number; readonly rows: number }> | null {
  if (snapshot === null || typeof snapshot !== "object") return null;
  try {
    const geometry = Reflect.get(snapshot, "geometry") as unknown;
    if (geometry === null || typeof geometry !== "object") return null;
    const columns = Reflect.get(geometry, "renderWidth") as unknown;
    const rows = Reflect.get(geometry, "renderHeight") as unknown;
    if (
      typeof columns !== "number" ||
      !Number.isSafeInteger(columns) ||
      columns <= 0 ||
      typeof rows !== "number" ||
      !Number.isSafeInteger(rows) ||
      rows <= 0
    ) {
      return null;
    }
    return Object.freeze({ columns, rows });
  } catch {
    // A throwing getter means the size is unreadable.
    return null;
  }
}

export interface PublicNativeAppOptions<State> {
  readonly assembled: NodeTerminalApp<State, PublicTypes.UIElement>;
  readonly consumeInterrupts: boolean;
  readonly dimensions: TerminalDimensions;
  readonly interaction: SytuiApp<State>;
  readonly nativeSession: unknown;
  readonly styleEnvironment: Readonly<PublicTypes.StyleEnvironment> | undefined;
  readonly source: FrameSource<State>;
  readonly suppressNativeResize: (operation: () => Promise<void>) => Promise<void>;
  readonly setNativePointerInputAdmission: (
    admitted: boolean,
    admission?: PublicNativePointerAdmission | null,
  ) => void;
  readonly theme: PublicTypes.SytuiTheme | undefined;
  readonly trackedRoot: ReturnType<typeof trackNativeRoot>;
  readonly nativeVectorGraphicsEvidence: NativeVectorGraphicsEvidenceSource;
  readonly onAcceptedAppliedCommit?: (commit: NativeAppliedCommit | null) => void;
  readonly onAcceptedMotionCommit?: (commit: NativeAppliedCommit) => void;
  /** Called once the app holds its native session lease. */
  readonly onSessionLease?: (session: NativeSessionHandle) => void;
  readonly textSelection?: TextSelectionController;
}

function setNativePointerAdmissionForCurrentRoute<State>(
  assembled: NodeTerminalApp<State, PublicTypes.UIElement>,
  owner: NodeTerminalOutputOwnership,
  update: (admitted: boolean, admission?: PublicNativePointerAdmission | null) => void,
  admitted: boolean,
  suppressHostParsedPointers: boolean,
): void {
  const snapshot = assembled.capabilities.snapshot;
  update(admitted, {
    owner,
    lease: suppressHostParsedPointers
      ? "unacknowledged"
      : owner === "native" && admitted
        ? "acknowledged"
        : "not-required",
    route: {
      route: snapshot.route,
      routeGeneration: snapshot.routeGeneration,
      epoch: snapshot.epoch,
    },
  });
}

const STYLE_KEYS = ["colorDepth", "noColor", "colorScheme", "reducedMotion", "contrast"] as const;

async function refreshStyleEnvironment<State>(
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

function rejectWhileActive<State>(
  assembled: NodeTerminalApp<State, PublicTypes.UIElement>,
  cause: unknown,
): void {
  if (assembled.app.snapshot.state === "active") assembled.host.rejectNativeOutputAuthority(cause);
}

export function attachPublicNativeApp<State>(options: PublicNativeAppOptions<State>): Readonly<{
  readonly app: SytuiApp<State>;
  readonly forceNativeFullFrameAfterNextRoot: () => void;
  readonly refreshAfterNativeRead: () => void;
  readonly repaint: () => void;
  readonly requestSelectionPaint: (decision: SelectionInputDecision) => void;
  readonly resize: (columns: number, rows: number) => void;
}> {
  const noteCells = createCellSettleWatch(() => options.nativeVectorGraphicsEvidence.refresh());
  const nativeSession = resolvePublicNativeSession(options.nativeSession);
  let firstFrameChecked = false;
  const backendWatch = createBackendWatch(
    () => backendRepaint.check(),
    () => bridge.disposed || backendRepaint.rendersKitty(),
  );
  const bridge = createPublicNativeBridge({
    source: options.source,
    dimensions: options.dimensions,
    trackedRoot: options.trackedRoot,
    assembled: options.assembled,
    suppressNativeResize: options.suppressNativeResize,
    setNativePointerInputAdmission: options.setNativePointerInputAdmission,
    consumeInterrupts: options.consumeInterrupts,
    theme: options.theme,
    styleEnvironment: options.styleEnvironment,
    nativeSession,
    nativeVectorGraphicsEvidence: options.nativeVectorGraphicsEvidence,
    textSelection: options.textSelection,
    onAcceptedAppliedCommit: (commit) => {
      // A terminal that never answers sends no read; its pending first frame still settles.
      if (commit !== null && !firstFrameChecked) {
        firstFrameChecked = true;
        backendWatch.afterFirstFrame();
        // Asked after the first frame, so it never delays the start.
        void lookupSystemPreferences(processEnvironment()).then(() => refreshStyle());
      }
      if (commit !== null) backendRepaint.check();
      options.nativeVectorGraphicsEvidence.refresh();
      options.onAcceptedAppliedCommit?.(commit);
    },
    onAcceptedMotionCommit: options.onAcceptedMotionCommit,
    onNativeWake: () => backendRepaint.check(),
    onSessionLease: options.onSessionLease,
  });
  const pendingRefreshes = new Map<string, Promise<void>>();
  let styledColors: string | null = null;
  const refreshStyle = (colors: string | null = null): void => {
    const assembled = options.assembled;
    const session = bridge.session;
    if (bridge.disposed || session === null || assembled.app.snapshot.state !== "active") return;
    const witness = assembled.capabilities.snapshot;
    const key = JSON.stringify([witness.route, witness.routeGeneration, witness.epoch]);
    if (pendingRefreshes.has(key)) return;
    const refresh = bridge
      .whenIdle()
      .then(() =>
        refreshStyleEnvironment(
          session,
          assembled,
          bridge,
          witness,
          options.nativeVectorGraphicsEvidence.syncRoute,
          nativeSession.terminalOwnership,
        ),
      )
      .then((refreshed) => {
        if (refreshed) styledColors = colors;
        return undefined;
      })
      .catch((cause: unknown) => rejectWhileActive(assembled, cause))
      .finally(() => {
        pendingRefreshes.delete(key);
      });
    pendingRefreshes.set(key, refresh);
  };
  const backendRepaint = createBackendRepaint({
    bridge,
    app: options.assembled.app,
    onObserved: (observed) => {
      reportLostPixelsInDevelopment(observed.graphicsLossReason);
      noteCells(observed.graphicsProof === "cells");
      // Over SSH every read refreshes the style; here only the terminal's late colour answers can.
      const depth = observed.colorDepth ?? null;
      const scheme = observed.colorScheme ?? null;
      const colors = depth === null && scheme === null ? null : `${depth} ${scheme}`;
      if (options.assembled.selection.route !== "ssh" && colors !== styledColors)
        refreshStyle(colors);
    },
    onError: (cause) => rejectWhileActive(options.assembled, cause),
  });
  return Object.freeze({
    app: attachNativeFacade(options.interaction, bridge),
    requestSelectionPaint: bridge.requestSelectionPaint.bind(bridge),
    forceNativeFullFrameAfterNextRoot: (): void => {
      // Job-control resume: the terminal may be another one, so the color proof is made again.
      dropColorProof(options.assembled.app);
      bridge.forceNativeFullFrameAfterNextRoot();
    },
    repaint: bridge.repaint.bind(bridge),
    refreshAfterNativeRead: (): void => {
      backendWatch.afterRead();
      if (options.assembled.selection.route === "ssh") refreshStyle();
    },
    resize: (columns: number, rows: number): void => {
      if (
        nativeSession.terminalOwnership === "native" &&
        options.assembled.selection.route === "ssh"
      ) {
        dropColorProof(options.assembled.app);
        options.assembled.app.setNativeObservation(CONSERVATIVE_NATIVE_OBSERVATION);
        bridge.setStyleEnvironment(options.assembled.app.styleEnvironment);
      }
      bridge.resize(columns, rows);
    },
  });
}

export function publicSelectionOptions(
  controller: TextSelectionController | undefined,
  source: Readonly<{ getSnapshot: () => unknown }>,
): Pick<NativeFacadeBridgeOptions<unknown>, "selection" | "selectionFrame" | "selectionDragging"> {
  if (controller === undefined) return {};
  let frameSource: unknown;
  return {
    selection: () => controller.snapshot.selection ?? undefined,
    selectionDragging: () => controller.snapshot.dragging,
    selectionFrame: (frame, paint) => {
      if (paint !== undefined) {
        paint.admitFrame(frame, controller);
        return;
      }
      const current = source.getSnapshot();
      const sameSource = current === frameSource;
      frameSource = current;
      // Pressing a focusable row republishes the frame for its own focus change. Only a source
      // update ends a drag; the next frame set after release carries the settled geometry.
      if (controller.snapshot.dragging && sameSource) return;
      // The controller reads the frame at the next gesture, which may be after native dropped
      // its tables; selection then has no frame until the next commit delivers one.
      controller.setFrameSource(() => retainedNativeFrame(frame));
    },
  };
}
