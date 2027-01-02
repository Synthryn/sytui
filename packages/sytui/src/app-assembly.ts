import { logEvent } from "./core/logging.ts";
import type { HandlerErrorReporter } from "./runtime/handler-error-reporter.ts";
import { suspendWithRows } from "./host/captured-output.ts";
import { appTerminalLoan } from "./app-terminal-loan.ts";
import type { InterruptDecision } from "./host/terminal-loan.ts";
import { createSelectionInputRelay } from "./selection-paint.ts";
import { createNodeTerminalApp } from "./host/terminal-factory.ts";
import { streamIsTTY } from "./host/stdio-utils.ts";
import { footerHeightRows } from "./host/screen.ts";
import { reclaimNativeConsole } from "./host/native-loader.ts";
import { allowNativePictureWait } from "./host/native-session-runtime-private.ts";
import { readSizeAgain } from "./host/resize-source.ts";
import { normalizeTerminalResourceProfile } from "./host/resource-profile.ts";
import {
  DEFAULT_TERMINAL_DIMENSIONS,
  parseTerminalDimensions,
  readStreamDimensions,
} from "./host/platform-adapter.ts";
import type {
  InputLimits,
  InputInteractionHostOptions,
  InputInteractionArtifactSnapshot,
  NativeAppliedCommit,
  NodeHostReadReceipt,
  NodeTerminalApp,
  NodeTerminalOutputOwnership,
  StdioJobControlSignalSource,
  StdioInputStream,
  NativeSessionHandle,
  StdioOutputStream,
  TerminalDimensions,
  createFacadeInteractionHost,
} from "./host/index.ts";
import {
  bindAssembledPublicApp,
  bindJobControlCallbacks,
  type createInterruptLifecycle,
  type SytuiInteractionLifecycle,
} from "./app-lifecycle.ts";
import { createNativeVectorGraphicsEvidenceSource } from "./capabilities.ts";
import { CONSERVATIVE_NATIVE_OBSERVATION } from "./native-style-environment.ts";
import type { DirectInputHooks } from "./direct-event-types.ts";
import type { TextSelectionController } from "./controllers/index.ts";
import { createActionInteractionOptions } from "./input-binding.ts";
import {
  attachPublicNativeApp,
  type PublicNativeAppOptions,
  publicNativeTerminalOwnership,
  resolvePublicNativeSession,
  type PublicNativeSessionConfiguration,
} from "./native-public-bridge.ts";
import type { trackNativeRoot } from "./native-facade.ts";
import { mirrorBoundInputFocusAfterInput } from "./input-focus-mirror.ts";
import { hasUnclaimedControlKey } from "./screen-repaint.ts";
import { createPublicInteraction } from "./public-interaction.ts";
import {
  DEFAULT_FOOTER_HEIGHT,
  DEFAULT_RESOURCE_PROFILE,
  type SytuiAdvancedAppOptions,
  type SytuiApp,
  type ExternalOutputMode,
  type SytuiRenderOptions,
  type SytuiRenderRoot,
  type ScreenMode,
} from "./facade-types.ts";
import {
  applyMouseCaptureStyle,
  mergeStyleEnvironments,
  resolveCanonicalRenderOptions,
} from "./mouse-capture.ts";
import type { PublicKeymapControl } from "./keymap.ts";
import type * as PublicTypes from "./public-types.ts";
import type { FrameSource, SourceAppOptions } from "./host-source.ts";
import {
  onContinue,
  requestSuspend,
  noteSuspendKey,
  suspendOnKey,
  resolveJobControlOptions,
  type JobControlOptions,
} from "./job-control-boundary.ts";
import { omitUndefinedFor } from "./runtime/optional.ts";
import { terminalVariables } from "./host/process-terminal.ts";

type FacadeInteraction = ReturnType<typeof createFacadeInteractionHost>;
type InterruptLifecycle = ReturnType<typeof createInterruptLifecycle>;

