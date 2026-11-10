import { tuneHeapForApp } from "./process-memory.ts";
import {
  CommandRegistry,
  EventDispatcher,
  FocusManager,
  HitTester,
  HoverOwnerTracker,
  resolveTheme,
} from "@sytui/core";
import { TextSelectionController } from "@sytui/controllers";
import {
  createInputInteractionArtifactSnapshot,
  DEFAULT_TERMINAL_DIMENSIONS,
  type InputInteractionHostOptions,
  type createFacadeInteractionHost,
  type InputInteractionArtifactSnapshot,
  type NativeAppliedCommit,
  type NodeTerminalApp,
  predictedInitialFocus,
} from "@sytui/host-node";
import type * as PublicTypes from "./public-types.ts";
import { compileKeymap, transportParserLimits } from "./keymap.ts";
import { normalizeInputBindings } from "./input-binding.ts";
import { createInputAttachmentManager, createInputAwareSource } from "./input-attachment.ts";
import {
  combineInterruptCleanupFailure,
  applySytuiRunSignal,
  createReadHandler,
  cleanupRunHandlers,
  createSytuiInteractionLifecycle,
  createInterruptLifecycle,
  installInterruptHandlers,
  installProcessFailureHandlers,
  escalateProcessSignal,
  resolveRunProcessBoundary,
} from "./app-lifecycle.ts";
import type { DirectFrameHost, FrameSource, SourceAppOptions } from "./host-source.ts";
import { adaptPublicApp, adaptPublicFailure } from "./error-boundary.ts";
import { SytuiAppError } from "./errors.ts";
import { createLayoutMeasure, type LayoutMeasure } from "./layout-measure.ts";
import { assertThemeTokens } from "./theme-diagnostics.ts";
import {
  type SytuiApp,
  type SytuiInteractionOptions,
  type SytuiProcessSignal,
  type SytuiRenderContext,
  type SytuiRenderOptions,
  type SytuiRenderRoot,
  type SytuiRunReceipt,
} from "./facade-types.ts";
import { projectedHoverOwner } from "./hover-state.ts";
import { normalizePublicCommandInvocation, normalizePublicMouseEvent } from "./pointer-metadata.ts";
import { createApplicationRenderRoot } from "./render-root.ts";
import {
  assemblePublicApp,
  createSytuiAppInteraction,
  hasExplicitViewport,
  preparePublicRenderOptions,
  preparePublicViewport,
  resolvePublicTerminalPolicy,
} from "./app-assembly.ts";
import { withDefaultNativeSession } from "./native-public-bridge.ts";
import { observeRenderFeedback } from "./feedback-loop-source.ts";
import { trackNativeRoot } from "./native-facade.ts";
import { projectRenderTree } from "./semantic-render-lowering.ts";
import { createNativeMeasuredScrollContext } from "./native-facade-context.ts";
import { logEvent } from "./logging.ts";
import { profileNativeSession } from "./profile/session.ts";

export type SytuiRenderOptionsInternal = SytuiRenderOptions &
  Readonly<{
    readonly sessionGeneration?: bigint;
    /** Style the target publication will focus when a render sees no focus. */
    readonly predictInitialFocus?: boolean;
    /** The application's preferred focus target, as publication applies it. */
    readonly defaultFocusTarget?: (() => bigint | null) | undefined;
  }>;

type NativeResize = (columns: number, rows: number) => void;
type FacadeInteraction = ReturnType<typeof createFacadeInteractionHost>;
type FacadeState<State> = { app: SytuiApp<State> | null; current?: FacadeInteraction };

function trackedApplicationRoot<State>(
  canonicalRenderRoot: SytuiRenderRoot,
  inputAttachments: ReturnType<typeof createInputAttachmentManager>,
  configuredKeymap: Parameters<typeof createApplicationRenderRoot>[2],
  interactionState: FacadeState<State>,
  measured: ReturnType<typeof createNativeMeasuredScrollContext>,
  measureLayout: LayoutMeasure,
  direct?: DirectFrameHost,
): ReturnType<typeof trackNativeRoot> {
  return trackNativeRoot(
    createApplicationRenderRoot(
      canonicalRenderRoot,
      inputAttachments,
      configuredKeymap,
      () => interactionState.current?.snapshot.focusedNodeId ?? null,
      () => interactionState.current?.artifacts ?? measured.artifacts,
      measured.recordArtifacts,
      measured.forViewport,
      measureLayout,
      direct === undefined ? undefined : () => direct.inputBindings(),
    ),
  );
}

