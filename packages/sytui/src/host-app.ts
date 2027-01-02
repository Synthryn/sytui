import { accessibilityByNode } from "./host/accessibility-index.ts";
import { containCallbacks } from "./handler-errors.ts";
import { observeAcceptedRenderPublication } from "./host/render-publication-control.ts";
import { CommandRegistry } from "./core/interaction-commands.ts";
import { EventDispatcher } from "./core/interaction-events.ts";
import { FocusManager } from "./core/interaction-focus.ts";
import { HitTester } from "./core/interaction-pointer.ts";
import { TextSelectionController } from "./controllers/index.ts";
import type {
  InputInteractionArtifactSnapshot,
  InputInteractionHostOptions,
  createFacadeInteractionHost,
  NativeAppliedCommit,
  NativeSessionHandle,
  NodeTerminalApp,
} from "./host/index.ts";
import { DEFAULT_RESIZE_SCROLLBACK_LIMIT, type InlineBridge } from "./inline-bridge.ts";
import type * as PublicTypes from "./public-types.ts";
import { compileKeymap, createLiveKeymap, transportParserLimits } from "./keymap.ts";
import {
  dispatchInputController,
  normalizeInputBindings,
  type SytuiInputBinding,
} from "./input-binding.ts";
import { cancelInputCompositions } from "./input-binding-composition.ts";
import {
  createReadHandler,
  createSytuiInteractionLifecycle,
  createInterruptLifecycle,
} from "./app-lifecycle.ts";
import type { InputCaretHit } from "./direct-input.ts";
import type { DirectFrameHost, FrameSource, SourceAppOptions } from "./host-source.ts";
import { adaptPublicFailure } from "./error-boundary.ts";
import { adaptPublicApp } from "./public-app-boundary.ts";
import { SytuiAppError } from "./errors.ts";
import { configError } from "./config/validate.ts";
import { type SytuiApp } from "./facade-types.ts";
import { frameObservation } from "./frame-accessibility.ts";
import { normalizePublicCommandInvocation, normalizePublicMouseEvent } from "./pointer-metadata.ts";
import { createApplicationRenderRoot } from "./render-root.ts";
import {
  assemblePublicApp,
  createSytuiAppInteraction,
  hasExplicitViewport,
  preparePublicRenderOptions,
  preparePublicViewport,
  resolvePublicTerminalPolicy,
  type PublicAppAssemblyRequest,
} from "./app-assembly.ts";
import { onProcessTerminal } from "./host/process-terminal.ts";
import { bindRenderLayoutEffects } from "./host/render-layout-effects.ts";
import { disposeNativeSessionWithRetry } from "./host/native-session-dispose.ts";
import { withDefaultNativeSession, type CapturedRowsSink } from "./native-public-bridge.ts";
import { observeRenderFeedback } from "./feedback-loop-source.ts";
import { trackNativeRoot } from "./native-facade.ts";
import type { AppConsole } from "./console/port.ts";
import { profileNativeSession } from "./profile/session.ts";

type NativeResize = (columns: number, rows: number) => void;
type FacadeInteraction = ReturnType<typeof createFacadeInteractionHost>;
type FacadeState<State> = {
  app: SytuiApp<State> | null;
  current?: FacadeInteraction;
};

/** Create a source-backed app on the canonical Node host. Internal: applications enter through `run`. */
export function createSourceApp<State>(options: SourceAppOptions<State>): SytuiApp<State> {
  return createSourceAppInternal(options, false);
}

/** The character boundary nearest a window cell in the text the applied frame shows for `node`. */
function caretInFrame(
  session: NativeSessionHandle | null,
  node: bigint,
  column: number,
  row: number,
  value: string,
): InputCaretHit | null {
  const hitTest = session?.hitTest?.(column, row) ?? null;
  if (session === null || hitTest === null || hitTest.target.node !== node.toString(10)) {
    return null;
  }
  try {
    const caret = session.inputCaretAt?.({
      hitTest,
      expectedTarget: hitTest.target,
      expectedDisplayedValue: value,
    });
    if (caret === null || caret === undefined) return null;
    return { offset: caret.sourceOffsetUtf16, affinity: caret.affinity };
  } catch {
    // A commit was applied between the two reads: the receipt names the frame before it.
    return null;
  }
}