export function preparePublicRenderOptions(
  render: SytuiRenderOptions | undefined,
  theme: PublicTypes.SytuiTheme | undefined,
  styleEnvironment: PublicTypes.StyleEnvironment | undefined,
  advanced: SytuiAdvancedAppOptions | undefined,
): Readonly<{
  readonly canonicalRenderOptions: SytuiRenderOptions;
  readonly styledMouseEnvironment: PublicTypes.StyleEnvironment | undefined;
}> {
  const renderParts = splitRenderOptions(render);
  const requestedStyleEnvironment = mergeStyleEnvironments(
    styleEnvironment,
    renderParts.styleEnvironment,
  );
  const styledMouseEnvironment = applyMouseCaptureStyle(requestedStyleEnvironment, advanced);
  const canonicalRenderOptions = resolveCanonicalRenderOptions(renderParts.options, theme);
  return Object.freeze({
    canonicalRenderOptions,
    styledMouseEnvironment,
  });
}

export function preparePublicViewport<State>(
  options: SourceAppOptions<State>,
  render: SytuiRenderOptions | undefined,
): Readonly<{
  readonly dimensions: TerminalDimensions;
  readonly terminalDimensions: TerminalDimensions;
}> {
  const terminalDimensions = initialTerminalViewport(options, render);
  return Object.freeze({
    dimensions: initialViewport(options, terminalDimensions),
    terminalDimensions,
  });
}

function splitRenderOptions(render: SytuiRenderOptions | undefined): Readonly<{
  readonly options: SytuiRenderOptions;
  readonly styleEnvironment?: PublicTypes.StyleEnvironment;
}> {
  if (render === undefined) return { options: {} };
  const { styleEnvironment, ...options } = render;
  return Object.freeze({
    options,
    ...(styleEnvironment === undefined ? {} : { styleEnvironment }),
  });
}

function initialViewport<State>(
  options: SourceAppOptions<State>,
  terminalDimensions: TerminalDimensions,
): TerminalDimensions {
  const advanced = options.advanced;
  const screen = resolveFacadeScreenOptions(
    advanced?.screenMode,
    advanced?.footerHeight,
    advanced?.externalOutputMode,
  );
  // An auto footer is laid out under a cap; the host sizes the terminal footer to what is used.
  const footerRows =
    advanced?.footerHeight === "auto"
      ? autoFooterCap(advanced.footerMaxHeight, terminalDimensions.rows)
      : screen.footerHeight;
  return Object.freeze({
    columns: terminalDimensions.columns,
    rows:
      screen.screenMode === "split-footer"
        ? Math.min(footerRows, terminalDimensions.rows)
        : terminalDimensions.rows,
  });
}

function initialTerminalViewport<State>(
  options: SourceAppOptions<State>,
  render: SytuiRenderOptions | undefined,
): TerminalDimensions {
  const advanced = options.advanced;
  const input = advanced?.input ?? process.stdin;
  const output = advanced?.output ?? process.stdout;
  const outputIsTTY = configuredTTY(advanced?.environment?.outputIsTTY, output);
  const inputIsTTY = configuredTTY(advanced?.environment?.inputIsTTY, input);
  return (
    parseTerminalDimensions(render?.defaultViewport) ??
    parseTerminalDimensions(advanced?.environment?.dimensions) ??
    (outputIsTTY ? readStreamDimensions(output) : null) ??
    (inputIsTTY ? readStreamDimensions(input) : null) ??
    DEFAULT_TERMINAL_DIMENSIONS
  );
}

function capAutoFooter<State>(
  app: NodeTerminalApp<State, PublicTypes.UIElement>["app"],
  advanced: SytuiAdvancedAppOptions | undefined,
): void {
  if (advanced?.screenMode !== "split-footer" || advanced.footerHeight !== "auto") return;
  const { footerMaxHeight } = advanced;
  app.layout.set((terminalRows) => autoFooterCap(footerMaxHeight, terminalRows));
}

function autoFooterCap(maxHeight: number | undefined, terminalRows: number): number {
  if (maxHeight === undefined) return terminalRows;
  return Math.min(footerHeightRows(maxHeight), terminalRows);
}

