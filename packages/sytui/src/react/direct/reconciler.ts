// First, so an unsupported React is named before the reconciler loads against it.
import { isProduction } from "../../env/env.ts";
import { assertReactCompatibility } from "../compatibility.ts";
import { createContext, createElement, isValidElement, StrictMode, type ReactNode } from "react";
import { startTimer, type Timer } from "../../runtime/timers.ts";
import { noteUpdate } from "../../runtime/update-origin.ts";
import { createRequire } from "node:module";
import { VERSION } from "../../runtime/version.ts";
import type ReactReconciler from "react-reconciler";
import type { SliceHandle, SliceMutation } from "../../jsx/index.ts";
import type * as ReconcilerConstants from "react-reconciler/constants.js";
import { ReactHostError } from "../host-props.ts";
import type { ReactHostFrameGate, ReactPrimitiveHandle } from "../host-types.ts";

import type {
  ClassContext,
  ClassPolicy,
  DirectCommitSource,
  DirectInputCaret,
  DirectInstance,
  InteractionGraph,
  NodeAllocator,
  TransactionAllocator,
} from "./contract.ts";
import { createDirectHostMethods, type DirectHostContext } from "./host-config.ts";
import { declarationReason } from "./class-limits.ts";
import { rootReads, type ComponentTiming } from "./fiber-timings.ts";
import { classStringNaming, contextOf } from "./class-origin.ts";
import { RoomSharing, RoomSharingContext } from "./room-sharing.ts";
import { DirectSink } from "./sink.ts";
import type { StyleEvidenceMap } from "./style-evidence.ts";
import type { WebRewrite } from "./web-preset.ts";

assertReactCompatibility();

// An ESM `import` of these CommonJS builds runs Node's export lexer over the whole bundle (~25 ms at startup); `require` does not.
const requireCommonJs = createRequire(import.meta.url);
const createReconciler = requireCommonJs("react-reconciler") as typeof ReactReconciler;
const { ConcurrentRoot, DefaultEventPriority, DiscreteEventPriority } = requireCommonJs(
  "react-reconciler/constants.js",
) as typeof ReconcilerConstants;
type TransitionHook = (transition: unknown, returnValue: unknown) => void;
/** The slots all renderers of the process share: the hooks dispatcher and the transition hook. */
const reactSharedInternals = Reflect.get(
  requireCommonJs("react") as object,
  "__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE",
) as { H: unknown; S: TransitionHook | null };

/** The transition hooks of the open roots. */
const transitionHooks = new Set<TransitionHook>();
/** What the slot held before `callTransitionHooks`; `undefined` while that is not linked. */
let outerTransitionHook: TransitionHook | null | undefined;

const callTransitionHooks: TransitionHook = (transition, returnValue) => {
  for (const hook of transitionHooks) hook(transition, returnValue);
  outerTransitionHook?.(transition, returnValue);
};

/**
 * Every `createReconciler` call chains its transition hook onto the shared slot and never unlinks
 * it, so each reconciler, and the root its host config closes over, would live as long as the
 * process. The slot holds one hook for all roots instead, which a root leaves in any order.
 */
function createLinkedReconciler(config: DirectHostConfig) {
  const linked = reactSharedInternals.S;
  reactSharedInternals.S = null;
  const reconciler = createReconciler(config);
  const hook = reactSharedInternals.S as TransitionHook | null;
  reactSharedInternals.S = linked;
  if (hook !== null) transitionHooks.add(hook);
  if (outerTransitionHook === undefined) {
    outerTransitionHook = linked;
    reactSharedInternals.S = callTransitionHooks;
  }
  return {
    reconciler,
    unlink: (): void => {
      if (hook !== null) transitionHooks.delete(hook);
      // Another renderer may have chained onto the slot meanwhile: it goes on calling this one.
      if (transitionHooks.size > 0 || reactSharedInternals.S !== callTransitionHooks) return;
      reactSharedInternals.S = outerTransitionHook ?? null;
      outerTransitionHook = undefined;
    },
  };
}

/**
 * Runs the last `work` of a reconciler. React leaves the dispatcher of the first one that rendered
 * in the shared slot, which would keep that reconciler and its root.
 */
function leavingNoDispatcher(work: () => void): void {
  const before = reactSharedInternals.H;
  reactSharedInternals.H = null;
  try {
    work();
  } finally {
    // A render that finds the slot empty leaves its own dispatcher there.
    reactSharedInternals.H = reactSharedInternals.H === before ? null : before;
  }
}

