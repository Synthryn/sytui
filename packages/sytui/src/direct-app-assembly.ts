import { inspect } from "node:util";
import { createElement, type ReactNode } from "react";
import { resolveTheme, type StyleEnvironment, type StyleTheme } from "@sytui/core";
import {
  NativeMutationTransactionAllocator,
  createNativeMotionAuthoring,
  type InputInteractionArtifactSnapshot,
} from "@sytui/host-node";
import {
  UIActionRegistry,
  lowerSemanticTreeWithMetadata,
  semanticArtifactsForScene,
  type SliceHandle,
} from "@sytui/jsx";
import {
  createBridgeMounter,
  createDirectRoot,
  createLegacyUsage,
  type AppServices,
  type BridgeLower,
  type BridgeMounter,
  type DirectInstance,
  type DirectRoot,
  type InteractionGraph,
  type LegacyUsage,
  type ReactRootCommittedObserver,
} from "@sytui/react";
import {
  createClassPolicy,
  createDirectEnvironment,
  type DirectEnvironmentOptions,
} from "@sytui/react/_internal/host";
import { DirectFramePublisher } from "./direct-frame-publisher.ts";
import { DirectBridgeInputs } from "./direct-bridge-inputs.ts";
import { DirectFrameSignals, createDirectFrameSource } from "./direct-frame-source.ts";
import { createDirectEvents, type DirectInputHooks } from "./direct-events.ts";
import {
  createDirectInteractionGraph,
  type DirectInteractionGraph,
} from "./direct-interaction-graph.ts";
import { isPressable, pressCommandId } from "./direct-interaction-props.ts";
import { SytuiAppError } from "./errors.ts";
import type { SytuiRenderRoot } from "./facade-types.ts";
import type { SytuiActionHandlers } from "./input-binding.ts";
import type { DirectHostBindings, FrameSource } from "./host-source.ts";
import { logEvent } from "./logging.ts";
import { assertThemeTokens } from "./theme-diagnostics.ts";
import { projectNativeRoot } from "./native-facade-theme.ts";
import {
  createTailwindCompiler,
  type TailwindCompiler,
  type TailwindCompilerOptions,
} from "./tailwind/compiler.ts";
import { encodeProgramRecord } from "./tailwind/contract.ts";
import { defaultTailwindCompiler } from "./tailwind/default-compiler.ts";
import { createThemeScopeHost, ThemeScopeHostContext } from "./theme-provider/index.ts";
import {
  FrameProfiler,
  profileEvents,
  profiledTree,
  type ResolvedProfile,
} from "./profile/index.ts";

export interface DirectAppAssemblyOptions {
  /** `run`'s `actions`: a registry the application owns or a handler map. */
  readonly actions?: SytuiActionHandlers | UIActionRegistry;
  readonly app?: AppServices;
  readonly strictUtilities?: boolean;
  /**
   * The application's own `@theme` and custom variants. Its compiler is built asynchronously, so
   * the first render waits for `ready`; without it the default-theme compiler serves synchronously.
   */
  readonly tailwind?: TailwindCompilerOptions;
  readonly sessionGeneration?: bigint;
  readonly onCommitted?: ReactRootCommittedObserver;
  /** Developer profiling settings (D-23); omitted, no profiler, `Profiler` or timer exists. */
  readonly profile?: ResolvedProfile;
}

/** The React root, its interaction graph and events, and the frame source that drives them. */
export interface DirectAppAssembly {
  readonly root: DirectRoot;
  readonly events: DirectInputHooks;
  readonly legacyUsage: LegacyUsage;
  /** The registry the host dispatches commands against. */
  readonly actionRegistry: UIActionRegistry;
  /** The frame source and render root the host drives instead of lowering a `UIElement` tree. */
  readonly source: FrameSource<null>;
  readonly renderRoot: SytuiRenderRoot;
  /** Present only when profiling is on. */
  readonly profiler: FrameProfiler | undefined;
  /** Settles once the application's Tailwind compiler exists; trees rendered before it wait for it. */
  readonly ready: Promise<void>;
  readonly render: (element: ReactNode) => void;
  /** Ends the React tree and releases every command; idempotent. */
  readonly unmount: () => void;
}