/** The artifacts of the last render, read until an interaction is accepted. */
interface RecordedArtifacts {
  readonly artifacts: InputInteractionArtifactSnapshot | null;
  readonly record: (artifacts: InputInteractionArtifactSnapshot | null) => void;
}

function recordedArtifacts(): RecordedArtifacts {
  let latest: InputInteractionArtifactSnapshot | null = null;
  return {
    get artifacts(): InputInteractionArtifactSnapshot | null {
      return latest;
    },
    record: (artifacts) => {
      latest = artifacts ?? latest;
    },
  };
}

/** The app's own focus: a command routed against it is checked against the same node. */
function routedFocus<State>(
  direct: DirectFrameHost,
  interactionState: FacadeState<State>,
  recorded: RecordedArtifacts,
): bigint | null {
  const published = interactionState.current?.focusedNodeId ?? null;
  const focused = direct.events.focusedNode(published);
  if (focused === published || focused === null) return focused;
  // A node the visible frame lacks (a repaint still being written) takes no input yet.
  const artifacts = interactionState.current?.artifacts ?? recorded.artifacts;
  const id = focused.toString(10);
  return artifacts !== null && accessibilityByNode(artifacts.accessibility.nodes).has(id)
    ? focused
    : published;
}

/** Tells the direct React source about the running host: its focus, `ref.focus()` and presentation inputs. */
function bindDirectHost<State>(
  source: Pick<FrameSource<State>, "direct" | "invalidate">,
  interactionState: FacadeState<State>,
  assemblyState: AssemblyState<State>,
  { theme }: { readonly theme?: PublicTypes.SytuiTheme | undefined },
  { interactionOptions }: Pick<SourceAppOptions<State>, "interactionOptions">,
  inputBindings: readonly SytuiInputBinding[],
  leased: () => NativeSessionHandle | null,
): void {
  // Work queued by the last commit can run after the exit: a closed session shows no frame.
  const session = (): NativeSessionHandle | null => {
    const current = leased();
    return current === null || current.isDisposed() ? null : current;
  };
  source.direct.bind({
    caretAt: (node, column, row, value) => caretInFrame(session(), node, column, row, value),
    hitAt: ({ column, row, columnFraction = 0, rowFraction = 0 }) => {
      const offsets = [Math.floor(columnFraction * 256), Math.floor(rowFraction * 256)] as const;
      const hit = session()?.hitTest?.(column, row, null, ...offsets) ?? null;
      if (hit === null) return null;
      return { node: BigInt(hit.target.node), layer: hit.layer, paintOrder: hit.paintOrder };
    },
    isInputBound: (node) => inputBindings.some((binding) => binding.nodeId === node),
    defaultFocusTarget: () => interactionOptions?.defaultFocusTarget?.() ?? null,
    focusedNode: () => interactionState.current?.focusedNodeId ?? null,
    focus: (node, atMount) => {
      const app = interactionState.app;
      if (app === undefined || app === null) throw new TypeError("the application has not started");
      // A node created in the commit being rendered is not published yet, and focus moves are
      // refused while a publication finalizes: the host applies the request at the next
      // publication, and the throw makes the graph retry it after publications that still lack
      // the node or were overtaken by other focus moves.
      if (app.interaction.focus(node).ok) return;
      interactionState.current?.requestFocusOnPublication(node, atMount);
      source.invalidate?.();
      throw new TypeError("focus is waiting for the next publication");
    },
    blur: () => void interactionState.current?.focusNode(null),
    style: () => ({
      theme,
      styleEnvironment: assemblyState.assembled?.app.styleEnvironment,
    }),
  });
}

/** Makes `interaction` the application's, and has it tell new elements their place before a frame is drawn. */
function adoptInteraction<State>(
  state: FacadeState<State>,
  interaction: NonNullable<FacadeState<State>["current"]>,
  direct: DirectFrameHost,
): void {
  state.current = interaction;
  bindRenderLayoutEffects(interaction, direct.layoutEffects);
}

/**
 * An accepted commit is also a publication: focus moves it made reach `onFocus`/`onBlur`. A terminal
 * the engine writes itself reports a frame before its publication is in, one the host writes after:
 * `onLayoutChange` runs after both, so handlers read the same focus on either.
 */