type Props = Readonly<Record<string, unknown>>;
type DirectHostConfig = ReactReconciler.HostConfig<
  string,
  Props,
  DirectInstance,
  DirectInstance,
  DirectInstance,
  never,
  never,
  never,
  never,
  ReactPrimitiveHandle,
  DirectHostContext,
  never,
  Timer,
  null,
  null,
  null,
  null,
  never,
  never,
  never
> & {
  readonly rendererPackageName: string;
  readonly rendererVersion: string;
  readonly maySuspendCommitInSyncRender: () => boolean;
  readonly maySuspendCommitOnUpdate: () => boolean;
  readonly suspendOnActiveViewTransition: () => void;
  readonly getSuspendedCommitReason: () => null;
  readonly bindToConsole: () => () => void;
  readonly applyViewTransitionName: () => void;
  readonly restoreViewTransitionName: () => void;
  readonly cancelViewTransitionName: () => void;
  readonly cancelRootViewTransitionName: () => void;
  readonly restoreRootViewTransitionName: () => void;
  readonly measureInstance: () => null;
  readonly measureClonedInstance: () => null;
  readonly wasInstanceInViewport: () => false;
  readonly hasInstanceChanged: () => false;
  readonly hasInstanceAffectedParent: () => false;
  readonly startViewTransition: (...args: readonly unknown[]) => null;
  readonly stopViewTransition: () => void;
  readonly addViewTransitionFinishedListener: (...args: readonly unknown[]) => void;
  readonly createViewTransitionInstance: (name: unknown) => {
    readonly name: string;
    readonly paired: false;
  };
};

/** One declaration the native evaluator refused; `handle` is the decimal native node id. */
export interface NativeStyleProblem {
  readonly handle: string;
  readonly candidate: string;
  readonly property: string;
  readonly value: string;
  readonly code: string;
  readonly reason: string;
  readonly remedy: string;
}

export interface DirectRootOptions {
  readonly nodeAllocator: NodeAllocator;
  readonly transactionAllocator: TransactionAllocator;
  /** Defaults to attaching no programs: classes style nothing without a compiler. */
  readonly classPolicy?: ClassPolicy;
  readonly interactionGraph?: InteractionGraph;
  /** Makes the native root fit its content height, with the viewport rows as a cap (inline footer). */
  readonly fitHeight?: boolean;
  /** True when the style environment is ASCII; read once, at root creation. */
  readonly ascii?: () => boolean;
  /**
   * Holds React's scheduled work until the host renders a frame; the host
   * config's `requestFrame` must make the host call `take`. Defaults to
   * microtask scheduling.
   */
  readonly gate?: ReactHostFrameGate;
  /** Lower HTML tags as under Tailwind's reset, on a screen in the theme's page colours. */
  readonly preflight?: boolean;
  /** See `hostElementOf`. */
  readonly onRewrite?: ((rewrite: WebRewrite) => void) | undefined;
  /** Told why a text over the byte limit was replaced by a notice. */
  readonly onTextCut?: (message: string) => void;
  /** React's uncaught-error callback. Defaults to rethrowing on a microtask. */
  readonly onError?: (error: unknown) => void;
  /**
   * Observes an error React handled itself: one an error boundary caught, or one it recovered
   * from by rendering again. The tree keeps running, so this never fails the application.
   */
  readonly onHandledError?: (error: unknown) => void;
}

export interface DirectRoot extends DirectCommitSource {
  render(element: ReactNode): void;
  flush(): void;
  flushSync(action: () => void): void;
  /** Unmounts the React tree, emitting its removals. `dispose` is the terminal path. */
  unmount(): void;
  /** Detaches the reconciler from React's shared transition hook once the root is done; the root renders nothing after. */
  release(): void;
  /** Sets the text of an uncontrolled `input` (no `value` prop) after a host edit; a controlled input ignores it. */
  setInputValue(instance: DirectInstance, value: string): void;
  /** Publishes the caret of a host-edited `input` as the native `input*` properties and asks for the frame that shows it. */
  setInputCaret(instance: DirectInstance, caret: DirectInputCaret): void;
  /** Moves a `view` or `scroll-area` to an absolute scroll row; the layout clamps it to the content. */
  scrollTo(instance: DirectInstance, offset: number, axis?: "x"): void;

  /** Overlay instances currently emitted; every commit says where they go. */
  readonly overlays: ReadonlySet<DirectInstance>;
  /** The native handle of every emitted node with an `id` prop, by that id (decimal text). Live. */
  readonly handles: ReadonlyMap<string, SliceHandle>;
  /** Ids that were in `handles` until lately. Live. */
  readonly formerIds: ReadonlySet<string>;