function resolveFacadeScreenOptions(
  screenMode: ScreenMode | undefined,
  footerHeight: number | "auto" | undefined,
  externalOutputMode: ExternalOutputMode | undefined,
): Readonly<{
  readonly screenMode: ScreenMode;
  readonly footerHeight: number;
}> {
  const resolvedScreenMode = screenMode ?? "alternate-screen";
  if (
    resolvedScreenMode !== "alternate-screen" &&
    resolvedScreenMode !== "main-screen" &&
    resolvedScreenMode !== "split-footer"
  ) {
    throw new TypeError("screenMode must be alternate-screen, main-screen, or split-footer");
  }
  const normalizedFooterHeight =
    resolvedScreenMode === "split-footer" ? footerHeightRows(footerHeight) : DEFAULT_FOOTER_HEIGHT;
  const resolvedExternalOutputMode =
    externalOutputMode ?? (resolvedScreenMode === "main-screen" ? "passthrough" : "capture-stdout");
  if (
    resolvedExternalOutputMode !== "capture-stdout" &&
    resolvedExternalOutputMode !== "passthrough"
  ) {
    throw new TypeError("externalOutputMode must be capture-stdout or passthrough");
  }
  if (resolvedExternalOutputMode === "capture-stdout" && resolvedScreenMode === "main-screen") {
    throw new TypeError('externalOutputMode "capture-stdout" is not available on the main screen');
  }
  return Object.freeze({
    screenMode: resolvedScreenMode,
    footerHeight: normalizedFooterHeight,
  });
}

export function hasExplicitViewport(
  advanced: SytuiAdvancedAppOptions | undefined,
  render: SytuiRenderOptions | undefined,
): boolean {
  return (
    parseTerminalDimensions(render?.defaultViewport) !== null ||
    parseTerminalDimensions(advanced?.environment?.dimensions) !== null
  );
}

function configuredTTY(configured: unknown, stream: StdioInputStream | StdioOutputStream): boolean {
  if (configured === true) return true;
  if (configured !== undefined) return false;
  return streamIsTTY(stream);
}

export function resolvePublicTerminalPolicy(
  advanced: SytuiAdvancedAppOptions | undefined,
  runOwnedJobControl: boolean,
  processBoundaryExplicit: boolean | undefined,
): JobControlOptions {
  const terminalOwnership = publicNativeTerminalOwnership(advanced?.nativeSession);
  return resolveJobControlOptions(
    advanced?.interrupts,
    runOwnedJobControl,
    processBoundaryExplicit,
    terminalOwnership,
  );
}

const SELECTION_RELAYS = new WeakMap<object, ReturnType<typeof createSelectionInputRelay>>();

export function createSytuiAppInteraction<State>(
  options: Readonly<{
    readonly actions: SourceAppOptions<State>["actions"];
    readonly actionPolicy: SourceAppOptions<State>["actionPolicy"];
    readonly bindings: Parameters<typeof createActionInteractionOptions>[3];
    readonly currentArtifacts: () => InputInteractionArtifactSnapshot | null;
    readonly currentFocusedNodeId: () => bigint | null;
    readonly dimensions: TerminalDimensions;
    /** Where keys given to `interaction.dispatch*` meet the application's key handlers. */
    readonly directKeys: DirectInputHooks | undefined;
    readonly existingInteractionOptions: InputInteractionHostOptions | undefined;
    readonly initiallyAdmitted: boolean;
    readonly interactionLifecycle: SytuiInteractionLifecycle;
    readonly invalidate: () => void;
    readonly currentKeymap: () => PublicTypes.SytuiCompiledKeymap | null;
    readonly lifecycle: InterruptLifecycle;
    readonly onHandlerError: HandlerErrorReporter | undefined;
    readonly onNativeResize: (columns: number, rows: number) => void;
    readonly textSelection: TextSelectionController;
  }>,
): Readonly<{
  readonly interactionOptions: ReturnType<typeof createActionInteractionOptions>;
  readonly publicInteraction: ReturnType<typeof createPublicInteraction>[0];
  readonly interactionSurface: ReturnType<typeof createPublicInteraction>[1];
  readonly suppressNativeResize: ReturnType<typeof createPublicInteraction>[2];
  readonly setNativePointerInputAdmission: ReturnType<typeof createPublicInteraction>[3];
  readonly admitHostInputEvents: ReturnType<typeof createPublicInteraction>[4];
}> {
  const selectionPaint = createSelectionInputRelay();
  const interactionOptions = createActionInteractionOptions(
    options.existingInteractionOptions,
    options.actions,
    options.actionPolicy,
    options.bindings,
    options.currentArtifacts,
    options.currentFocusedNodeId,
    () => ({ signal: options.interactionLifecycle.signal }),
    options.onHandlerError,
  );
  const [
    publicInteraction,
    interactionSurface,
    suppressNativeResize,
    setNativePointerInputAdmission,
    admitHostInputEvents,
  ] = createPublicInteraction({
    existingInteractionOptions: options.existingInteractionOptions,
    interactionOptions,
    dimensions: options.dimensions,
    currentKeymap: options.currentKeymap,
    onInterrupt: options.lifecycle.requestClose,
    interactionLifecycle: options.interactionLifecycle,
    onNativeResize: options.onNativeResize,
    onLifecycleInvalidate: options.invalidate,
    textSelection: options.textSelection,
    onSelectionChange: selectionPaint.accept,
    initiallyAdmitted: options.initiallyAdmitted,
    directKeys: options.directKeys,
  });
  const bindingsSource = options.bindings;
  mirrorBoundInputFocusAfterInput(
    publicInteraction,
    typeof bindingsSource === "function" ? bindingsSource : () => bindingsSource,
    options.currentArtifacts,
  );
  SELECTION_RELAYS.set(publicInteraction, selectionPaint);
  return {
    interactionOptions,
    publicInteraction,
    interactionSurface,
    suppressNativeResize,
    setNativePointerInputAdmission,
    admitHostInputEvents,
  };
}

