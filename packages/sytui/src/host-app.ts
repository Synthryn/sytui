import { tuneHeapForApp } from "./process-memory.ts";
import {
  CommandRegistry,
  EventDispatcher,
  FocusManager,
  HitTester,
} from "./core/index.ts";
import { TextSelectionController } from "./controllers/index.ts";
import {
  type InputInteractionHostOptions,
  type createFacadeInteractionHost,
  type NativeAppliedCommit,
  type NodeTerminalApp,
} from "./host/index.ts";
import type * as PublicTypes from "./public-types.ts";
import { compileKeymap, transportParserLimits } from "./keymap.ts";
import { environmentValue } from "./env/env.ts";
import {
  dispatchInputController,
  normalizeInputBindings,
  type SytuiInputBinding,
} from "./input-binding.ts";
import { cancelInputCompositions } from "./input-binding-composition.ts";
import {
  combineInterruptCleanupFailure,
  applySytuiRunSignal,
  createReadHandler,
  cleanupRunHandlers,
  createSytuiInteractionLifecycle,
  createInterruptLifecycle,
  installInterruptHandlers,
  installProcessFailureHandlers,
  resolveRunProcessBoundary,
} from "./app-lifecycle.ts";
import { escalateProcessSignal } from "./app-process-hooks.ts";
import type {
  DirectFrameHost,
  FrameSource,
  SourceAppOptions,
} from "./host-source.ts";
import { adaptPublicApp, adaptPublicFailure } from "./error-boundary.ts";
import { SytuiAppError } from "./errors.ts";
import {
  type SytuiApp,
  type SytuiInteractionOptions,
  type SytuiProcessSignal,
  type SytuiRunReceipt,
} from "./facade-types.ts";
import {
  normalizePublicCommandInvocation,
  normalizePublicMouseEvent,
} from "./pointer-metadata.ts";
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
import { logEvent } from "./logging.ts";
import { trackNativeRoot } from "./native-facade.ts";
import { createNativeMeasuredScrollContext } from "./native-facade-context.ts";
import { profileNativeSession } from "./profile/session.ts";

type NativeResize = (columns: number, rows: number) => void;
type FacadeInteraction = ReturnType<typeof createFacadeInteractionHost>;
type FacadeState<State> = {
  app: SytuiApp<State> | null;
  current?: FacadeInteraction;
};

/** Create a source-backed app on the canonical Node host. Internal: applications enter through `run`. */
export function createSourceApp<State>(
  options: SourceAppOptions<State>,
): SytuiApp<State> {
  return createSourceAppInternal(options, false);
}

/** Tells the direct React source about the running host: its focus, `ref.focus()` and presentation inputs. */
function bindDirectHost<State>(
  source: Pick<FrameSource<State>, "direct" | "invalidate">,
  interactionState: FacadeState<State>,
  assemblyState: AssemblyState<State>,
  { theme }: { readonly theme?: PublicTypes.SytuiTheme | undefined },
  { interactionOptions }: Pick<SourceAppOptions<State>, "interactionOptions">,
  inputBindings: readonly SytuiInputBinding[],
): void {
  source.direct.bind({
    isInputBound: (node) =>
      inputBindings.some((binding) => binding.nodeId === node),
    defaultFocusTarget: () =>
      interactionOptions?.defaultFocusTarget?.() ?? null,
    focusedNode: () => interactionState.current?.snapshot.focusedNodeId ?? null,
    focus: (node) => {
      const app = interactionState.app;
      if (app === undefined || app === null)
        throw new TypeError("the application has not started");
      // A node created in the commit being rendered is not published yet, and focus moves are
      // refused while a publication finalizes: the host applies the request at the next
      // publication, and the throw makes the graph retry it after publications that still lack
      // the node or were overtaken by other focus moves.
      if (app.interaction.focus(node).ok) return;
      app.interaction.focusOnPublish(node);
      source.invalidate?.("controller");
      throw new TypeError("focus is waiting for the next publication");
    },
    style: () => ({
      theme,
      styleEnvironment: assemblyState.assembled?.app.styleEnvironment,
    }),
  });
}

/** An accepted commit is also a publication: focus moves it made reach `onFocus`/`onBlur`. */
function directAcceptedCommit(
  direct: DirectFrameHost | undefined,
  measured: ReturnType<typeof createNativeMeasuredScrollContext>,
): {
  readonly onAcceptedAppliedCommit?: (
    commit: NativeAppliedCommit | null,
  ) => void;
} {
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
): void {
  ownedTextSelection?.dispose();
  void (
    interactionState.app?.dispose() ?? assemblyState.assembled?.app.close()
  )?.catch(() => undefined);
}