  /** The committed attribute and marker evidence of every emitted node that has some, by native node id. */
  readonly styleEvidence: StyleEvidenceMap;
  /** Attributes the native evaluator's diagnostics to the component that owns each node; strict policies throw the first. */
  reportStyleDiagnostics(problems: readonly NativeStyleProblem[]): void;
  /** Declares or updates a native theme scope (`ThemeProvider`); sent ahead of the commit's attaches. */
  setThemeScope(
    scopeId: number,
    parentScopeId: number,
    variables: Readonly<Record<string, string>>,
  ): void;
  /** Removes a native theme scope after the commit's detaches. */
  removeThemeScope(scopeId: number): void;
  /** The components the last commit rendered with their own time; call it from a `Profiler` `onRender`. */
  renderTimings(): readonly ComponentTiming[];
  /** What was taken is on its way to the engine; until then the next take joins it in one frame. */
  sent(): void;
  /** What was on its way did not go: it joins the next frame. */
  returned(operations: readonly SliceMutation[]): void;
  /** What React has still to render, a bit for each kind of update; 0 when it is done. */
  pendingWork(): number;
}

interface OpaqueRoot {
  readonly current: unknown;
}

const NO_CLASSES: ClassPolicy = Object.freeze({
  prime: (): void => undefined,
  knows: (): boolean => true,
  admit: (): readonly number[] => [],
  admitInline: (): readonly number[] => [],
  releaseInline: (): void => undefined,
  report: (): void => undefined,
  release: (): void => undefined,
  dirty: false,
  flush: () => ({ register: [], retire: [], changed: new Set<string>() }),
});
const UNKNOWN_CONTEXT: ClassContext = Object.freeze({
  component: "unknown",
  element: "view",
  owner: "",
});
const INACTIVE_GATE: ReactHostFrameGate = Object.freeze({
  active: (): boolean => false,
  requestFrame: (): void => undefined,
});
/** Bound on settle passes, so a component that always re-renders cannot hang a frame. */
const MAX_SETTLE_PASSES = 32;
// React reconciler host protocol: the priority is read and written synchronously inside one render, never across roots.
let currentUpdatePriority = DefaultEventPriority;
const hostTransitionContext = createContext<null>(null);

function isOpaqueRoot(value: unknown): value is OpaqueRoot {
  return typeof value === "object" && value !== null && "current" in value;
}

function noop(): void {
  return undefined;
}

function invokeCallback(value: unknown): void {
  if (typeof value === "function") Reflect.apply(value, undefined, []);
}

function rethrowLater(error: unknown): void {
  queueMicrotask(() => {
    throw error;
  });
}

function createHostConfig(
  sink: DirectSink,
  sharing: RoomSharing,
  gate: ReactHostFrameGate,
  deferred: Array<() => void>,
  onCommit: () => void,
): DirectHostConfig {
  return {
    ...createDirectHostMethods(sink),
    rendererPackageName: "@synthryn/sytui",
    rendererVersion: VERSION,
    extraDevToolsConfig: null,
    supportsMutation: true,
    supportsPersistence: false,
    supportsHydration: false,
    isPrimaryRenderer: false,
    warnsIfNotActing: false,
    supportsMicrotasks: true,
    noTimeout: null,
    NotPendingTransition: null,
    HostTransitionContext: hostTransitionContext,
    prepareForCommit: () => null,
    resetAfterCommit: () => {
      onCommit();
      sharing.committed();
    },
    preparePortalMount: noop,
    detachDeletedInstance: noop,
    setCurrentUpdatePriority(priority) {
      currentUpdatePriority = priority;
    },
    getCurrentUpdatePriority: () => currentUpdatePriority,
    resolveUpdatePriority() {
      noteUpdate();
      // Updates of a frame-gated root use the synchronous lane so the frame,
      // not React's own scheduler task, renders them.
      return gate.active() && currentUpdatePriority === DefaultEventPriority
        ? DiscreteEventPriority
        : currentUpdatePriority;
    },
    resetFormInstance: noop,
    requestPostPaintCallback(callback) {
      queueMicrotask(() => callback(-1));
    },
    shouldAttemptEagerTransition: () => false,
    trackSchedulerEvent: noop,
    resolveEventType: () => null,
    resolveEventTimeStamp: () => -1,
    maySuspendCommit: () => false,
    maySuspendCommitOnUpdate: () => false,
    maySuspendCommitInSyncRender: () => false,
    suspendOnActiveViewTransition: noop,
    getSuspendedCommitReason: () => null,
    preloadInstance: () => false,
    startSuspendingCommit: () => null,
    suspendInstance: noop,
    waitForCommitToBeReady: () => null,
    bindToConsole: () => noop,
    applyViewTransitionName: noop,
    restoreViewTransitionName: noop,
    cancelViewTransitionName: noop,
    cancelRootViewTransitionName: noop,
    restoreRootViewTransitionName: noop,
    measureInstance: () => null,
    measureClonedInstance: () => null,
    wasInstanceInViewport: () => false,
    hasInstanceChanged: () => false,
    hasInstanceAffectedParent: () => false,
    startViewTransition(...args: readonly unknown[]) {
      // Match the reconciler's synchronous fallback when the host cannot animate.
      invokeCallback(args[3]);
      invokeCallback(args[4]);
      invokeCallback(args[10]);
      invokeCallback(args[6]);
      return null;
    },
    stopViewTransition: noop,
    addViewTransitionFinishedListener(...args: readonly unknown[]) {
      invokeCallback(args[1]);
    },
    createViewTransitionInstance: (name) => ({
      name: typeof name === "string" ? name : "",
      paired: false,
    }),
    scheduleTimeout: (fn, delay) => startTimer(fn, delay ?? 0),
    cancelTimeout: (timer) => timer.cancel(),
    scheduleMicrotask(fn) {
      if (!gate.active()) {
        queueMicrotask(fn);
        return;
      }
      deferred.push(fn);
      gate.requestFrame();
    },
    getInstanceFromNode: () => null,
    beforeActiveInstanceBlur: noop,
    afterActiveInstanceBlur: noop,
    prepareScopeUpdate: noop,
    getInstanceFromScope: () => null,
  };
}