export interface PublicAppAssemblyRequest<State> {
  readonly advanced: SytuiAdvancedAppOptions | undefined;
  readonly canonicalRenderOptions: SytuiRenderOptions;
  readonly configuredDimensions: TerminalDimensions | undefined;
  readonly dimensions: TerminalDimensions;
  readonly terminalDimensions: TerminalDimensions;
  readonly interaction: FacadeInteraction;
  readonly interactionLifecycle: SytuiInteractionLifecycle;
  readonly interactionOptions: ReturnType<typeof createActionInteractionOptions>;
  readonly interactionSurface: ReturnType<typeof createPublicInteraction>[1];
  readonly keymap: PublicKeymapControl;
  readonly lifecycle: InterruptLifecycle;
  readonly jobControlOptions: JobControlOptions;
  /** Receives the native session once the app holds it (the inline footer paints through it). */
  readonly onSessionLease?: (session: NativeSessionHandle) => void;
  readonly onAssembled: (assembled: NodeTerminalApp<State, PublicTypes.UIElement>) => void;
  readonly onInteractionApp: (app: SytuiApp<State>) => void;
  readonly onAcceptedAppliedCommit?: (commit: NativeAppliedCommit | null) => void;
  readonly finishOutput?: PublicNativeAppOptions<State>["finishOutput"];
  readonly capturedRows?: PublicNativeAppOptions<State>["capturedRows"];
  readonly onAcceptedMotionCommit?: (commit: NativeAppliedCommit) => void;
  /** Ends the app for a Ctrl+C that no read delivers; `false` when the app keeps the key. */
  readonly interrupt: InterruptDecision;
  readonly onRead: ((receipt: NodeHostReadReceipt) => void) | undefined;
  readonly onStalledInterrupt: (() => void) | undefined;
  readonly parserLimits: Readonly<Partial<InputLimits>> | undefined;
  readonly renderRoot: SytuiRenderRoot;
  readonly source: FrameSource<State>;
  readonly styleEnvironment: PublicTypes.StyleEnvironment | undefined;
  readonly suppressNativeResize: (operation: () => Promise<void>) => Promise<void>;
  readonly setNativePointerInputAdmission: ReturnType<typeof createPublicInteraction>[3];
  readonly admitHostInputEvents: ReturnType<typeof createPublicInteraction>[4];
  readonly textSelection: TextSelectionController;
  readonly ownsTextSelection: boolean;
  readonly trackedRoot: ReturnType<typeof trackNativeRoot>;
}

/** What the assembled app tells its owner about the output, and what it awaits before it closes. */
function outputCallbacks<State>(request: PublicAppAssemblyRequest<State>) {
  const { capturedRows, finishOutput, onAcceptedAppliedCommit, onAcceptedMotionCommit } = request;
  return { capturedRows, finishOutput, onAcceptedAppliedCommit, onAcceptedMotionCommit };
}

/** Lets a loan of the terminal have the last frame at once, and the whole screen drawn after it. */
function bindTerminalLoan(
  app: Parameters<typeof appTerminalLoan>[0],
  lease: { readonly session: NativeSessionHandle | null },
  beforeRepaint: () => void,
): void {
  const loan = appTerminalLoan(app);
  if (loan === undefined) return;
  loan.beforeRepaint = beforeRepaint;
  loan.allowPictureWait = (allowed) => {
    if (lease.session !== null) allowNativePictureWait(lease.session, allowed);
  };
}

