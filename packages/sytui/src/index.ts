import {
  CommandRegistry,
  createStyleStateSnapshot,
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
  parseTerminalDimensions,
  readStreamDimensions,
  type InputInteractionHostOptions,
  type createFacadeInteractionHost,
  type InputInteractionArtifactSnapshot,
  type NodeTerminalApp,
  type StdioInputStream,
  type StdioOutputStream,
  type TerminalDimensions,
} from "@sytui/host-node";
import { lowerSemanticTreeWithMetadata, semanticArtifactsForScene } from "@sytui/jsx";
import type * as PublicTypes from "./public-types.ts";
import { compileKeymap, transportParserLimits } from "./keymap.ts";
import { createActionInteractionOptions, normalizeInputBindings } from "./input-binding.ts";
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
import { adaptPublicApp, adaptPublicFailure } from "./error-boundary.ts";
import { SytuiAppError } from "./errors.ts";
import {
  DEFAULT_FOOTER_HEIGHT,
  DEFAULT_RESOURCE_PROFILE,
  type SytuiApp,
  type SytuiAppOptions,
  type SytuiAdvancedAppOptions,
  type SytuiAppSource,
  type SytuiAppSourceOptions,
  type ExternalOutputMode,
  type ScreenMode,
  type SytuiInteractionOptions,
  type SytuiInteractionReceipt,
  type SytuiProcessSignal,
  type SytuiRenderContext,
  type SytuiRenderOptions,
  type SytuiRenderRoot,
  type SytuiRunReceipt,
  type SytuiStaticSource,
} from "./facade-types.ts";
import { projectedHoverOwner } from "./hover-state.ts";
import {
  applyMouseCaptureStyle,
  mergeStyleEnvironments,
  resolveCanonicalRenderOptions,
} from "./mouse-capture.ts";
import { normalizePublicCommandInvocation, normalizePublicMouseEvent } from "./pointer-metadata.ts";
import { createApplicationRenderRoot } from "./render-root.ts";
import { createPublicInteraction } from "./public-interaction.ts";
import { assemblePublicApp, resolvePublicTerminalPolicy } from "./app-assembly.ts";
import { createSourceScheduler } from "./source-scheduler.ts";
import { trackNativeRoot } from "./native-facade.ts";

export type * from "./public-types.ts";
export type * from "./capabilities.ts";
export * from "./adapters.ts";
export * from "./extension-adapter.ts";

export {
  compileKeymap,
  defineKeymap,
  formatCommandConflict,
  formatCanonicalKeySequence,
  formatKeySequence,
  formatKeySignature,
  parseKeySequence,
} from "./keymap.ts";

export { cx } from "./class-names.ts";

export {
  SytuiAppError,
  formatSytuiError,
  isSytuiError,
  type SytuiAppErrorOptions,
  type SytuiError,
} from "./errors.ts";

export * from "./error-diagnostics.ts";

export type {
  SytuiActionHandlers,
  SytuiActionPolicy,
  SytuiInputClipboardCapability,
  SytuiInputClipboard,
  SytuiInputClipboardOperationOptions,
  SytuiInputClipboardReadReceipt,
  SytuiInputClipboardResult,
  SytuiInputClipboardWriteReceipt,
  SytuiInputBinding,
  SytuiInputClipboardWriter,
  SytuiTextInputController,
} from "./input-binding.ts";
export {
  attachInput,
  createInputAttachment,
  createInputRef,
  type SytuiInputAttachment,
  type SytuiInputAttachmentController,
  type SytuiInputAttachmentOptions,
} from "./input-attachment.ts";
export { createControllerSource } from "./controller-source.ts";
export type {
  SytuiControllerMap,
  SytuiControllerSource,
  SytuiControllerSourceInput,
  SytuiControllerSourceOptions,
} from "./controller-source.ts";
export * from "./theme.ts";

export { DEFAULT_RESOURCE_PROFILE };
export { DEFAULT_FOOTER_HEIGHT };
export type * from "./facade-types.ts";
export {
  createSourceScheduler,
  createSourceTransactionScheduler,
  type SourceTransaction,
  type SourceTransactionScheduler,
  type SytuiSourceSchedulerOptions,
} from "./source-scheduler.ts";