function frameReports(
  sink: DirectSink,
  sharing: RoomSharing,
  settle: () => void,
): Pick<DirectRoot, "take" | "sent" | "returned"> {
  const { load } = sink;
  return {
    take() {
      settle();
      return sink.take();
    },
    sent: () => {
      load.sentFrame();
      sharing.sent();
    },
    returned: (operations) => load.returnFrame(operations),
  };
}

/** Append the application's part of React's component stack to the error's own stack. */
function withComponentStack(error: unknown, stack: string | null | undefined): unknown {
  if (!(error instanceof Error) || !stack) return error;
  const frames = stack
    .split("\n")
    .map((line) => /^\s+at (\S+)(?: \((?:file:\/\/)?(.+)\))?$/u.exec(line))
    .filter((match) => match !== null && !(match[2] ?? "").includes("node_modules"))
    .slice(0, 8)
    .map((match) => `    in <${match?.[1]}>${match?.[2] === undefined ? "" : ` ${match[2]}`}`);
  // Not an assignment: a frozen error refuses the new stack rather than throwing here.
  Reflect.set(error, "stack", [error.stack ?? error.message, ...frames].join("\n"));
  return error;
}

/** `element` with the sharing around it. React mounts effects twice only in a StrictMode that is outermost. */
function withSharing(sharing: RoomSharing, element: ReactNode): ReactNode {
  const shared = createElement(RoomSharingContext.Provider, { value: sharing }, element);
  const isStrict = isValidElement(element) && element.type === StrictMode;
  return isStrict ? createElement(StrictMode, null, shared) : shared;
}

/** What a settle calls of React. */
interface Flushing {
  flushSyncWork(): unknown;
  flushPassiveEffects(): unknown;
}

/** The sharing of the room among texts, and the settling of React with it. */
function createSettling(
  sink: DirectSink,
  gate: ReactHostFrameGate,
  deferred: Array<() => void>,
): {
  readonly sharing: RoomSharing;
  readonly settle: (reconciler: Flushing) => void;
} {
  let isSettling = false;
  /** Divides the room anew; what the texts draw then belongs to the same frame. */
  const share = (): void => {
    const before = currentUpdatePriority;
    currentUpdatePriority = DiscreteEventPriority;
    try {
      sharing.run();
    } finally {
      currentUpdatePriority = before;
    }
  };
  const sharing = new RoomSharing(sink, () => {
    if (isSettling) return;
    if (gate.active()) gate.requestFrame();
    else queueMicrotask(share);
  });
  /**
   * Run React's deferred tasks and trailing passes until neither queues more.
   * The passes (passive effects, sync work) schedule a task of their own, and a
   * task left queued stops React from scheduling work, and so from asking the
   * host for a frame, until something else runs it.
   */
  const settle = (reconciler: Flushing): void => {
    isSettling = true;
    try {
      for (let pass = 0; pass < MAX_SETTLE_PASSES; pass += 1) {
        for (const task of deferred.splice(0)) task();
        share();
        reconciler.flushSyncWork();
        reconciler.flushPassiveEffects();
        reconciler.flushSyncWork();
        if (deferred.length === 0 && !sharing.isDue) return;
      }
    } finally {
      isSettling = false;
    }
    // Work that outlasts the passes runs in a frame of its own.
    gate.requestFrame();
  };
  return { sharing, settle };
}