export function assemblePublicApp<State>(request: PublicAppAssemblyRequest<State>): Readonly<{
  readonly app: SytuiApp<State>;
  readonly resize: (columns: number, rows: number) => void;
}> {
  let nativeSession: PublicNativeSessionConfiguration;
  let hasDeferredAdmissionFailure = false;
  let deferredAdmissionFailure: unknown;
  try {
    nativeSession = resolvePublicNativeSession(request.advanced?.nativeSession);
  } catch (cause: unknown) {
    // Assemble first so source and controller cleanup still runs for a rejected session.
    hasDeferredAdmissionFailure = true;
    deferredAdmissionFailure = cause;
    nativeSession = resolvePublicNativeSession(undefined);
  }
  let callbacks: ReturnType<typeof bindJobControlCallbacks> = [() => undefined, () => undefined];
  let forceNativeFullFrameAfterNextRoot: (() => void) | null = null;
  // Only a natively owned terminal is suspended through the session; a headless one refuses it.
  const lease: { session: NativeSessionHandle | null } = { session: null };
  let refreshAfterNativeRead: (() => void) | null = null;
  let repaint: (() => void) | null = null;
  const platform = request.advanced?.environment?.platform ?? process.platform;
  try {
    const assembled = assembleConfiguredPublicNodeApp(
      omitUndefinedFor<ConfiguredPublicNodeAssemblyRequest<State>>({
        advanced: nativeAssemblyOptions(request.advanced, nativeSession),
        dimensions: request.configuredDimensions,
        terminalDimensions: request.configuredDimensions,
        interaction: request.interaction,
        beforeSourceCleanup: request.interactionLifecycle.close,
        jobControlResume: () => {
          lease.session?.resumeTerminal?.();
          forceNativeFullFrameAfterNextRoot?.();
          callbacks[1]();
        },
        jobControlOptions: request.jobControlOptions,
        jobControlSuspended: () => {
          callbacks[0]();
          suspendWithRows(lease.session);
        },
        onRead: (receipt) => {
          request.onRead?.(receipt);
          refreshAfterNativeRead?.();
          if (hasUnclaimedControlKey(receipt.routedReceipts, "l")) repaint?.();
          if (hasUnclaimedControlKey(receipt.routedReceipts, "z"))
            suspendOnKey(request.jobControlOptions, platform);
        },
        onStalledInterrupt: request.onStalledInterrupt,
        parserLimits: request.parserLimits,
        renderRoot: request.renderRoot,
        resourceProfile: normalizeTerminalResourceProfile(
          request.advanced?.resourceProfile ?? DEFAULT_RESOURCE_PROFILE,
        ),
        source: request.source,
        styleEnvironment: request.styleEnvironment,
      }),
    );
    assembled.app.app.setInputAdmissionPolicy(request.admitHostInputEvents);
    request.onAssembled(assembled);
    request.source.direct.events.watchSuspendKey(() => noteSuspendKey(request.jobControlOptions));
    // An auto footer lays out under its cap; the terminal footer follows the content it reports.
    capAutoFooter(assembled.app, request.advanced);
    callbacks = bindJobControlCallbacks(assembled.app);
    const nativeVectorGraphicsEvidence = createNativeVectorGraphicsEvidenceSource(
      assembled.capabilities,
    );
    const interactionApp = bindAssembledPublicApp<State>(
      assembled,
      request.interactionSurface,
      request.keymap,
      request,
      request.interactionOptions,
      request.interactionLifecycle,
      request.textSelection,
      nativeVectorGraphicsEvidence,
      () => requestSuspend(request.jobControlOptions, platform),
      () => repaint?.(),
      request.ownsTextSelection,
      nativeSession.previewsPixelRoute === true ? "preview" : nativeSession.terminalOwnership,
    );
    request.onInteractionApp(interactionApp);
    if (hasDeferredAdmissionFailure) throw deferredAdmissionFailure;
    const nativeApp = attachPublicNativeApp(
      omitUndefinedFor<PublicNativeAppOptions<State>>({
        assembled,
        variables: terminalVariables(request.advanced),
        consumeInterrupts: request.advanced?.interrupts?.enabled !== false,
        dimensions: request.dimensions,
        interaction: interactionApp,
        nativeSession,
        styleEnvironment: assembled.app.styleEnvironment,
        source: request.source,
        suppressNativeResize: request.suppressNativeResize,
        setNativePointerInputAdmission: request.setNativePointerInputAdmission,
        theme: request.canonicalRenderOptions.theme,
        trackedRoot: request.trackedRoot,
        textSelection: request.textSelection,
        nativeVectorGraphicsEvidence,
        ...outputCallbacks(request),
        onSessionLease: leaseNativeSession(lease, nativeSession, request),
      }),
    );
    const selectionPaint = SELECTION_RELAYS.get(request.interaction);
    if (selectionPaint === undefined)
      throw new Error("application selection binding is unavailable");
    selectionPaint.bind(nativeApp.requestSelectionPaint);
    forceNativeFullFrameAfterNextRoot = nativeApp.forceNativeFullFrameAfterNextRoot;
    bindTerminalLoan(interactionApp, lease, forceNativeFullFrameAfterNextRoot);
    ({ refreshAfterNativeRead, repaint } = nativeApp);
    if (nativeSession.terminalOwnership === "native") takeBackAfterStop(request, repaint);
    return Object.freeze({ app: nativeApp.app, resize: nativeApp.resize });
  } catch (cause: unknown) {
    try {
      nativeSession.disposeIfUnstarted?.();
    } catch (cleanupCause: unknown) {
      throw new AggregateError([cause, cleanupCause], "native app assembly failed", {
        cause: cleanupCause,
      });
    }
    throw cause;
  }
}