function directCommit(
  direct: DirectFrameHost,
  { inline, console: appConsole, nativeSettings }: SourceAppOptions<unknown>,
  interaction: NonNullable<FacadeState<unknown>["current"]>,
  lease: { readonly session: NativeSessionHandle | null },
  terminal: Pick<AssemblyState<unknown>, "assembled">,
): {
  readonly onAcceptedAppliedCommit: (commit: NativeAppliedCommit | null) => void;
  readonly finishOutput?: InlineBridge["finishOutput"];
  readonly capturedRows?: CapturedRowsSink;
} {
  observeAcceptedRenderPublication(interaction, () =>
    queueMicrotask(() => direct.events.announceLayouts()),
  );
  appConsole?.attach({
    direct,
    artifacts: () => interaction.artifacts,
    pixelLayout: nativeSettings?.pixelLayout === true,
    session: () => lease.session,
    waitingInput: () => terminal.assembled?.stdio?.handle.waitingInput() ?? null,
  });
  const published = (commit: NativeAppliedCommit): boolean => {
    const revision = interaction.artifacts?.sceneRevision;
    return revision !== undefined && BigInt(revision) >= BigInt(commit.sceneRevision);
  };
  return {
    onAcceptedAppliedCommit: (commit) => {
      direct.events.acceptCommit(commit, commit === null || published(commit));
      if (commit !== null) direct.profile?.applied(commit.transaction);
      direct.events.syncFocus();
      inline?.onApplied(commit);
      if (commit !== null) appConsole?.committed(commit);
    },
    ...(inline === undefined
      ? {}
      : {
          finishOutput: (draw) => inline.finishOutput(draw),
          capturedRows: {
            write: (rows, underway) => inline.writeRows(rows, underway),
            finish: (ended) => inline.finishRows(ended),
          },
        }),
  };
}

/** The app's resize, which its console hears of first. */
function watchedResize(appConsole: AppConsole | undefined, resize: NativeResize): NativeResize {
  if (appConsole === undefined) return resize;
  return (columns, rows) => {
    appConsole.resized(columns, rows);
    resize(columns, rows);
  };
}

/** The split-footer options that would otherwise fall back to their default without a word. */
const FOOTER_CHOICES = [
  ["footerAnchor", ["bottom", "cursor"]],
  ["exitFooter", ["keep", "clear"]],
  ["resizeScrollback", ["preserve", "rebuild"]],
] as const;

/** Refuses a wrong footer option before the terminal is opened. */
function checkFooterOptions(advanced: SourceAppOptions<unknown>["advanced"]): void {
  for (const [name, choices] of FOOTER_CHOICES) {
    const value: unknown = advanced?.[name];
    if (value === undefined || choices.some((choice) => choice === value)) continue;
    const expected = choices.map((choice) => `"${choice}"`).join(" or ");
    throw configError(`run options.advanced.${name}`, `expected ${expected}`);
  }
  const limit = advanced?.resizeScrollbackLimit;
  if (limit !== undefined && (!Number.isInteger(limit) || limit <= 0)) {
    throw configError("run options.advanced.resizeScrollbackLimit", "expected a positive integer");
  }
}

/** Tells the inline bridge how the footer is sized and what paints the finished items. */
function linkInline<State>(
  options: SourceAppOptions<State>,
  assembled: NodeTerminalApp<State, PublicTypes.UIElement>,
  session: () => NativeSessionHandle | null,
): void {
  const advanced = options.advanced;
  options.inline?.configure(
    advanced?.screenMode === "split-footer",
    advanced?.footerHeight === "auto",
    assembled.screen.footerHeight,
    advanced?.resizeScrollback === "rebuild"
      ? (advanced.resizeScrollbackLimit ?? DEFAULT_RESIZE_SCROLLBACK_LIMIT)
      : 0,
    advanced?.shellIntegration,
  );
  if (advanced?.screenMode === "split-footer") {
    assembled.inline.placeFooter({
      anchorCursor: advanced.footerAnchor === "cursor",
      clearOnExit: advanced.exitFooter === "clear",
    });
  }
  options.inline?.link({
    screen: assembled.inline,
    session,
    elsewhere: !onProcessTerminal(advanced),
  });
}

/** Releasing the source also cancels the compositions of the explicitly bound inputs. */
function ownInputBindings<State>(
  source: FrameSource<State>,
  bindings: readonly SytuiInputBinding[],
): FrameSource<State> {
  return Object.freeze({
    ...source,
    dispose: (): void => {
      try {
        cancelInputCompositions(bindings, (binding) =>
          dispatchInputController(binding.controller, {
            kind: "command",
            commandId: "input.blur",
          }),
        );
      } finally {
        source.dispose();
      }
    },
  });
}