/**
 * Keeps one no-op command per pressable element, so a press the host routes to
 * `@sytui/react/<node>/press` finds a handler (the press events call `onPress`),
 * and hands bridge wrappers to the graph through its bridge calls instead of `mount`.
 */
class DirectGraphAdapter implements InteractionGraph<InputInteractionArtifactSnapshot> {
  readonly #graph: DirectInteractionGraph;
  readonly #registry: UIActionRegistry;
  readonly #leases = new Map<DirectInstance, () => void>();

  constructor(graph: DirectInteractionGraph, registry: UIActionRegistry) {
    this.#graph = graph;
    this.#registry = registry;
  }

  mount(instance: DirectInstance): void {
    if (instance.kind === "bridge") return;
    this.#graph.mount(instance);
    this.#syncPress(instance);
  }

  update(instance: DirectInstance, previous: Readonly<Record<string, unknown>>): void {
    if (instance.kind === "bridge") return;
    this.#graph.update(instance, previous);
    this.#syncPress(instance);
  }

  unmount(instance: DirectInstance): void {
    if (instance.kind === "bridge") {
      this.#graph.removeBridge(instance);
      return;
    }
    this.#leases.get(instance)?.();
    this.#leases.delete(instance);
    this.#graph.unmount(instance);
  }

  snapshot(revision: bigint, sessionGeneration: bigint): InputInteractionArtifactSnapshot {
    return this.#graph.snapshot(revision, sessionGeneration);
  }

  #syncPress(instance: DirectInstance): void {
    const pressable = isPressable(instance);
    const held = this.#leases.has(instance);
    if (pressable === held) return;
    if (!pressable) {
      this.#leases.get(instance)?.();
      this.#leases.delete(instance);
      return;
    }
    const registered = this.#registry.registerLease(
      pressCommandId(instance.handle.node),
      (): void => undefined,
    );
    if (!registered.ok) throw new TypeError(`press command registration: ${registered.error.code}`);
    this.#leases.set(instance, () => registered.value.release());
  }
}

function logFields(
  fields: Readonly<Record<string, unknown>>,
): Record<string, string | number | boolean | null> {
  return Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [
      key,
      value === null ||
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
        ? value
        : inspect(value),
    ]),
  );
}

function renderFailure(code: string, remedy: string): SytuiAppError {
  return new SytuiAppError({ code: "SYTUI_APP_RENDER_FAILURE", message: code, remedy });
}

/** The legacy pipeline for one bridge subtree: the facade's theme and style environment, as `projectRenderTree` applies them. */
function createBridgeLower(
  style: () => ReturnType<DirectHostBindings["style"]>,
  strictUtilities: boolean | undefined,
  sessionGeneration: bigint,
  inputs: DirectBridgeInputs,
): BridgeLower {
  const warned = new Set<string>();
  return (element, request) => {
    element = inputs.discover(request.wrapper, element, request.viewport);
    const { theme, styleEnvironment } = style();
    const themed = resolveTheme(theme, styleEnvironment);
    if (!themed.ok) throw renderFailure(themed.error.code, themed.error.remedy);
    const projected = lowerSemanticTreeWithMetadata(element, {
      baseRevision: request.baseRevision,
      focusedNodeId: request.focusedNodeId,
      ...(request.styleState === undefined ? {} : { styleState: request.styleState }),
      revision: request.revision,
      sessionGeneration,
      theme,
      styleEnvironment,
      viewport: request.viewport,
      ...(strictUtilities === undefined ? {} : { strictUtilities }),
      onUtilityWarning: (diagnostic) => {
        const key = `${diagnostic.elementId}\0${diagnostic.token}`;
        if (process.env.NODE_ENV === "production" || warned.has(key)) return;
        warned.add(key);
        logEvent("warn", "sytui.style.unsupported", logFields({ ...diagnostic }));
      },
    });
    if (!projected.ok) {
      throw renderFailure(
        `${projected.error.code}: expected ${projected.error.expected.join(", ")}; received ${projected.error.received.join(", ")}`,
        projected.error.remedy,
      );
    }
    const semantic = semanticArtifactsForScene(
      projected.value.scene,
      request.focusedNodeId,
      projected.value.syntheticNodeIds,
      projected.value.overlayInvokers,
      projected.value.pointerFocusOptOuts,
    );
    if (!semantic.ok) throw renderFailure(semantic.error.code, semantic.error.remedy);
    return {
      onReconciled: (native) => inputs.remap(request.wrapper, native),
      projection: projected.value,
      artifacts: semantic.value,
      nativeRoot: projectNativeRoot(
        projected.value.nativeRoot,
        themed.value satisfies StyleTheme,
        styleEnvironment ?? ({} satisfies StyleEnvironment),
        request.viewport,
      ),
    };
  };
}