/**
 * A process stopped from outside (`kill -STOP`) gives nothing back, and its shell takes the
 * terminal as it is: no key arrives any more once `fg` continues the app.
 */
function takeBackAfterStop(
  request: Pick<PublicAppAssemblyRequest<unknown>, "interactionLifecycle" | "jobControlOptions">,
  repaint: () => void,
): void {
  const takeBack = (): void => {
    try {
      if (!reclaimNativeConsole()) return;
    } catch (cause: unknown) {
      // A terminal that is gone ends the app through its input.
      logEvent("warn", "terminal.reclaim_failed", { cause: String(cause) });
      return;
    }
    readSizeAgain(process.stdout);
    repaint();
  };
  onContinue(request.jobControlOptions, request.interactionLifecycle.signal, takeBack);
  // The terminal is the app's since the session exists: it may have been stopped and continued
  // before anything listened.
  takeBack();
}

function leaseNativeSession<State>(
  lease: { session: NativeSessionHandle | null },
  nativeSession: PublicNativeSessionConfiguration,
  request: PublicAppAssemblyRequest<State>,
): (session: NativeSessionHandle) => void {
  return (session) => {
    if (nativeSession.terminalOwnership === "native") lease.session = session;
    request.onSessionLease?.(session);
  };
}

function nativeAssemblyOptions(
  advanced: SytuiAdvancedAppOptions | undefined,
  nativeSession: PublicNativeSessionConfiguration,
): SytuiAdvancedAppOptions {
  const environment =
    nativeSession.observation === undefined
      ? nativeSession.sessionOwnership === "app" && nativeSession.terminalOwnership === "native"
        ? {
            ...advanced?.environment,
            nativeObservation: CONSERVATIVE_NATIVE_OBSERVATION,
          }
        : advanced?.environment
      : {
          ...advanced?.environment,
          nativeObservation: nativeSession.observation,
        };
  return {
    ...advanced,
    ...(environment === undefined ? {} : { environment }),
  };
}

type ConfiguredPublicNodeAssemblyRequest<State> = PublicNodeAssemblyRequest<State> & {
  readonly advanced: SytuiAdvancedAppOptions | undefined;
  readonly jobControlOptions: JobControlOptions;
};

function assembleConfiguredPublicNodeApp<State>(
  request: ConfiguredPublicNodeAssemblyRequest<State>,
): NodeTerminalApp<State, PublicTypes.UIElement> {
  const { advanced, jobControlOptions } = request;
  return assemblePublicNodeApp(
    omitUndefinedFor<PublicNodeAssemblyRequest<State>>({
      ...request,
      ...advanced,
      onRead: request.onRead,
      onStalledInterrupt: request.onStalledInterrupt,
      jobControl: jobControlOptions.enabled,
      jobControlSource: jobControlOptions.source,
      jobControlStop: jobControlOptions.stop,
      resourceProfile: request.resourceProfile,
      terminalOwnership: jobControlOptions.terminalOwnership,
    }),
  );
}