function prepareSourceAppInputs<State>(
  options: SourceAppOptions<State>,
  runOwnedJobControl: boolean,
  processBoundaryExplicit?: boolean,
) {
  const configuredKeymap = resolveConfiguredKeymap(
    options.keymap,
    options.keymapOptions,
  );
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
    configuredSource.direct.profile,
  );
  const jobControlOptions = resolvePublicTerminalPolicy(
    advanced,
    runOwnedJobControl,
    processBoundaryExplicit,
  );
  const explicitInputBindings = normalizeInputBindings(
    inputBinding,
    configuredInputBindings,
  );
  const measured = createNativeMeasuredScrollContext();
  return {
    actionPolicy,
    actions,
    advanced,
    configuredKeymap,
    configuredSource,
    explicitInputBindings,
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
  try {
    const {
      actionPolicy,
      actions,
      advanced,
      configuredKeymap,
      configuredSource,
      explicitInputBindings,
      jobControlOptions,
      measured,
      render,
      theme,
    } = prepareSourceAppInputs(
      options,
      runOwnedJobControl,
      processBoundaryExplicit,
    );
    const source = ownInputBindings(configuredSource, explicitInputBindings);
    const interactionLifecycle = createSytuiInteractionLifecycle();
    const { canonicalRenderOptions, styledMouseEnvironment } =
      preparePublicRenderOptions(
        render,
        theme,
        options.styleEnvironment,
        advanced,
      );
    const trackedRoot = trackNativeRoot(
      createApplicationRenderRoot(
        source.direct.renderRoot,
        explicitInputBindings,
        configuredKeymap,
        () => interactionState.current?.snapshot.focusedNodeId ?? null,
        measured.recordArtifacts,
      ),
    );
    bindDirectHost(
      source,
      interactionState,
      assemblyState,
      canonicalRenderOptions,
      options,
      explicitInputBindings,
    );
    const { dimensions, terminalDimensions } = preparePublicViewport(
      options,
      render,
    );
    let nativeResize: NativeResize | null = null,
      lifecycle = createInterruptLifecycle(
        advanced?.interrupts?.enabled !== false,
      );
    const interactionAssembly = createSytuiAppInteraction({
      actions,
      actionPolicy,
      bindings: () => explicitInputBindings,
      currentArtifacts: () =>
        interactionState.current?.artifacts ?? measured.artifacts,
      currentFocusedNodeId: () =>
        interactionState.current?.snapshot.focusedNodeId ?? null,
      directKeys: source.direct.events,
      dimensions,
      existingInteractionOptions: materializeInteractionOptions(
        options.interactionOptions,
      ),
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
      configuredDimensions: hasExplicitViewport(advanced, render)
        ? terminalDimensions
        : undefined,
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

      onRead: createReadHandler(
        advanced?.interrupts,
        advanced?.onRead,
        lifecycle.requestClose,
      ),
      parserLimits: transportParserLimits(configuredKeymap),
      renderRoot: trackedRoot.renderRoot,
      source,
      styleEnvironment: styledMouseEnvironment,
      suppressNativeResize: interactionAssembly.suppressNativeResize,
      setNativePointerInputAdmission:
        interactionAssembly.setNativePointerInputAdmission,
      admitHostInputEvents: interactionAssembly.admitHostInputEvents,
      textSelection,
      ownsTextSelection,
      trackedRoot,
    });
    nativeResize = resize;
    return publicApp(lifecycle, attachedApp, source.direct);
  } catch (cause: unknown) {
    abandonApp(
      interactionState,
      assemblyState,
      ownsTextSelection ? textSelection : null,
    );
    throw adaptPublicFailure(cause);
  }
}

function logAppStart<State>(options: SourceAppOptions<State>): void {
  const output = options.advanced?.output ?? process.stdout;
  logEvent("info", "sytui.app.start", {
    columns: output.columns ?? null,
    rows: output.rows ?? null,
    term:
      options.advanced?.environment?.term ?? environmentValue("TERM") ?? null,
  });
}

function logAppExit(
  outcome:
    | Readonly<{ readonly kind: "fulfilled"; readonly value: SytuiRunReceipt }>
    | Readonly<{ readonly kind: "rejected"; readonly cause: unknown }>,
  processFailed: boolean,
  processSignal: SytuiProcessSignal | null,
): void {
  const failed = processFailed || outcome.kind === "rejected";
  logEvent("info", "sytui.app.exit", {
    reason: failed
      ? "error"
      : (processSignal ??
        (outcome.kind === "fulfilled" ? outcome.value.signal : null) ??
        "normal"),
    framesWritten:
      outcome.kind === "fulfilled" ? outcome.value.framesWritten : null,
  });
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
  logAppStart(options);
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
  const pendingProcessFailure = processFailure as {
    readonly cause: unknown;
  } | null;
  logAppExit(outcome, pendingProcessFailure !== null, processSignal);
  if (pendingProcessFailure !== null) {
    if (ownedProcessHooks === null) {
      throw new SytuiAppError({
        code: "SYTUI_APP_INVALID_STATE",
        message: "a fatal process failure without an owned process boundary",
        remedy:
          "provide an owned process boundary or use caller-owned signal policy",
      });
    }
    ownedProcessHooks.rethrow(pendingProcessFailure.cause);
  }
  if (
    processSignal !== null &&
    processSignal !== "interrupt" &&
    processSignal !== "terminate"
  ) {
    if (ownedProcessHooks === null) {
      throw new SytuiAppError({
        code: "SYTUI_APP_INVALID_STATE",
        message:
          "a terminating process signal without an owned process boundary",
        remedy:
          "provide an owned process boundary or use caller-owned signal policy",
      });
    }
    ownedProcessHooks.raise(processSignal);
  }
  if (outcome.kind === "rejected") throw adaptPublicFailure(outcome.cause);
  return applySytuiRunSignal(outcome.value, processSignal);
}

/** Familiar alias for the default SyTUI application entry point. */

function resolveConfiguredKeymap(
  input:
    PublicTypes.SytuiKeymapInput | PublicTypes.SytuiCompiledKeymap | undefined,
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
  const { onCommand, onCommandAsync, onMouse, onMouseAsync, ...handlers } =
    options;
  return {
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
    ...handlers,
    ...(onCommand === undefined
      ? {}
      : {
          onCommand: (
            invocation: PublicTypes.SytuiCommandInvocation,
          ): undefined => {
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
            await onCommandAsync(
              normalizePublicCommandInvocation(invocation),
              context,
            );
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
          ): Promise<boolean | void> =>
            onMouseAsync(normalizePublicMouseEvent(event), context),
        }),
  };
}