type AssemblyState<State> = {
  assembled: NodeTerminalApp<State, PublicTypes.UIElement> | null;
};

function abandonApp<State>(
  interactionState: FacadeState<State>,
  assemblyState: AssemblyState<State>,
  ownedTextSelection: TextSelectionController | null,
  openedSession: NativeSessionHandle | null,
): void {
  ownedTextSelection?.dispose();
  const closing = interactionState.app?.dispose() ?? assemblyState.assembled?.app.close();
  // No app yet to close the terminal session opened for it: without this the error stays unseen.
  if (closing === undefined && openedSession !== null) {
    disposeNativeSessionWithRetry(openedSession);
  }
  void closing?.catch(() => undefined);
}

function prepareSourceAppInputs<State>(
  options: SourceAppOptions<State>,
  runOwnedJobControl: boolean,
  processBoundaryExplicit: boolean | undefined,
  onSessionOpened: (session: NativeSessionHandle) => void,
) {
  const configuredKeymap = resolveConfiguredKeymap(options.keymap, options.keymapOptions);
  const {
    actionPolicy,
    actions,
    inputBinding,
    inputBindings: configuredInputBindings,
    render,
    source: configuredSource,
    theme,
  } = observeRenderFeedback(options);
  checkFooterOptions(options.advanced);
  const advanced = profileNativeSession(
    withDefaultNativeSession(options.advanced, options.nativeSettings, onSessionOpened),
    configuredSource.direct.profile,
  );
  const jobControlOptions = resolvePublicTerminalPolicy(
    advanced,
    runOwnedJobControl,
    processBoundaryExplicit,
  );
  const explicitInputBindings = normalizeInputBindings(inputBinding, configuredInputBindings);
  const recorded = recordedArtifacts();
  return {
    actionPolicy,
    actions,
    advanced,
    configuredKeymap,
    configuredSource,
    explicitInputBindings,
    jobControlOptions,
    recorded,
    render,
    theme,
  };
}

/** The app the caller gets: interrupts close it, and its first frame waits for the direct source's style compiler. */
function publicApp<State>(
  lifecycle: ReturnType<typeof createInterruptLifecycle>,
  attached: SytuiApp<State>,
  direct: DirectFrameHost | undefined,
): SytuiApp<State> {
  lifecycle.attach(() => attached.close());
  return adaptPublicApp(attached, direct);
}

/**
 * A replacement keymap reaches the router with the next commit, which republishes the bindings.
 * The direct React source has no invalidate of its own, so the running app renders that commit;
 * a render failure is already handled by the app and closes it.
 */
function createAppKeymap<State>(
  configured: Parameters<typeof createLiveKeymap>[0],
  interactionState: FacadeState<State>,
): ReturnType<typeof createLiveKeymap> {
  return createLiveKeymap(configured, () => {
    void interactionState.app?.invalidate().catch(() => undefined);
  });
}

/** Records what the assembly hands back, and links the inline host to its session. */
function assemblyCallbacks<State>(
  options: SourceAppOptions<State>,
  assemblyState: AssemblyState<State>,
  interactionState: FacadeState<State>,
  sessionLease: { session: NativeSessionHandle | null },
): Pick<
  Parameters<typeof assemblePublicApp<State>>[0],
  "onAssembled" | "onSessionLease" | "onInteractionApp"
> {
  return {
    onAssembled: (nextAssembled) => {
      assemblyState.assembled = nextAssembled;
      linkInline(options, nextAssembled, () => sessionLease.session);
    },
    onSessionLease: (session) => {
      sessionLease.session = session;
    },
    onInteractionApp: (app) => {
      interactionState.app = app;
    },
  };
}

function trackApplicationRoot<State>(
  renderRoot: Parameters<typeof createApplicationRenderRoot>[0],
  bindings: Parameters<typeof createApplicationRenderRoot>[1],
  keymap: Parameters<typeof createApplicationRenderRoot>[2],
  interactionState: FacadeState<State>,
  recordArtifacts: Parameters<typeof createApplicationRenderRoot>[4],
): ReturnType<typeof trackNativeRoot> {
  return trackNativeRoot(
    createApplicationRenderRoot(
      renderRoot,
      bindings,
      keymap,
      () => interactionState.current?.focusedNodeId ?? null,
      recordArtifacts,
    ),
  );
}