export function createSytuiRenderRootWithProvider(
  options: SytuiRenderOptionsInternal,
  styleEnvironment: () => Readonly<PublicTypes.StyleEnvironment> | undefined,
): SytuiRenderRoot {
  const defaultViewport = options.defaultViewport ?? DEFAULT_TERMINAL_DIMENSIONS;
  const warnedUtilities = new Set<string>();
  const sessionGeneration = options.sessionGeneration ?? 1n;
  let revision = 0n;
  let committedRevision = 0n;
  let committedArtifacts: InputInteractionArtifactSnapshot | null = null;
  const hoverOwners = new HoverOwnerTracker();
  return (root, context) => {
    try {
      const renderStyleEnvironment = styleEnvironment();
      const themeResult = resolveTheme(options.theme, renderStyleEnvironment);
      if (!themeResult.ok) {
        throw new SytuiAppError({
          code: "SYTUI_APP_RENDER_FAILURE",
          message: themeResult.error.code,
          remedy: themeResult.error.remedy,
        });
      }
      assertThemeTokens(themeResult.value);
      const nextRevision = revision + 1n;
      const viewport = context.interaction.viewport ?? defaultViewport;
      const hoveredNodeId = projectedHoverOwner(hoverOwners.ownerId, committedArtifacts, context);
      const project = (renderContext: SytuiRenderContext) =>
        projectRenderTree(root, renderContext, {
          baseRevision: revision === 0n ? null : revision,
          committedArtifacts,
          hoveredNodeId,
          revision: nextRevision,
          sessionGeneration,
          styleEnvironment: renderStyleEnvironment,
          theme: options.theme,
          viewport,
          ...(options.strictUtilities === undefined
            ? {}
            : { strictUtilities: options.strictUtilities }),
          onUtilityWarning: (diagnostic) => {
            const key = `${diagnostic.elementId}\0${diagnostic.token}`;
            if (process.env.NODE_ENV === "production" || warnedUtilities.has(key)) return;
            warnedUtilities.add(key);
            logEvent("warn", "sytui.style.unsupported", { ...diagnostic });
          },
        });
      let { projected, semantic } = project(context);
      // Style the target publication will focus in this frame, not the next.
      const defaultFocusTarget = options.defaultFocusTarget?.() ?? null;
      const predictedFocus =
        options.predictInitialFocus === true && context.interaction.focusedNodeId === null
          ? predictedInitialFocus(semantic.value.interaction, defaultFocusTarget)
          : null;
      if (predictedFocus !== null) {
        const focused = project(
          Object.freeze({
            ...context,
            interaction: Object.freeze({ ...context.interaction, focusedNodeId: predictedFocus }),
          }),
        );
        // Focus styles can change eligibility; keep the prediction only when
        // publication would still choose the same target.
        if (
          predictedInitialFocus(focused.semantic.value.interaction, defaultFocusTarget) ===
          predictedFocus
        ) {
          ({ projected, semantic } = focused);
        }
      }
      revision = nextRevision;
      const artifacts = createInputInteractionArtifactSnapshot({
        accessibility: semantic.value.accessibility,
        bindings: semantic.value.interaction.bindings,
        commandTargets: semantic.value.interaction.commandTargets,
        focusOrder: semantic.value.interaction.focusOrder,
        focusScopes: semantic.value.interaction.focusScopes,
        hitRegions: semantic.value.interaction.hitRegions,
        lifecycleTargets: Object.freeze(
          [...projected.value.lifecycleMetadata].map(([nodeId, metadata]) =>
            Object.freeze({ nodeId: BigInt(nodeId), metadata }),
          ),
        ),
        parents: semantic.value.interaction.parents,
        sceneRevision: projected.value.scene.revision,
        sessionGeneration: projected.value.scene.sessionGeneration,
        targets: semantic.value.interaction.targets,
      });
      return Object.freeze({
        artifacts,
        nativeRoot: projected.value.nativeRoot,
        nativeFrameId: nextRevision.toString(10),
        nativeOnly: true as const,
        onCommit: (): void => {
          if (nextRevision < committedRevision) return;
          committedRevision = nextRevision;
          committedArtifacts = artifacts;
          hoverOwners.commit(hoveredNodeId);
        },
        scene: projected.value.scene,
        syntheticNodeIds: projected.value.syntheticNodeIds,
        targetIdentities: projected.value.targetIdentities,
      });
    } catch (cause: unknown) {
      throw adaptPublicFailure(cause);
    }
  };
}

