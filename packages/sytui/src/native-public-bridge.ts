import type { NativeFacadeBridgeOptions } from "./native-facade-options.ts";
import { lookupSystemPreferences } from "./env/preferences.ts";
import type { SelectionInputDecision } from "./selection-paint.ts";
import { environmentValue, processEnvironment, type Environment } from "./env/env.ts";
import { followScreen } from "./settled.ts";
import { logEvent, logSuppressedFailure } from "./core/logging.ts";
import { createNativeSession, isLoadedNativeSession } from "./host/native.ts";
import { routeCapturedOutput } from "./host/captured-output.ts";
import type { CaptureRoute } from "./host/captured-rows.ts";
import { bindNativeInlineScreen } from "./host/inline-screen.ts";
import { footerHeightRows } from "./host/screen.ts";
import { rejectUnsupportedNodeScreenMode } from "./host/terminal-assembly-validation.ts";
import { disposeNativeSessionWithRetry } from "./host/native-session-dispose.ts";
import type {
  NativeSessionHandle,
  NativeSessionOwnership,
  NativeCapabilitySnapshot,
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
  type FinishOutput,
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
import { tmuxPicturesHint } from "./terminal-services/tmux-pictures.ts";
import type { TextSelectionController } from "./controllers/index.ts";
import type { TextSelectionScroller } from "./controllers/text-selection-scroll.ts";
import type { TextSelectionSourceLookup } from "./controllers/text-selection-source.ts";
import { retainedNativeFrame } from "./host/native-frame.ts";
import type { createNativeVectorGraphicsEvidenceSource } from "./capabilities.ts";
import type { PublicNativePointerAdmission } from "./public-interaction.ts";
import { omitUndefinedFor } from "./runtime/optional.ts";
import { dropColorProof } from "./native-color-proof.ts";
import {
  CONSERVATIVE_NATIVE_OBSERVATION,
  invalidNativeSession,
  nativeObservation,
  nativeOutputProfile,
  refreshStyleEnvironment,
  updatePublicNativeStyleEnvironment,
} from "./native-style-environment.ts";
import { createBackendRepaint, createBackendWatch } from "./native-backend-watch.ts";

type NativeVectorGraphicsEvidenceSource = ReturnType<
  typeof createNativeVectorGraphicsEvidenceSource
>;

const PUBLIC_NATIVE_SESSION_CONFIGURATIONS = new WeakSet<object>();

export interface PublicNativeSessionConfiguration {
  readonly sessionFactory: () => NativeSessionHandle;
  readonly sessionOwnership: NativeSessionOwnership;
  readonly terminalOwnership: NodeTerminalOutputOwnership;
  readonly observation?: NativeTerminalObservation;
  /** The session lays out for pictures it never draws: the app answers as on the pixel route. */
  readonly previewsPixelRoute?: boolean;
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

const developmentNotes = new Set<string>();

/** Under `sytui dev`, say this once the application has given the screen back. */
function noteInDevelopment(note: string): void {
  if (environmentValue("SYTUI_DEV") !== "1") return;
  if (developmentNotes.size === 0) {
    process.once("exit", () => {
      for (const line of developmentNotes) process.stderr.write(`sytui dev: ${line}\n`);
    });
  }
  developmentNotes.add(note);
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
  onCreated?: (session: NativeSessionHandle) => void,
): SytuiAdvancedAppOptions | undefined {
  const skipped = nativeSessionSkipReason(advanced);
  if (skipped !== null) {
    // Such a terminal is drawn once, at the end, so a person watching is told why nothing shows.
    if (skipped === "TERM=dumb") {
      process.stdout.write(
        "This terminal cannot show a live screen; the last one is printed when the app ends.\n",
      );
    }
    logEvent("info", "sytui.native.session-skipped", { reason: skipped });
    return advanced;
  }
  // Refused before a session takes the terminal, so the message stays on the normal screen.
  rejectUnsupportedNodeScreenMode(advanced ?? {}, "native");
  let session: NativeSessionHandle;
  try {
    session = createNativeSession(
      advanced?.screenMode === "split-footer"
        ? {
            ...settings,
            splitFooterRows: footerHeightRows(advanced.footerHeight),
            splitFooterAnchorCursor: advanced.footerAnchor === "cursor",
            splitFooterClearOnExit: advanced.exitFooter === "clear",
            splitFooterRebuild: advanced.resizeScrollback === "rebuild",
          }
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
  const hint = tmuxPicturesHint(processEnvironment(), settings.renderer);
  if (hint !== null) noteInDevelopment(hint);
  onCreated?.(session);
  return { ...advanced, nativeSession: () => session };
}

/**
 * The default headless session boundary, reporting the session it creates to `onSession`, which
 * `@synthryn/sytui/testing` uses to reach the test-only motion clock. The configuration is its own
 * factory so that it types as an injection; the registry is checked before it is ever called.
 */
export function observedHeadlessNativeSession(
  onSession: (session: NativeSessionHandle) => void,
  previewsPixelRoute: boolean,
): SytuiNativeSessionInjection {
  const sessionFactory = (): NativeSessionHandle => {
    const session = createNativeSession({
      headless: true,
      ...(previewsPixelRoute ? { previewPictureLayout: true } : {}),
    });
    onSession(session);
    return session;
  };
  return ownedConfiguration(
    Object.assign(sessionFactory, {
      sessionFactory,
      sessionOwnership: "app" as const,
      terminalOwnership: "host" as const,
      previewsPixelRoute,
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

function selectionPaintHost<State>({
  app,
  host,
  interaction,
}: NodeTerminalApp<State, PublicTypes.UIElement>) {
  return { app: app.app, host, interaction };
}

interface PublicNativeBridgeInput<State> {
  readonly variables: Environment | undefined;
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
  readonly capturedRows?: CapturedRowsSink | undefined;
  readonly onNativeWake: () => void;
  readonly onSessionLease?: ((session: NativeSessionHandle) => void) | undefined;
}

function createPublicNativeBridge<State>({
  variables,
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
  capturedRows,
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
      variables,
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
          stopCapturedRoute = routeSplitFooterOutput(assembled, capturedRows);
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
      ...publicSelectionOptions(textSelection, source, source.direct),
      consumeInterrupts,
      inputIngressHost: assembled.host,
      selectionPaintHost: selectionPaintHost(assembled),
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

/** The size the app is laid out at: an auto footer keeps its cap, not the rows it uses now. */
function currentRenderDimensions<State>(
  assembled: NodeTerminalApp<State, PublicTypes.UIElement>,
  initial: TerminalDimensions,
): TerminalDimensions {
  const { columns } =
    sessionRenderDimensions(assembled.session.snapshot) ??
    assembled.interaction.snapshot.viewport ??
    initial;
  return { columns, rows: assembled.app.layout.rows() };
}

// The native side owns the terminal, so captured rows go above the footer through it.
function routeSplitFooterOutput<State>(
  assembled: NodeTerminalApp<State, PublicTypes.UIElement>,
  sink: CapturedRowsSink | undefined,
): (() => Promise<void>) | null {
  if (assembled.session.snapshot.screenMode !== "split-footer") return null;
  const end = routeCapturedOutput(
    sink?.write ?? ((rows, underway) => assembled.inline.writeAbove(rows, underway)),
  );
  return sink === undefined ? end : () => sink.finish(end());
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

/** Writes captured output above a split footer in turn with the app's other rows. */
export interface CapturedRowsSink {
  readonly write: CaptureRoute;
  /** Waits for `ended`, the end of what was written, without holding a close up. */
  readonly finish: (ended: Promise<void>) => Promise<void>;
}

export interface PublicNativeAppOptions<State> {
  /** What describes the terminal of an app that is not on the process's own. */
  readonly variables?: Environment;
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
  /** Awaited before the app closes. */
  readonly finishOutput?: FinishOutput;
  readonly capturedRows?: CapturedRowsSink;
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
  const nativeSession = resolvePublicNativeSession(options.nativeSession);
  let firstFrameChecked = false;
  const backendWatch = createBackendWatch(
    () => backendRepaint.check(),
    () => bridge.disposed || backendRepaint.rendersKitty(),
  );
  const bridge = createPublicNativeBridge({
    variables: options.variables,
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
        if (options.variables === undefined)
          void lookupSystemPreferences(processEnvironment()).then(() => refreshStyle());
      }
      if (commit !== null) backendRepaint.check();
      options.nativeVectorGraphicsEvidence.refresh();
      options.onAcceptedAppliedCommit?.(commit);
    },
    onAcceptedMotionCommit: options.onAcceptedMotionCommit,
    onNativeWake: () => backendRepaint.check(),
    onSessionLease: options.onSessionLease,
    capturedRows: options.capturedRows,
  });
  const answers = options.nativeVectorGraphicsEvidence;
  answers.subscribe(() => bridge.terminalAnswered(answers.replies()));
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
      if (observed.graphicsLossReason !== null) {
        noteInDevelopment(`pixels stopped, drawing cells: ${observed.graphicsLossReason}`);
      }
      // A proof that needs no repaint is followed by no commit, so the app hears of it here.
      options.nativeVectorGraphicsEvidence.refresh();
      // Over SSH every read refreshes the style; here only the terminal's late colour answers can.
      const depth = observed.colorDepth ?? null;
      const scheme = observed.colorScheme ?? null;
      const colors = depth === null && scheme === null ? null : `${depth} ${scheme}`;
      if (options.assembled.selection.route !== "ssh" && colors !== styledColors)
        refreshStyle(colors);
    },
    onError: (cause) => rejectWhileActive(options.assembled, cause),
  });
  const app = attachNativeFacade(options.interaction, bridge, options.finishOutput);
  followScreen(app, () => bridge.session?.terminalObservation?.call(bridge.session) ?? null);
  return Object.freeze({
    app,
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
  direct?: Readonly<{
    sourceTextOf?: TextSelectionSourceLookup;
    events?: Readonly<{ selectionScroller?: TextSelectionScroller | undefined }>;
  }>,
): Pick<NativeFacadeBridgeOptions<unknown>, "selection" | "selectionFrame" | "selectionDragging"> {
  if (controller === undefined) return {};
  let frameSource: unknown;
  controller.setSource(direct?.sourceTextOf);
  controller.setScroller(direct?.events?.selectionScroller);
  return {
    // A press that has not moved only anchors a drag, so there is nothing to mark yet.
    selection: () => {
      const { clicked, selection } = controller.snapshot;
      return clicked ? undefined : (selection ?? undefined);
    },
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
      if (controller.holdDragFrame(() => retainedNativeFrame(frame))) return;
      if (controller.snapshot.dragging && sameSource) return;
      // The controller reads the frame at the next gesture, which may be after native dropped
      // its tables; selection then has no frame until the next commit delivers one.
      controller.setFrameSource(() => retainedNativeFrame(frame));
    },
  };
}