function replaceableKeymap(
  keymap: ReturnType<typeof createLiveKeymap>,
  options: SourceAppOptions<unknown>["keymapOptions"],
): Parameters<typeof assemblePublicApp>[0]["keymap"] {
  return {
    current: keymap.current,
    replace: (next) =>
      keymap.replace(next === null ? null : resolveConfiguredKeymap(next, options)),
  };
}

export function createSourceAppInternal<State>(
  options: SourceAppOptions<State>,
  runOwnedJobControl: boolean,
  processBoundaryExplicit?: boolean,
  opened: { session: NativeSessionHandle | null } = { session: null },
): SytuiApp<State> {
  const assemblyState: AssemblyState<State> = { assembled: null };
  const interactionState: FacadeState<State> = { app: null };
  const ownsTextSelection = options.textSelection === undefined;
  const textSelection = options.textSelection ?? new TextSelectionController();
  try {
    const {
      actionPolicy,
      actions,
      advanced,
      configuredKeymap,
      configuredSource,
      explicitInputBindings,
      jobControlOptions,
      recorded,
      render,
      theme,
    } = prepareSourceAppInputs(options, runOwnedJobControl, processBoundaryExplicit, (session) => {
      opened.session = session;
    });
    const source = ownInputBindings(configuredSource, explicitInputBindings);
    const keymap = createAppKeymap(configuredKeymap, interactionState);
    const interactionLifecycle = createSytuiInteractionLifecycle();
    const { canonicalRenderOptions, styledMouseEnvironment } = preparePublicRenderOptions(
      render,
      theme,
      options.styleEnvironment,
      advanced,
    );
    const trackedRoot = trackApplicationRoot(
      source.direct.renderRoot,
      explicitInputBindings,
      keymap.current,
      interactionState,
      recorded.record,
    );
    const sessionLease: { session: NativeSessionHandle | null } = { session: null };
    bindDirectHost(
      source,
      interactionState,
      assemblyState,
      canonicalRenderOptions,
      options,
      explicitInputBindings,
      () => sessionLease.session,
    );
    const { dimensions, terminalDimensions } = preparePublicViewport(options, render);
    let nativeResize: NativeResize | null = null,
      lifecycle = createInterruptLifecycle(advanced?.interrupts?.enabled !== false);
    const interactionAssembly = createSytuiAppInteraction({
      actions,
      actionPolicy,
      bindings: () => explicitInputBindings,
      currentArtifacts: () => interactionState.current?.artifacts ?? recorded.artifacts,
      currentFocusedNodeId: () => routedFocus(source.direct, interactionState, recorded),
      directKeys: source.direct.events,
      dimensions,
      existingInteractionOptions: materializeInteractionOptions(options),
      onHandlerError: options.onHandlerError,
      initiallyAdmitted: jobControlOptions.terminalOwnership !== "native",
      interactionLifecycle,
      invalidate: () => source.invalidate?.(),
      currentKeymap: keymap.current,
      lifecycle,
      onNativeResize: (columns, rows) => nativeResize?.(columns, rows),
      textSelection,
    });
    const interaction = interactionAssembly.publicInteraction;
    adoptInteraction(interactionState, interaction, source.direct);
    const accepted = directCommit(source.direct, options, interaction, sessionLease, assemblyState);
    const { app: attachedApp, resize } = assemblePublicApp({
      advanced,
      canonicalRenderOptions,
      configuredDimensions: hasExplicitViewport(advanced, render) ? terminalDimensions : undefined,
      dimensions,
      terminalDimensions,
      interaction,
      interactionLifecycle,
      interactionOptions: interactionAssembly.interactionOptions,
      interactionSurface: interactionAssembly.interactionSurface,
      keymap: replaceableKeymap(keymap, options.keymapOptions),
      lifecycle,
      jobControlOptions,
      ...assemblyCallbacks(options, assemblyState, interactionState, sessionLease),
      ...accepted,
      ...frameObservation(
        options.onFrameAccessibility,
        source.direct,
        () => interactionState.current?.artifacts,
        accepted.onAcceptedAppliedCommit,
        interaction,
        options.nativeSettings?.pixelLayout,
      ),

      ...interruptCallbacks(advanced, lifecycle.requestClose, () =>
        source.direct.events.capturesInterrupt(),
      ),
      parserLimits: transportParserLimits(configuredKeymap),
      renderRoot: trackedRoot.renderRoot,
      source,
      styleEnvironment: styledMouseEnvironment,
      suppressNativeResize: interactionAssembly.suppressNativeResize,
      setNativePointerInputAdmission: interactionAssembly.setNativePointerInputAdmission,
      admitHostInputEvents: interactionAssembly.admitHostInputEvents,
      textSelection,
      ownsTextSelection,
      trackedRoot,
    });
    nativeResize = watchedResize(options.console, resize);
    return publicApp(lifecycle, attachedApp, source.direct);
  } catch (cause: unknown) {
    const ownedSelection = ownsTextSelection ? textSelection : null;
    abandonApp(interactionState, assemblyState, ownedSelection, opened.session);
    throw adaptPublicFailure(cause);
  }
}