function environmentOptions(options: DirectAppAssemblyOptions): DirectEnvironmentOptions {
  return {
    ...(options.actions instanceof UIActionRegistry
      ? { actionRegistry: options.actions }
      : options.actions === undefined
        ? {}
        : { actions: options.actions }),
    ...(options.app === undefined ? {} : { app: options.app }),
  };
}

/** The running host the source learns about late: its focus, presentation inputs and the interaction graph over them. */
function createHostLink() {
  let host: DirectHostBindings | null = null;
  const focusedNode = (): bigint | null => host?.focusedNode() ?? null;
  const defaultFocusTarget = (): bigint | null => host?.defaultFocusTarget() ?? null;
  const style = (): ReturnType<DirectHostBindings["style"]> => {
    if (host === null) throw new TypeError("the direct source is not bound to a running host");
    return host.style();
  };
  const graph = createDirectInteractionGraph({
    focusedNode,
    requestFocus: (node) => {
      if (host === null) throw new TypeError("this host does not accept focus requests");
      host.focus(node);
    },
  });
  return {
    focusedNode,
    defaultFocusTarget,
    style,
    graph,
    bind: (next: DirectHostBindings): void => {
      host = next;
    },
  };
}

function assertStyleTheme({
  theme,
  styleEnvironment,
}: ReturnType<DirectHostBindings["style"]>): void {
  const themed = resolveTheme(theme, styleEnvironment);
  if (!themed.ok) throw renderFailure(themed.error.code, themed.error.remedy);
  assertThemeTokens(themed.value);
}

function createDirectClassPolicy(
  compiler: TailwindCompiler,
  strict: boolean | undefined,
): ReturnType<typeof createClassPolicy> {
  return createClassPolicy({
    compiler,
    encode: encodeProgramRecord,
    ...(strict === undefined ? {} : { strict }),
    log: (event, fields) => logEvent("warn", event, logFields({ ...fields, className: null })),
  });
}

type MotionAuthoring = ReturnType<typeof createNativeMotionAuthoring>;

/**
 * A missing native artifact is reported once, by the session that starts after the first
 * frame; until then the bridge styles without motion authoring instead of failing the render.
 */
function optionalMotionAuthoring(): MotionAuthoring | undefined {
  try {
    return createNativeMotionAuthoring();
  } catch {
    return undefined;
  }
}

function bridgeReconcilerOptions(
  { theme, styleEnvironment }: ReturnType<DirectHostBindings["style"]>,
  motionAuthoring: MotionAuthoring | undefined,
) {
  const themed = resolveTheme(theme, styleEnvironment);
  if (!themed.ok) throw renderFailure(themed.error.code, themed.error.remedy);
  return {
    theme: themed.value,
    styleEnvironment: styleEnvironment ?? {},
    ...(motionAuthoring === undefined ? {} : { motionAuthoring }),
    styleRuntime: "rust" as const,
  };
}