/**
 * One React root that emits native mutations straight from its commits.
 * React runs its own scheduling inside the host's frame when a `gate` is given
 * (the frame source calls `take`, which settles React first).
 */
export function createDirectRoot(options: DirectRootOptions): DirectRoot {
  const gate = options.gate ?? INACTIVE_GATE;
  const onError = options.onError ?? rethrowLater;
  const onHandledError = options.onHandledError ?? noop;
  const classPolicy = options.classPolicy ?? NO_CLASSES;
  const sink = new DirectSink({
    nodeAllocator: options.nodeAllocator,
    transactionAllocator: options.transactionAllocator,
    classPolicy,
    interactionGraph: options.interactionGraph,
    fitHeight: options.fitHeight,
    ascii: options.ascii,
    preflight: options.preflight ?? false,
    onRewrite: options.onRewrite,
    onTextCut: options.onTextCut ?? noop,
  });
  const listeners = new Set<() => void>();
  const deferred: Array<() => void> = [];
  const { sharing, settle: settleWith } = createSettling(sink, gate, deferred);
  const { reconciler, unlink } = createLinkedReconciler(
    createHostConfig(sink, sharing, gate, deferred, () => {
      if (!sink.pending) return;
      for (const listener of listeners) listener();
    }),
  );
  // React DevTools and Fast Refresh find the renderer through this; without their hook it does nothing.
  if (!isProduction()) reconciler.injectIntoDevTools();
  const candidate: unknown = reconciler.createContainer(
    sink.root,
    ConcurrentRoot,
    null,
    false,
    null,
    "sytui-react-",
    (error: unknown, info?: { readonly componentStack?: string | null }) => {
      onError(withComponentStack(error, info?.componentStack));
    },
    onHandledError,
    onHandledError,
    noop,
    null,
  );
  if (!isOpaqueRoot(candidate)) throw new ReactHostError("react host root is unavailable");
  const root = candidate;
  const settle = (): void => settleWith(reconciler);

  return Object.freeze({
    overlays: sink.overlays,
    handles: sink.handles,
    formerIds: sink.formerIds,
    styleEvidence: sink.styleEvidence,
    reportStyleDiagnostics: (problems: readonly NativeStyleProblem[]): void => {
      for (const { handle, candidate: token, ...rest } of problems) {
        const node = sink.classNodes.get(BigInt(handle));
        const source = node === undefined ? undefined : classStringNaming(node, token);
        const reason = declarationReason(token, rest);
        classPolicy.report(
          { token, ...rest, reason, ...(source === undefined ? {} : { source }) },
          node === undefined ? UNKNOWN_CONTEXT : contextOf(node),
        );
      }
    },

    ...rootReads(root),
    setThemeScope: (
      scopeId: number,
      parentScopeId: number,
      variables: Readonly<Record<string, string>>,
    ): void => sink.setThemeScope(scopeId, parentScopeId, variables),
    removeThemeScope: (scopeId: number): void => sink.removeThemeScope(scopeId),
    render(element: ReactNode): void {
      const content = element === null ? null : withSharing(sharing, element);
      reconciler.updateContainerSync(content, root, null);
      settle();
    },
    flush: settle,
    flushSync(action: () => void): void {
      reconciler.flushSyncFromReconciler(action);
      settle();
    },
    setInputValue(instance: DirectInstance, value: string): void {
      sink.setInputValue(instance, value);
      settle();
      // The edit is a native text change no React commit carries: ask for the frame that shows it.
      if (sink.pending) for (const listener of listeners) listener();
    },
    setInputCaret(instance: DirectInstance, caret: DirectInputCaret): void {
      sink.setInputCaret(instance, caret);
      if (sink.pending) for (const listener of listeners) listener();
    },
    scrollTo(instance: DirectInstance, offset: number, axis?: "x"): void {
      sink.scrollTo(instance, offset, axis);
    },
    unmount(): void {
      leavingNoDispatcher(() => {
        reconciler.updateContainerSync(null, root, null);
        settle();
      });
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ...frameReports(sink, sharing, settle),
    release: unlink,
    dispose() {
      listeners.clear();
      return sink.dispose();
    },
  });
}