/** Create a source-backed app on the canonical Node host. Internal: applications enter through `run`. */
export function createSourceApp<State>(options: SourceAppOptions<State>): SytuiApp<State> {
  return createSourceAppInternal(options, false);
}

/** Tells the direct React source about the running host: its focus, `ref.focus()` and presentation inputs. */
function bindDirectHost<State>(
  source: Pick<FrameSource<State>, "direct" | "invalidate">,
  interactionState: FacadeState<State>,
  assemblyState: AssemblyState<State>,
  { theme }: { readonly theme?: PublicTypes.SytuiTheme | undefined },
  { interactionOptions }: Pick<SourceAppOptions<State>, "interactionOptions">,
): void {
  source.direct?.bind({
    defaultFocusTarget: () => interactionOptions?.defaultFocusTarget?.() ?? null,
    focusedNode: () => interactionState.current?.snapshot.focusedNodeId ?? null,
    focus: (node) => {
      const app = interactionState.app;
      if (app === undefined || app === null) throw new TypeError("the application has not started");
      // A node created in the commit being rendered is not published yet, and focus moves are
      // refused while a publication finalizes: the host applies the request at the next
      // publication, and the throw makes the graph retry it after publications that still lack
      // the node or were overtaken by other focus moves.
      if (app.interaction.focus(node).ok) return;
      app.interaction.focusOnPublish(node);
      source.invalidate?.("controller");
      throw new TypeError("focus is waiting for the next publication");
    },
    style: () => ({ theme, styleEnvironment: assemblyState.assembled?.app.styleEnvironment }),
  });
}

/** An accepted commit is also a publication: focus moves it made reach `onFocus`/`onBlur`. */
function directAcceptedCommit(
  direct: DirectFrameHost | undefined,
  measured: ReturnType<typeof createNativeMeasuredScrollContext>,
): { readonly onAcceptedAppliedCommit?: (commit: NativeAppliedCommit | null) => void } {
  if (direct === undefined) return {};
  return {
    onAcceptedAppliedCommit: (commit) => {
      measured.acceptedCommitCallbacks.onAcceptedAppliedCommit(commit);
      direct.events.acceptCommit(commit);
      if (commit !== null) direct.profile?.applied(commit.transaction);
      direct.events.syncFocus();
    },
  };
}

/** Focus requests wait for the next publication; the invalidation makes the host render one. */
function hostFrameSource<State>(
  configured: FrameSource<State>,
  attachments: ReturnType<typeof createInputAttachmentManager>,
  measured: ReturnType<typeof createNativeMeasuredScrollContext>,
  interactionState: FacadeState<State>,
  measureLayout: LayoutMeasure,
): FrameSource<State> {
  const source = createInputAwareSource(
    configured,
    attachments,
    measured.forViewport,
    (nodeId) => {
      interactionState.app?.interaction.focusOnPublish(nodeId);
      source.invalidate?.("controller");
    },
    measureLayout,
  );
  return source;
}

