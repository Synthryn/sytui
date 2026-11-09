import { inspect } from "node:util";
import type { ReactNode } from "react";
import {
  createStyleCompiler,
  resolveTheme,
  type StyleEnvironment,
  type StyleTheme,
} from "@sytui/core";
import {
  DEFAULT_TERMINAL_DIMENSIONS,
  NativeMutationTransactionAllocator,
  createNativeMotionAuthoring,
  loadNativeStyleClassClassifier,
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
import type * as PublicTypes from "./public-types.ts";

export interface DirectAppAssemblyOptions {
  /** `run`'s `actions`: a registry the application owns or a handler map. */
  readonly actions?: SytuiActionHandlers | UIActionRegistry;
  readonly app?: AppServices;
  readonly strictUtilities?: boolean;
  readonly sessionGeneration?: bigint;
  readonly onCommitted?: ReactRootCommittedObserver;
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
  readonly render: (element: ReactNode) => void;
  /** Ends the React tree and releases every command; idempotent. */
  readonly unmount: () => void;
}

const MAX_FRAME_PASSES = 8;
const PLACEHOLDER_ROOT = Object.freeze({
  kind: "fragment" as const,
  key: null,
  props: Object.freeze({}),
  children: Object.freeze([]),
});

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
): BridgeLower {
  const warned = new Set<string>();
  return (element, request) => {
    const { theme, styleEnvironment } = style();
    const themed = resolveTheme(theme, styleEnvironment);
    if (!themed.ok) throw renderFailure(themed.error.code, themed.error.remedy);
    const projected = lowerSemanticTreeWithMetadata(element, {
      baseRevision: request.baseRevision,
      focusedNodeId: request.focusedNodeId,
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
    style,
    graph,
    bind: (next: DirectHostBindings): void => {
      host = next;
    },
  };
}

/** A focus change inside a bridge must restyle its subtree: lower that wrapper again. */
function bridgeRefocus(
  graph: DirectInteractionGraph,
  root: DirectRoot,
  focusedNode: () => bigint | null,
): () => void {
  let lastFocused: bigint | null = null;
  return () => {
    const focused = focusedNode();
    if (focused === lastFocused) return;
    for (const node of [lastFocused, focused]) {
      const owner = node === null ? undefined : graph.resolve(node);
      if (owner?.kind === "bridge") root.invalidateBridge(owner);
    }
    lastFocused = focused;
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
  strict: boolean | undefined,
): ReturnType<typeof createClassPolicy> {
  const classifier = loadNativeStyleClassClassifier();
  return createClassPolicy({
    classify: classifier ?? ((source) => ({ accepted: source, unsupported: [] })),
    ...(strict === undefined ? {} : { strict }),
    log: (event, fields) => {
      const token = String(fields["token"]);
      // The legacy compiler names the rejection: the same code, reason and remedy as the legacy warning.
      const probe = (diagnosticCompiler ??= createStyleCompiler()).compile({ utilities: token });
      const diagnostic = probe.ok
        ? {}
        : {
            code: probe.error.code,
            reason: probe.error.expected.join(" or "),
            remedy: probe.error.remedy,
          };
      logEvent("warn", event, logFields({ ...fields, className: null, ...diagnostic }));
    },
  });
}

let diagnosticCompiler: ReturnType<typeof createStyleCompiler> | undefined;

function bridgeReconcilerOptions(
  { theme, styleEnvironment }: ReturnType<DirectHostBindings["style"]>,
  motionAuthoring: ReturnType<typeof createNativeMotionAuthoring>,
) {
  const themed = resolveTheme(theme, styleEnvironment);
  if (!themed.ok) throw renderFailure(themed.error.code, themed.error.remedy);
  return {
    theme: themed.value,
    styleEnvironment: styleEnvironment ?? {},
    motionAuthoring,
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
): BridgeMounter {
  return {
    mount: (wrapper, context) => {
      const result = mounter.mount(wrapper, context);
      for (const operation of result.mutations) {
        if (operation.kind === "create-view" || operation.kind === "create-text") {
          generations.set(operation.handle.node, operation.handle.generation);
        } else if (operation.kind === "delete") generations.delete(operation.handle.node);
      }
      return result;
    },
    unmount: (wrapper) => mounter.unmount(wrapper),
    overlays: () => mounter.overlays(),
    owns: (wrapper, node) => mounter.owns(wrapper, node),
  };
}

/**
 * One direct React root wired for a running application: shared node and transaction
 * ids, the D-10 class policy, the interaction graph and events, the legacy bridge, and
 * the frame source and render root that carry its commits to the native session.
 */
// oxlint-disable-next-line max-lines-per-function -- one closure over the root, graph and host link
export function createDirectAppAssembly(options: DirectAppAssemblyOptions): DirectAppAssembly {
  const sessionGeneration = options.sessionGeneration ?? 1n;
  const transactionAllocator = new NativeMutationTransactionAllocator();
  let nextNode = 1n;
  const nodeAllocator = {
    next: (): SliceHandle => ({ session: 1n, node: nextNode++, generation: 1n }),
  };
  const env = createDirectEnvironment(environmentOptions(options));
  const legacyUsage = createLegacyUsage();
  const hostLink = createHostLink();
  const { focusedNode, graph, style } = hostLink;
  const motionAuthoring = createNativeMotionAuthoring();
  const generations = new Map<bigint, bigint>();
  const bridgeMounter = recordingGenerations(
    createBridgeMounter({
      nodeAllocator,
      transactionAllocator,
      lower: createBridgeLower(style, options.strictUtilities, sessionGeneration),
      resolveAction: env.resolveAction,
      legacyUsage,
      reconciler: () => bridgeReconcilerOptions(style(), motionAuthoring),
    }),
    generations,
  );
  const hostListeners = new Set<() => void>();
  let framing = false;
  let wake = false;
  const notify = (): void => {
    for (const listener of hostListeners) listener();
  };
  // React reports a failed render here; the next frame throws it so the run fails like the legacy path.
  let failure: { readonly error: unknown } | null = null;
  const root = createDirectRoot({
    onError: (error) => {
      failure ??= { error };
      notify();
    },
    nodeAllocator,
    transactionAllocator,
    classPolicy: createDirectClassPolicy(options.strictUtilities),
    interactionGraph: new DirectGraphAdapter(graph, env.actionRegistry),
    legacyUsage,
    bridgeMounter,
    gate: {
      active: () => hostListeners.size > 0,
      requestFrame: () => {
        if (framing) wake = true;
        else notify();
      },
    },
  });
  env.attach(root);
  const events = createDirectEvents({
    graph,
    batch: (run) => env.flushSync(run),
    setInputValue: (instance, value) => root.setInputValue(instance, value),
  });

  let unmounted = false;
  const publisher = new DirectFramePublisher({
    graph,
    sessionGeneration,
    transactionAllocator,
    onCommitted: options.onCommitted,
    requestFrame: () => queueMicrotask(notify),
  });

  const refocusBridges = bridgeRefocus(graph, root, focusedNode);

  const renderRoot: SytuiRenderRoot = (_element, context) => {
    assertStyleTheme(style());
    return publisher.publish(context);
  };

  const source: FrameSource<null> = Object.freeze({
    getSnapshot: (): null => null,
    subscribe: (listener: () => void): (() => void) => {
      hostListeners.add(listener);
      const unsubscribe = root.subscribe(() => {
        // The frame being rendered takes its own commit.
        if (!framing) listener();
      });
      return (): void => {
        hostListeners.delete(listener);
        unsubscribe();
      };
    },
    render: (_state: null, context?: PublicTypes.RenderContext) => {
      const viewport = context?.viewport ?? DEFAULT_TERMINAL_DIMENSIONS;
      framing = true;
      try {
        if (context !== undefined) env.store.update(context);
        for (let pass = 0; pass < MAX_FRAME_PASSES; pass += 1) {
          wake = false;
          env.store.runRender("frame", () => root.flush());
          if (!wake) break;
        }
        if (failure !== null) throw failure.error;
        refocusBridges();
        publisher.stage(root.take({ viewport, focusedNode: focusedNode() }));
      } finally {
        framing = false;
      }
      // Work that outlasted the passes renders in a frame of its own.
      if (wake) queueMicrotask(notify);
      return PLACEHOLDER_ROOT;
    },
    direct: Object.freeze({
      transactionAllocator,
      emptyCommit: () => publisher.emptyCommit(),
      generationOf: (node: bigint) => generations.get(node) ?? 1n,
      renderRoot,
      events,
      bind: hostLink.bind,
    }),
    dispose: (): void => unmount(),
  });

  function unmount(): void {
    if (unmounted) return;
    unmounted = true;
    hostListeners.clear();
    try {
      root.unmount();
    } finally {
      env.dispose();
    }
  }

  return {
    root,
    events,
    legacyUsage,
    actionRegistry: env.actionRegistry,
    source,
    renderRoot,
    render: (element) => {
      env.store.runRender("eager", () => root.render(env.wrap(element)));
    },
    unmount,
  };
}