/**
 * Bridge reconcilers issue their own node generations and native checks target bindings
 * against them, so the facade records each created node's generation from the mutations.
 * shortcut: nodes a wrapper delete removes implicitly stay recorded until unmount; ids are never reused.
 */
function recordingGenerations(
  mounter: BridgeMounter,
  generations: Map<bigint, bigint>,
  inputs: DirectBridgeInputs,
): BridgeMounter {
  return {
    ...mounter,
    mount: (wrapper, context) => {
      const result = mounter.mount(wrapper, context);
      for (const operation of result.mutations) {
        if (operation.kind === "create-view" || operation.kind === "create-text") {
          generations.set(operation.handle.node, operation.handle.generation);
        } else if (operation.kind === "delete") generations.delete(operation.handle.node);
      }
      return result;
    },
    unmount: (wrapper) => {
      inputs.remove(wrapper);
      return mounter.unmount(wrapper);
    },
    overlays: () => mounter.overlays(),
    owns: (wrapper, node) => mounter.owns(wrapper, node),
  };
}

/**
 * The compiler the class policy delegates to: the shared default-theme one or the application's
 * own, built on first `ready()`. A tree held back before then renders when it lands.
 */
function createCompilerSlot(tailwind: TailwindCompilerOptions | undefined) {
  let current: TailwindCompiler | undefined;
  let building: Promise<void> | undefined;
  const active = (): TailwindCompiler => {
    if (current === undefined) throw new Error("the Tailwind compiler is not ready yet");
    return current;
  };
  const compiler: TailwindCompiler = {
    compileClasses: (source) => active().compileClasses(source),
    compileInline: (source) => active().compileInline(source),
    retain: (source) => active().retain(source),
    release: (source) => active().release(source),
    takeRetired: () => active().takeRetired(),
    get css() {
      return active().css;
    },
    get stylesheet() {
      return active().stylesheet;
    },
    get stats() {
      return active().stats;
    },
  };
  return {
    compiler,
    isReady: () => current !== undefined,
    ready: (): Promise<void> => {
      if (building === undefined) {
        building = (async (): Promise<void> => {
          current =
            tailwind === undefined
              ? await defaultTailwindCompiler()
              : await createTailwindCompiler(tailwind);
        })();
        // The failure surfaces where `start` awaits it, not as an unhandled rejection.
        building.catch(() => undefined);
      }
      return building;
    },
  };
}

/**
 * One direct React root wired for a running application: shared node and transaction
 * ids, the D-10 class policy, the interaction graph and events, the legacy bridge, and
 * the frame source and render root that carry its commits to the native session.
 */
/** Node handles never repeat within one application. */
function createNodeAllocator(): { next(): SliceHandle } {
  let nextNode = 1n;
  return { next: (): SliceHandle => ({ session: 1n, node: nextNode++, generation: 1n }) };
}

/** The input hooks of one root, with the profiler outermost when profiling. */
function assemblyEvents(
  graph: Parameters<typeof createDirectEvents>[0]["graph"],
  env: ReturnType<typeof createDirectEnvironment>,
  root: ReturnType<typeof createDirectRoot>,
  requestFrame: () => void,
  profiler: FrameProfiler | undefined,
): DirectInputHooks {
  const events = createDirectEvents({
    graph,
    batch: (run) => env.flushSync(run),
    setInputValue: (instance, value) => root.setInputValue(instance, value),
    onStyleNodes: requestFrame,
    scrollTo: (instance, row) => {
      root.scrollTo(instance, row);
      requestFrame();
    },
  });
  return profiler === undefined ? events : profileEvents(events, profiler);
}