/** The hosted source also owns the layout measure and releases it with the source. */
function ownLayout<State>(
  hosted: FrameSource<State>,
  layout: { readonly dispose: () => void },
): FrameSource<State> {
  return Object.freeze({
    ...hosted,
    dispose: (): void => {
      try {
        hosted.dispose();
      } finally {
        layout.dispose();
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
  layout: { readonly dispose: () => void } | null,
): void {
  ownedTextSelection?.dispose();
  layout?.dispose();
  void (interactionState.app?.dispose() ?? assemblyState.assembled?.app.close())?.catch(
    () => undefined,
  );
}

function prepareSourceAppInputs<State>(
  options: SourceAppOptions<State>,
  runOwnedJobControl: boolean,
  processBoundaryExplicit?: boolean,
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
  const advanced = profileNativeSession(
    withDefaultNativeSession(options.advanced),
    configuredSource.direct?.profile,
  );
  const jobControlOptions = resolvePublicTerminalPolicy(
    advanced,
    runOwnedJobControl,
    processBoundaryExplicit,
  );
  const explicitInputBindings = normalizeInputBindings(inputBinding, configuredInputBindings);
  const measured = createNativeMeasuredScrollContext();
  const inputAttachments = createInputAttachmentManager(explicitInputBindings);
  return {
    actionPolicy,
    actions,
    advanced,
    configuredKeymap,
    configuredSource,
    inputAttachments,
    jobControlOptions,
    measured,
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

function createSourceAppInternal<State>(
  options: SourceAppOptions<State>,
  runOwnedJobControl: boolean,
  processBoundaryExplicit?: boolean,
): SytuiApp<State> {
  const assemblyState: AssemblyState<State> = { assembled: null };
  const interactionState: FacadeState<State> = { app: null };
  const ownsTextSelection = options.textSelection === undefined;
  const textSelection = options.textSelection ?? new TextSelectionController();
  let layout: ReturnType<typeof createLayoutMeasure> | null = null;
  try {
    const {
      actionPolicy,
      actions,
      advanced,
      configuredKeymap,
      configuredSource,
      inputAttachments,
      jobControlOptions,
      measured,
      render,
      theme,
    } = prepareSourceAppInputs(options, runOwnedJobControl, processBoundaryExplicit);
    // Presentation inputs resolve lazily: the render options and assembled app follow the source.
    layout = createLayoutMeasure(() => ({
      theme: canonicalRenderOptions.theme,
      styleEnvironment: assemblyState.assembled?.app.styleEnvironment,
    }));
    const hosted = hostFrameSource(
      configuredSource,
      inputAttachments,
      measured,
      interactionState,
      layout.measure,
    );
    const source = ownLayout(hosted, layout);
    const interactionLifecycle = createSytuiInteractionLifecycle();
    const { canonicalRenderOptions, styledMouseEnvironment } = preparePublicRenderOptions(
      render,
      theme,
      options.styleEnvironment,
      advanced,
    );
    const trackedRoot = trackedApplicationRoot(
      source.direct?.renderRoot ??
        createSytuiRenderRootWithProvider(
          {
            ...canonicalRenderOptions,
            predictInitialFocus: true,
            defaultFocusTarget: options.interactionOptions?.defaultFocusTarget,
          },
          () => assemblyState.assembled?.app.styleEnvironment,
        ),
      inputAttachments,
      configuredKeymap,
      interactionState,
      measured,
      layout.measure,
      source.direct,
    );
    bindDirectHost(source, interactionState, assemblyState, canonicalRenderOptions, options);
    const { dimensions, terminalDimensions } = preparePublicViewport(options, render);
    let nativeResize: NativeResize | null = null,
      lifecycle = createInterruptLifecycle(advanced?.interrupts?.enabled !== false);
    const interactionAssembly = createSytuiAppInteraction({
      actions,
      actionPolicy,
      bindings: () => [...inputAttachments.bindings(), ...(source.direct?.inputBindings() ?? [])],
      currentArtifacts: () => interactionState.current?.artifacts ?? measured.artifacts,
      currentFocusedNodeId: () => interactionState.current?.snapshot.focusedNodeId ?? null,
      dimensions,
      existingInteractionOptions: materializeInteractionOptions(options.interactionOptions),
      initiallyAdmitted: jobControlOptions.terminalOwnership !== "native",
      interactionLifecycle,
      invalidate: () => source.invalidate?.("controller"),
      keymap: configuredKeymap,
      lifecycle,
      onNativeResize: (columns, rows) => nativeResize?.(columns, rows),
      textSelection,
    });
    interactionState.current = interactionAssembly.publicInteraction;
    const { app: attachedApp, resize } = assemblePublicApp({
      advanced,
      canonicalRenderOptions,
      configuredDimensions: hasExplicitViewport(advanced, render) ? terminalDimensions : undefined,
      dimensions,
      terminalDimensions,
      interaction: interactionAssembly.publicInteraction,
      interactionLifecycle,
      interactionOptions: interactionAssembly.interactionOptions,
      interactionSurface: interactionAssembly.interactionSurface,
      keymap: configuredKeymap,
      lifecycle,
      jobControlOptions,
      onAssembled: (nextAssembled) => {
        assemblyState.assembled = nextAssembled;
      },
      onInteractionApp: (app) => {
        interactionState.app = app;
      },
      ...measured.acceptedCommitCallbacks,
      ...directAcceptedCommit(source.direct, measured),

      onRead: createReadHandler(advanced?.interrupts, advanced?.onRead, lifecycle.requestClose),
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
    nativeResize = resize;
    return publicApp(lifecycle, attachedApp, source.direct);
  } catch (cause: unknown) {
    abandonApp(interactionState, assemblyState, ownsTextSelection ? textSelection : null, layout);
    throw adaptPublicFailure(cause);
  }
}

/** Run a source-backed app with process-owned signals, failures and cleanup until exit. Internal: see `run`. */
export async function runSourceApp<State>(
  options: SourceAppOptions<State>,
  onCreated?: (app: SytuiApp<State>) => void,
): Promise<SytuiRunReceipt> {
  tuneHeapForApp();
  const interrupts = options.advanced?.interrupts;
  let processBoundary: ReturnType<typeof resolveRunProcessBoundary>;
  try {
    processBoundary = resolveRunProcessBoundary(interrupts);
  } catch (cause: unknown) {
    throw adaptPublicFailure(cause);
  }
  const ownedProcessHooks = processBoundary.owned;
  const app = createSourceAppInternal(options, true, processBoundary.explicit);
  let removeSignals: (() => void) | null = null;
  let removeProcessFailures: (() => void) | null = null;
  let processSignal: SytuiProcessSignal | null = null;
  let processFailure: { readonly cause: unknown } | null = null;
  let outcome:
    | Readonly<{ readonly kind: "fulfilled"; readonly value: SytuiRunReceipt }>
    | Readonly<{ readonly kind: "rejected"; readonly cause: unknown }>
    | null = null;
  try {
    removeSignals = installInterruptHandlers(
      app,
      options.advanced?.interrupts,
      (signal) => {
        processSignal = escalateProcessSignal(processSignal, signal);
      },
      ownedProcessHooks ?? undefined,
    );
    removeProcessFailures = installProcessFailureHandlers(
      app,
      options.advanced?.interrupts,
      (_event, cause): void => {
        processFailure ??= Object.freeze({ cause });
      },
      ownedProcessHooks ?? undefined,
    );
    onCreated?.(app);
    const running = app.run();
    outcome = Object.freeze({ kind: "fulfilled", value: await running });
  } catch (cause: unknown) {
    let failure: unknown = cause;
    try {
      await app.dispose();
    } catch (disposeCause: unknown) {
      failure = combineInterruptCleanupFailure(failure, disposeCause);
    }
    outcome = Object.freeze({ kind: "rejected", cause: failure });
  }
  outcome = cleanupRunHandlers(outcome, removeSignals, removeProcessFailures);
  if (outcome === null) {
    throw new SytuiAppError({
      code: "SYTUI_APP_INVALID_STATE",
      message: "an empty run outcome",
      remedy: "retry the application run",
    });
  }
  const pendingProcessFailure = processFailure as { readonly cause: unknown } | null;
  if (pendingProcessFailure !== null) {
    if (ownedProcessHooks === null) {
      throw new SytuiAppError({
        code: "SYTUI_APP_INVALID_STATE",
        message: "a fatal process failure without an owned process boundary",
        remedy: "provide an owned process boundary or use caller-owned signal policy",
      });
    }
    ownedProcessHooks.rethrow(pendingProcessFailure.cause);
  }
  if (processSignal !== null && processSignal !== "interrupt" && processSignal !== "terminate") {
    if (ownedProcessHooks === null) {
      throw new SytuiAppError({
        code: "SYTUI_APP_INVALID_STATE",
        message: "a terminating process signal without an owned process boundary",
        remedy: "provide an owned process boundary or use caller-owned signal policy",
      });
    }
    ownedProcessHooks.raise(processSignal);
  }
  if (outcome.kind === "rejected") throw adaptPublicFailure(outcome.cause);
  return applySytuiRunSignal(outcome.value, processSignal);
}

/** Familiar alias for the default SyTUI application entry point. */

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
    message: compiled.error.received.join(", "),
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

function materializeInteractionOptions(
  options: SytuiInteractionOptions | undefined,
): InputInteractionHostOptions | undefined {
  if (options === undefined) return undefined;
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