export function createAppSource<State>(
  options: SytuiAppSourceOptions<State>,
): SytuiAppSource<State> {
  let state = options.initialState;
  let disposed = false;
  const scheduler = createSourceScheduler();
  const source: SytuiAppSource<State> = {
    scheduler,
    getSnapshot: (): State => state,
    render: (snapshot: State, context?: PublicTypes.RenderContext): PublicTypes.UIElement =>
      options.render(snapshot, context),
    subscribe: (listener: () => void): (() => void) => {
      if (disposed) return () => undefined;
      return scheduler.subscribe(() => listener());
    },
    setState: (next: State): void => {
      if (disposed) return;
      if (Object.is(next, state)) return;
      state = next;
      scheduler.invalidate("source");
    },
    updateState: (updater: (current: State) => State): void => {
      if (disposed) return;
      const nextState = updater(state);
      if (Object.is(nextState, state)) return;
      state = nextState;
      scheduler.invalidate("source");
    },
    beginTransaction: (): PublicTypes.SytuiSourceTransaction => {
      const previous = state;
      return scheduler.beginTransaction(() => {
        state = previous;
      });
    },
    transaction: <Value>(run: () => Value): Value => {
      const transaction = source.beginTransaction();
      try {
        const value = run();
        transaction.commit();
        return value;
      } catch (cause: unknown) {
        if (transaction.active) transaction.rollback();
        throw cause;
      }
    },
    batch: <Value>(run: () => Value): Value => source.transaction(run),
    runTransaction: <Value>(run: () => Value): Value => source.transaction(run),
    invalidate: (change): void => scheduler.invalidate(change),
    flush: (): PublicTypes.SytuiSourceCommit | null => scheduler.flush(),
    whenIdle: (): Promise<void> => scheduler.whenIdle(),
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      scheduler.dispose();
    },
  };

  return Object.freeze(source);
}

/**
 * Wrap one element in a source for apps that do not need application state.
 * A factory receives the live render context when the host has one.
 */
export function staticSource(element: SytuiStaticSource): SytuiAppSource<null> {
  return createAppSource({
    initialState: null,
    render: (_state: null, context?: PublicTypes.RenderContext): PublicTypes.UIElement =>
      typeof element === "function" ? element(context) : element,
  });
}

/**
 * Create the canonical renderer bridge for one terminal app instance.
 *
 * Each root is lowered to semantic metadata through `@sytui/jsx`; native
 * reconciliation owns layout, visual frame construction, and terminal bytes.
 */
export function createSytuiRenderRoot(options: SytuiRenderOptions = {}): SytuiRenderRoot {
  return createSytuiRenderRootWithProvider(options, () => options.styleEnvironment);
}

type SytuiRenderOptionsInternal = SytuiRenderOptions &
  Readonly<{
    readonly sessionGeneration?: bigint;
  }>;

type NativeResize = (columns: number, rows: number) => void;
type FacadeInteraction = ReturnType<typeof createFacadeInteractionHost>;
type FacadeState<State> = { app: SytuiApp<State> | null; current?: FacadeInteraction };