export function createDirectAppAssembly(options: DirectAppAssemblyOptions): DirectAppAssembly {
  const sessionGeneration = options.sessionGeneration ?? 1n;
  const transactionAllocator = new NativeMutationTransactionAllocator();
  const nodeAllocator = createNodeAllocator();
  const env = createDirectEnvironment(environmentOptions(options));
  const compilers = createCompilerSlot(options.tailwind);
  const legacyUsage = createLegacyUsage();
  const hostLink = createHostLink();
  const { defaultFocusTarget, focusedNode, graph, style } = hostLink;
  const motionAuthoring = optionalMotionAuthoring();
  const profiler = options.profile === undefined ? undefined : new FrameProfiler(options.profile);
  const generations = new Map<bigint, bigint>();
  const signals = new DirectFrameSignals();
  const inputs = new DirectBridgeInputs((wrapper) => {
    root.invalidateBridge(wrapper);
    signals.requestFrame();
  });
  const bridgeMounter = recordingGenerations(
    createBridgeMounter({
      nodeAllocator,
      transactionAllocator,
      lower: createBridgeLower(style, options.strictUtilities, sessionGeneration, inputs),
      resolveAction: env.resolveAction,
      legacyUsage,
      reconciler: () => bridgeReconcilerOptions(style(), motionAuthoring),
    }),
    generations,
    inputs,
  );
  const root = createDirectRoot({
    onError: signals.fail,
    nodeAllocator,
    transactionAllocator,
    classPolicy: createDirectClassPolicy(compilers.compiler, options.strictUtilities),
    interactionGraph: new DirectGraphAdapter(graph, env.actionRegistry),
    legacyUsage,
    bridgeMounter,
    gate: { active: () => signals.listeners.size > 0, requestFrame: signals.requestFrame },
  });
  env.attach(root);
  const themeHost = createThemeScopeHost({
    apply: ({ scopeId, parentScopeId, variables }) =>
      root.setThemeScope(scopeId, parentScopeId, variables),
    release: (scopeId) => root.removeThemeScope(scopeId),
  });
  const requestFrame = (): void => queueMicrotask(signals.notify);
  const events = assemblyEvents(graph, env, root, requestFrame, profiler);
  const publisher = new DirectFramePublisher({
    graph,
    sessionGeneration,
    transactionAllocator,
    onCommitted: options.onCommitted,
    profiler,
    requestFrame,
  });
  const renderRoot: SytuiRenderRoot = (_element, context) => {
    assertStyleTheme(style());
    return publisher.publish(context);
  };
  const held: { readonly element: ReactNode }[] = [];
  let unmounted = false;
  const renderNow = (element: ReactNode): void =>
    env.store.runRender("eager", () => {
      const tree = env.wrap(
        createElement(ThemeScopeHostContext.Provider, { value: themeHost }, element),
      );
      root.render(profiler === undefined ? tree : profiledTree(tree, profiler, root));
    });
  const ready = (async (): Promise<void> => {
    await compilers.ready();
    const waiting = held.pop();
    if (waiting !== undefined && !unmounted) renderNow(waiting.element);
  })();
  const unmount = (): void => {
    if (unmounted) return;
    unmounted = true;
    signals.listeners.clear();
    try {
      root.unmount();
    } finally {
      env.dispose();
      inputs.dispose();
    }
  };
  const source = createDirectFrameSource({
    root,
    env,
    signals,
    publisher,
    events,
    bridgeMounter,
    transactionAllocator,
    generations,
    focusedNode,
    defaultFocusTarget,
    inputBindings: inputs.bindings,
    renderRoot,
    bind: hostLink.bind,
    profiler,
    prepare: () => ready,
    dispose: unmount,
  });
  return {
    profiler,
    root,
    events,
    legacyUsage,
    actionRegistry: env.actionRegistry,
    source,
    renderRoot,
    ready,
    render: (element) => {
      if (compilers.isReady()) renderNow(element);
      else held[0] = { element }; // the latest element before the compiler exists wins
    },
    unmount,
  };
}