function interruptCallbacks(
  advanced: PublicAppAssemblyRequest<unknown>["advanced"],
  requestClose: ReturnType<typeof createInterruptLifecycle>["requestClose"],
  captured: () => boolean,
): Pick<PublicAppAssemblyRequest<unknown>, "interrupt" | "onRead" | "onStalledInterrupt"> {
  return {
    interrupt: () => {
      if (advanced?.interrupts?.enabled === false || captured()) return false;
      requestClose("interrupt");
      return true;
    },
    onRead: createReadHandler(advanced?.interrupts, advanced?.onRead, requestClose, captured),
    onStalledInterrupt:
      advanced?.interrupts?.enabled === false ? undefined : () => requestClose("interrupt"),
  };
}

function resolveConfiguredKeymap(
  input: PublicTypes.SytuiKeymapInput | PublicTypes.SytuiCompiledKeymap | undefined,
  options: PublicTypes.SytuiKeymapCompileOptions | undefined,
): PublicTypes.SytuiCompiledKeymap | null {
  if (input === undefined) return null;
  if (isCompiledKeymap(input)) return input;
  const compiled = compileKeymap(input, options);
  if (compiled.ok) return compiled.value;
  throw new SytuiAppError({
    code: compiled.error.code,
    message: `The keymap is refused: expected ${compiled.error.expected.join(", ")}; got ${compiled.error.received.join(", ")}.`,
    remedy: compiled.error.remedy,
    cause: compiled.error.expected.join(", "),
  });
}

function isCompiledKeymap(
  value: PublicTypes.SytuiKeymapInput | PublicTypes.SytuiCompiledKeymap,
): value is PublicTypes.SytuiCompiledKeymap {
  return (
    !Array.isArray(value) &&
    typeof value === "object" &&
    value !== null &&
    "commands" in value &&
    "inspection" in value &&
    typeof value.inspect === "function"
  );
}

function materializeInteractionOptions({
  interactionOptions: authored,
  onHandlerError: report,
}: Pick<SourceAppOptions<never>, "interactionOptions" | "onHandlerError">):
  | InputInteractionHostOptions
  | undefined {
  if (authored === undefined) return undefined;
  const options = report === undefined ? authored : containCallbacks(authored, report);
  const { onCommand, onCommandAsync, onMouse, onMouseAsync, ...handlers } = options;
  return {
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
    ...handlers,
    ...(onCommand === undefined
      ? {}
      : {
          onCommand: (invocation: PublicTypes.SytuiCommandInvocation): undefined => {
            onCommand(normalizePublicCommandInvocation(invocation));
            return undefined;
          },
        }),
    ...(onCommandAsync === undefined
      ? {}
      : {
          onCommandAsync: async (
            invocation: PublicTypes.SytuiCommandInvocation,
            context,
          ): Promise<void> => {
            await onCommandAsync(normalizePublicCommandInvocation(invocation), context);
          },
        }),
    ...(onMouse === undefined
      ? {}
      : {
          onMouse: (event: PublicTypes.SytuiInputMouseEvent): boolean | void =>
            onMouse(normalizePublicMouseEvent(event)),
        }),
    ...(onMouseAsync === undefined
      ? {}
      : {
          onMouseAsync: async (
            event: PublicTypes.SytuiInputMouseEvent,
            context,
          ): Promise<boolean | void> => onMouseAsync(normalizePublicMouseEvent(event), context),
        }),
  };
}