interface PublicNodeAssemblyRequest<State> {
  readonly dimensions?: TerminalDimensions;
  readonly terminalDimensions?: TerminalDimensions;
  readonly environment?: SytuiAdvancedAppOptions["environment"];
  readonly input?: StdioInputStream;
  readonly inputOwnership?: SytuiAdvancedAppOptions["inputOwnership"];
  readonly mouseCapture?: SytuiAdvancedAppOptions["mouseCapture"];
  readonly interaction: FacadeInteraction;
  readonly beforeSourceCleanup: () => Promise<void>;
  readonly jobControl?: boolean;
  readonly jobControlResume: () => void;
  readonly jobControlSource?: StdioJobControlSignalSource;
  readonly jobControlStop?: () => void;
  readonly jobControlSuspended: () => void;
  readonly onRead: ((receipt: NodeHostReadReceipt) => void) | undefined;
  readonly onStalledInterrupt: (() => void) | undefined;
  readonly output?: StdioOutputStream;
  readonly remote?: SytuiAdvancedAppOptions["remote"];
  readonly screenMode?: SytuiAdvancedAppOptions["screenMode"];
  readonly footerHeight?: SytuiAdvancedAppOptions["footerHeight"];
  readonly externalOutputMode?: SytuiAdvancedAppOptions["externalOutputMode"];
  readonly parserLimits: Readonly<Partial<InputLimits>> | undefined;
  readonly rawMode?: boolean;
  readonly renderRoot: SytuiRenderRoot;
  readonly resourceProfile: ReturnType<typeof normalizeTerminalResourceProfile>;
  readonly source: FrameSource<State>;
  readonly styleEnvironment: PublicTypes.StyleEnvironment | undefined;
  readonly surfaceId?: string;
  readonly terminalOwnership?: NodeTerminalOutputOwnership;
}

function assemblePublicNodeApp<State>(
  request: PublicNodeAssemblyRequest<State>,
): NodeTerminalApp<State, PublicTypes.UIElement> {
  return createNodeTerminalApp({
    ...(request.environment === undefined ? {} : { environment: request.environment }),
    ...(request.terminalDimensions === undefined ? {} : { dimensions: request.terminalDimensions }),
    ...(request.input === undefined ? {} : { input: request.input }),
    ...(request.inputOwnership === undefined ? {} : { inputOwnership: request.inputOwnership }),
    ...(request.mouseCapture === undefined ? {} : { mouseCapture: request.mouseCapture }),
    ...(request.onRead === undefined ? {} : { onRead: request.onRead }),
    ...(request.onStalledInterrupt === undefined
      ? {}
      : { onStalledInterrupt: request.onStalledInterrupt }),
    ...(request.output === undefined ? {} : { output: request.output }),
    ...(request.remote === undefined ? {} : { remote: request.remote }),
    ...(request.screenMode === undefined ? {} : { screenMode: request.screenMode }),
    ...(request.footerHeight === undefined
      ? {}
      : {
          footerHeight: request.footerHeight === "auto" ? 1 : request.footerHeight,
        }),
    ...(request.externalOutputMode === undefined
      ? {}
      : { externalOutputMode: request.externalOutputMode }),
    ...(request.parserLimits === undefined ? {} : { parserLimits: request.parserLimits }),
    ...(request.rawMode === undefined ? {} : { rawMode: request.rawMode }),
    ...(request.surfaceId === undefined ? {} : { surfaceId: request.surfaceId }),
    beforeSourceCleanup: request.beforeSourceCleanup,
    ...(request.jobControl ? { jobControl: request.jobControl } : {}),
    ...(request.jobControlSource === undefined
      ? {}
      : { jobControlSource: request.jobControlSource }),
    ...(request.jobControlStop === undefined ? {} : { jobControlStop: request.jobControlStop }),
    jobControlResume: request.jobControlResume,
    jobControlSuspended: request.jobControlSuspended,
    interaction: request.interaction,
    renderRoot: request.renderRoot,
    resourceProfile: request.resourceProfile,
    source: request.source,
    ...(request.terminalOwnership === undefined
      ? {}
      : { terminalOwnership: request.terminalOwnership }),
    ...(request.styleEnvironment === undefined
      ? {}
      : { styleEnvironment: request.styleEnvironment }),
  });
}