function createSytuiRenderRootWithProvider(
  options: SytuiRenderOptionsInternal,
  styleEnvironment: () => Readonly<PublicTypes.StyleEnvironment> | undefined,
): SytuiRenderRoot {
  const defaultViewport = options.defaultViewport ?? DEFAULT_TERMINAL_DIMENSIONS;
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
          cause: themeResult.error.received.join(", "),
        });
      }
      const nextRevision = revision + 1n;
      const viewport = context.interaction.viewport ?? defaultViewport;
      const hoveredNodeId = projectedHoverOwner(hoverOwners.ownerId, committedArtifacts, context);
      const styleState = committedStyleState(committedArtifacts, context, hoveredNodeId);
      const semanticOptions = {
        baseRevision: revision === 0n ? null : revision,
        focusedNodeId: context.interaction.focusedNodeId,
        revision: nextRevision,
        sessionGeneration,
        theme: options.theme,
        styleEnvironment: renderStyleEnvironment,
        viewport,
        ...(styleState === undefined ? {} : { styleState }),
      };
      const projected = lowerSemanticTreeWithMetadata(root, semanticOptions);
      if (!projected.ok) {
        throw new SytuiAppError({
          code: "SYTUI_APP_RENDER_FAILURE",
          message: projected.error.code,
          remedy: projected.error.remedy,
          cause: projected.error.received.join(", "),
        });
      }
      const semantic = semanticArtifactsForScene(
        projected.value.scene,
        context.interaction.focusedNodeId,
        projected.value.syntheticNodeIds,
      );
      if (!semantic.ok) {
        throw new SytuiAppError({
          code: "SYTUI_APP_RENDER_FAILURE",
          message: semantic.error.code,
          remedy: semantic.error.remedy,
          cause: semantic.error.received.join(", "),
        });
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

/**
 * Reuse only the last artifact publication when lowering stateful styles.
 * Lowering never publishes into this closure; the commit callback runs after
 * the host accepts the semantic publication and native output can reconcile it.
 */
function committedStyleState(
  artifacts: InputInteractionArtifactSnapshot | null,
  context: SytuiRenderContext,
  hoveredNodeId: bigint | null,
): ReturnType<typeof createStyleStateSnapshot> | undefined {
  if (artifacts === null) return undefined;
  const targetIds = new Set<string>(artifacts.targets.map((target) => target.nodeId.toString(10)));
  const focusedNodeId = context.interaction.focusedNodeId;
  const committedFocus =
    focusedNodeId !== null && targetIds.has(focusedNodeId.toString(10)) ? focusedNodeId : null;
  const semanticState = committedSemanticState(artifacts, targetIds);
  const activeNodeIds = activeStyleNodeIds(context.events, targetIds);
  return createStyleStateSnapshot({
    activeNodeIds,
    disabledNodeIds: semanticState.disabledNodeIds,
    focusedNodeId: committedFocus,
    hoveredNodeId,
    interaction: artifacts,
    selectedNodeIds: semanticState.selectedNodeIds,
  });
}

function committedSemanticState(
  artifacts: InputInteractionArtifactSnapshot,
  targetIds: ReadonlySet<string>,
): {
  readonly disabledNodeIds: readonly bigint[];
  readonly selectedNodeIds: readonly bigint[];
} {
  const disabled: bigint[] = [];
  const selected: bigint[] = [];
  const disabledSeen = new Set<string>();
  const selectedSeen = new Set<string>();
  for (const node of artifacts.accessibility.nodes) {
    if (!targetIds.has(node.id)) continue;
    if (node.state.disabled && !disabledSeen.has(node.id)) {
      disabledSeen.add(node.id);
      disabled.push(BigInt(node.id));
    }
    if (node.state.selected && !selectedSeen.has(node.id)) {
      selectedSeen.add(node.id);
      selected.push(BigInt(node.id));
    }
  }
  return Object.freeze({
    disabledNodeIds: Object.freeze(disabled),
    selectedNodeIds: Object.freeze(selected),
  });
}

function activeStyleNodeIds(
  events: readonly SytuiInteractionReceipt[],
  targetIds: ReadonlySet<string>,
): readonly bigint[] {
  let active: bigint | null = null;
  for (const receipt of events) {
    if (receipt.event.type !== "mouse") continue;
    const targetId = receipt.pointer?.targetId ?? receipt.targetId;
    if (targetId === null || !targetIds.has(targetId.toString(10))) continue;
    if (receipt.event.action === "press") active = targetId;
    else if (receipt.event.action === "release") active = null;
  }
  return active === null ? Object.freeze([]) : Object.freeze([active]);
}

/** Create a source-backed app using SyTUI's canonical Node host and renderer. */
export function createSytuiApp<State>(options: SytuiAppOptions<State>): SytuiApp<State> {
  return createSytuiAppInternal(options, false);
}

function createSytuiAppInternal<State>(
  options: SytuiAppOptions<State>,
  runOwnedJobControl: boolean,
  processBoundaryExplicit?: boolean,
): SytuiApp<State> {
  const assemblyState: {
    assembled: NodeTerminalApp<State, PublicTypes.UIElement> | null;
  } = { assembled: null };
  const interactionState: FacadeState<State> = { app: null };
  const ownsTextSelection = options.textSelection === undefined;
  const textSelection = options.textSelection ?? new TextSelectionController();
  try {
    const configuredKeymap = resolveConfiguredKeymap(options.keymap, options.keymapOptions);
    const {
      actionPolicy,
      actions,
      inputBinding,
      inputBindings: configuredInputBindings,
      render,
      source: configuredSource,
      theme,
    } = options;
    const advanced = options.advanced;
    const jobControlOptions = resolvePublicTerminalPolicy(
      advanced,
      runOwnedJobControl,
      processBoundaryExplicit,
    );
    const explicitInputBindings = normalizeInputBindings(inputBinding, configuredInputBindings);
    const inputAttachmentManager = createInputAttachmentManager(explicitInputBindings);
    const source = createInputAwareSource(configuredSource, inputAttachmentManager);
    const interactionLifecycle = createSytuiInteractionLifecycle();
    let latestArtifacts: InputInteractionArtifactSnapshot | null = null;
    const renderParts = splitRenderOptions(render);
    const requestedStyleEnvironment = mergeStyleEnvironments(
      options.styleEnvironment,
      renderParts.styleEnvironment,
    );
    const styledMouseEnvironment = applyMouseCaptureStyle(requestedStyleEnvironment, advanced);
    const canonicalRenderOptions = resolveCanonicalRenderOptions(renderParts.options, theme);
    const canonicalRenderRoot = createSytuiRenderRootWithProvider(
      canonicalRenderOptions,
      () => assemblyState.assembled?.app.styleEnvironment,
    );
    const trackedRoot = trackNativeRoot(
      createApplicationRenderRoot(
        canonicalRenderRoot,
        inputAttachmentManager,
        configuredKeymap,
        () => interactionState.current?.snapshot.focusedNodeId ?? null,
        () => interactionState.current?.artifacts ?? latestArtifacts,
        (artifacts) => {
          latestArtifacts = artifacts ?? latestArtifacts;
        },
      ),
    );
    const existingInteractionOptions = materializeInteractionOptions(options.interactionOptions);
    const interactionOptions = createActionInteractionOptions(
      existingInteractionOptions,
      actions,
      actionPolicy,
      inputAttachmentManager.bindings,
      () => interactionState.current?.artifacts ?? latestArtifacts,
      () => interactionState.current?.snapshot.focusedNodeId ?? null,
      () => ({ signal: interactionLifecycle.signal }),
    );
    const terminalDimensions = initialTerminalViewport(options, render);
    const dimensions = initialViewport(options, render, terminalDimensions);
    let nativeResize: NativeResize | null = null,
      lifecycle = createInterruptLifecycle(advanced?.interrupts?.enabled !== false);
    const [publicInteraction, interactionSurface, suppressNativeResize] = createPublicInteraction(
      existingInteractionOptions,
      interactionOptions,
      dimensions,
      configuredKeymap,
      lifecycle.requestClose,
      interactionLifecycle,
      (columns, rows) => nativeResize?.(columns, rows),
      () => source.invalidate?.("controller"),
      textSelection,
      () => source.invalidate?.("controller"),
    );
    interactionState.current = publicInteraction;
    const { app: attachedApp, resize } = assemblePublicApp({
      advanced,
      canonicalRenderOptions,
      configuredDimensions: hasExplicitViewport(advanced, render) ? terminalDimensions : undefined,
      dimensions,
      terminalDimensions,
      interaction: publicInteraction,
      interactionLifecycle,
      interactionOptions,
      interactionSurface,
      keymap: configuredKeymap,
      lifecycle,
      jobControlOptions,
      onAssembled: (nextAssembled) => {
        assemblyState.assembled = nextAssembled;
      },
      onInteractionApp: (app) => {
        interactionState.app = app;
      },
      onRead: createReadHandler(advanced?.interrupts, advanced?.onRead, lifecycle.requestClose),
      parserLimits: transportParserLimits(configuredKeymap),
      renderRoot: trackedRoot.renderRoot,
      source,
      styleEnvironment: styledMouseEnvironment,
      suppressNativeResize,
      textSelection,
      ownsTextSelection,
      trackedRoot,
    });
    nativeResize = resize;
    return (lifecycle.attach(() => attachedApp.close()), adaptPublicApp(attachedApp));
  } catch (cause: unknown) {
    if (ownsTextSelection) textSelection.dispose();
    void (interactionState.app?.dispose() ?? assemblyState.assembled?.app.close())?.catch(
      () => undefined,
    );
    throw adaptPublicFailure(cause);
  }
}

/** Run a source-backed app until the canonical host returns its receipt. */
export async function runSytuiApp<State>(
  options: SytuiAppOptions<State>,
): Promise<SytuiRunReceipt> {
  const interrupts = options.advanced?.interrupts;
  let processBoundary: ReturnType<typeof resolveRunProcessBoundary>;
  try {
    processBoundary = resolveRunProcessBoundary(interrupts);
  } catch (cause: unknown) {
    throw adaptPublicFailure(cause);
  }
  const ownedProcessHooks = processBoundary.owned;
  const app = createSytuiAppInternal(options, true, processBoundary.explicit);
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
    outcome = Object.freeze({ kind: "fulfilled", value: await app.run() });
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
export function createApp<State>(options: SytuiAppOptions<State>): SytuiApp<State> {
  return createSytuiApp(options);
}

/** Run the default SyTUI application entry point until it exits. */
export function runApp<State>(options: SytuiAppOptions<State>): Promise<SytuiRunReceipt> {
  return runSytuiApp(options);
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
  options: SytuiAppOptions<State>,
  render: SytuiRenderOptions | undefined,
  terminalDimensions = initialTerminalViewport(options, render),
): TerminalDimensions {
  const advanced = options.advanced;
  const screen = resolveFacadeScreenOptions(
    advanced?.screenMode,
    advanced?.footerHeight,
    advanced?.externalOutputMode,
  );
  const geometry = facadeScreenGeometry(screen.screenMode, screen.footerHeight, terminalDimensions);
  return Object.freeze({ columns: geometry.renderWidth, rows: geometry.renderHeight });
}

function initialTerminalViewport<State>(
  options: SytuiAppOptions<State>,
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

function resolveFacadeScreenOptions(
  screenMode: ScreenMode | undefined,
  footerHeight: number | undefined,
  externalOutputMode: ExternalOutputMode | undefined,
): Readonly<{
  readonly screenMode: ScreenMode;
  readonly footerHeight: number;
  readonly externalOutputMode: ExternalOutputMode;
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
    resolvedScreenMode === "split-footer"
      ? normalizeFacadeFooterHeight(footerHeight)
      : DEFAULT_FOOTER_HEIGHT;
  const resolvedExternalOutputMode =
    externalOutputMode ??
    (resolvedScreenMode === "split-footer" ? "capture-stdout" : "passthrough");
  if (
    resolvedExternalOutputMode !== "capture-stdout" &&
    resolvedExternalOutputMode !== "passthrough"
  ) {
    throw new TypeError("externalOutputMode must be capture-stdout or passthrough");
  }
  if (resolvedExternalOutputMode === "capture-stdout" && resolvedScreenMode !== "split-footer") {
    throw new TypeError('externalOutputMode "capture-stdout" requires screenMode "split-footer"');
  }
  return Object.freeze({
    screenMode: resolvedScreenMode,
    footerHeight: normalizedFooterHeight,
    externalOutputMode: resolvedExternalOutputMode,
  });
}

function normalizeFacadeFooterHeight(value: number | undefined): number {
  if (value === undefined) return DEFAULT_FOOTER_HEIGHT;
  if (!Number.isFinite(value)) throw new TypeError("footerHeight must be a finite number");
  const normalized = Math.trunc(value);
  if (normalized <= 0) throw new TypeError("footerHeight must be greater than 0");
  return normalized;
}

function facadeScreenGeometry(
  screenMode: ScreenMode,
  footerHeight: number,
  terminalDimensions: TerminalDimensions,
): Readonly<{ readonly renderWidth: number; readonly renderHeight: number }> {
  const effectiveFooterHeight =
    screenMode === "split-footer" ? Math.min(footerHeight, terminalDimensions.rows) : 0;
  return Object.freeze({
    renderWidth: terminalDimensions.columns,
    renderHeight: screenMode === "split-footer" ? effectiveFooterHeight : terminalDimensions.rows,
  });
}

function hasExplicitViewport(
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
  try {
    return stream.isTTY === true;
  } catch {
    return false;
  }
}
