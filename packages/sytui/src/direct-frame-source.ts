import type {
  InputInteractionArtifactSnapshot,
  NativeMutationTransactionAllocator,
} from "./host/index.ts";
import type { DirectCommit, DirectRoot, NativeStyleProblem } from "./react/index.ts";
import type { DirectEnvironment } from "./react/direct/environment.ts";
import type { DirectFramePublisher } from "./direct-frame-publisher.ts";
import { predictedFocus } from "./direct-style-states.ts";
import type { DirectInputHooks } from "./direct-event-types.ts";
import type { SytuiRenderRoot } from "./facade-types.ts";
import type { TextSelectionSourceLookup } from "./controllers/text-selection-source.ts";
import { testIdOf } from "./direct-interaction-props.ts";
import type { DirectHostBindings, FrameSource } from "./host-source.ts";
import { placementsOf, type PlacementList } from "./host/placement-list.ts";
import type { RenderLayoutEffects } from "./host/render-layout-effects.ts";
import type * as PublicTypes from "./public-types.ts";
import type { FrameProfiler } from "./profile/index.ts";

const MAX_FRAME_PASSES = 8;
const PLACEHOLDER_ROOT = Object.freeze({
  kind: "fragment" as const,
  key: null,
  props: Object.freeze({}),
  children: Object.freeze([]),
});

/** What wakes the host: its subscribers, the frame being rendered and a render failure React reported. */
export class DirectFrameSignals {
  readonly listeners = new Set<() => void>();
  framing = false;
  wake = false;
  /** The next frame throws it, so the run fails like the host path. */
  failure: { readonly error: unknown } | null = null;
  readonly #profiler: Pick<FrameProfiler, "requested"> | undefined;

  constructor(profiler: Pick<FrameProfiler, "requested"> | undefined) {
    this.#profiler = profiler;
  }

  readonly notify = (): void => {
    for (const listener of this.listeners) listener();
  };

  /** Work requested while a frame renders goes into one more pass of that frame. */
  readonly requestFrame = (): void => {
    this.#profiler?.requested();
    if (this.framing) this.wake = true;
    else this.notify();
  };

  /** As `requestFrame`, once the running code is done. */
  readonly requestFrameSoon = (): void => {
    this.#profiler?.requested();
    queueMicrotask(this.notify);
  };

  readonly fail = (error: unknown): void => {
    this.failure ??= { error };
    this.notify();
  };
}

export interface DirectFrameSourceOptions {
  readonly root: DirectRoot;
  readonly env: DirectEnvironment;
  readonly signals: DirectFrameSignals;
  readonly publisher: DirectFramePublisher;
  readonly events: DirectInputHooks;
  readonly terminalFocus: FrameSource<null>["direct"]["terminalFocus"];
  readonly transactionAllocator: NativeMutationTransactionAllocator;
  readonly focusedNode: () => bigint | null;
  readonly defaultFocusTarget: () => bigint | null;
  /** The node a refused `ref.focus()` waits to focus once publication creates it. */
  readonly pendingFocus: () => bigint | null;
  readonly holdOffset: (node: bigint) => void;
  readonly focusTarget: (target: bigint | string) => boolean;
  readonly elementOf: FrameSource<null>["direct"]["elementOf"];
  readonly classRecords: FrameSource<null>["direct"]["classRecords"];
  readonly refusedClasses: FrameSource<null>["direct"]["refusedClasses"];
  readonly sourceTextOf: TextSelectionSourceLookup;

  /** Tells the elements that wait for their first place, each inside `batch`. */
  readonly tellArrivals: (
    placements: () => PlacementList,
    batch: (run: () => void) => void,
  ) => void;
  /** Tells the elements whose picture did not decode, each inside `batch`. */
  readonly tellImageFailures: (
    problems: readonly NativeStyleProblem[],
    batch: (run: () => void) => void,
  ) => void;
  readonly bind: (host: DirectHostBindings) => void;
  readonly prepare: () => Promise<void>;
  /** The host's render context was adopted, before the frame renders against it. */
  readonly onContext: () => void;
  readonly renderRoot: SytuiRenderRoot;
  readonly dispose: () => void;
  /** Present only when profiling. */
  readonly profiler?: FrameProfiler | undefined;
}

/** Tells the waiting elements their place, and whether React committed because of it. */
function layoutEffects({ root, env, tellArrivals }: DirectFrameSourceOptions): RenderLayoutEffects {
  return (geometry) => {
    let changed = false;
    const stop = root.subscribe(() => (changed = true));
    try {
      if (geometry !== undefined) {
        tellArrivals(
          () => placementsOf(geometry),
          (run) => env.flushSync(run),
        );
      }
    } finally {
      stop();
    }
    return changed;
  };
}

const elementReads = ({
  elementOf,
  classRecords,
  refusedClasses,
}: Pick<DirectFrameSourceOptions, "elementOf" | "classRecords" | "refusedClasses">) => ({
  elementOf,
  classRecords,
  refusedClasses,
});

/**
 * Moves the focus a staged commit brings within the frame that brings it, so that what follows
 * from it renders there too. `flushPasses` renders until no work is left.
 */
function focusSettler(
  options: DirectFrameSourceOptions,
  flushPasses: () => void,
): (takeAt: () => DirectCommit | null) => void {
  const { signals, publisher, events } = options;
  /** Publication focuses the first focusable control when nothing is focused; the second take joins the first. */
  let refused: Pick<
    InputInteractionArtifactSnapshot,
    "focusOrder" | "focusScopes" | "targets"
  > | null = null;
  const settleInitialFocus = (takeAt: () => DirectCommit | null): void => {
    if (options.focusedNode() !== null) refused = null;
    if (options.focusedNode() !== null || publisher.staged === null) return;
    const artifacts = publisher.peek();
    // A scene the host left unfocused after a publication (its control has no room) stays unfocused:
    // predicting it again would raise and drop the caret in every frame.
    if (
      refused?.targets === artifacts.targets &&
      refused.focusOrder === artifacts.focusOrder &&
      refused.focusScopes === artifacts.focusScopes
    ) {
      return;
    }
    const preferred = options.defaultFocusTarget();
    const predicted = predictedFocus(artifacts, preferred);
    if (predicted === null) return;
    refused = artifacts;
    const outstanding = signals.wake;
    if (predicted !== preferred) options.holdOffset(predicted);
    // `onFocus` state (focus rings, `isFocused` render props) renders into this frame too.
    events.focusAhead(predicted);
    flushPasses();
    publisher.restage(takeAt());
    publisher.paintFocus(predicted);
    signals.wake = outstanding;
  };
  /**
   * A `ref.focus()` on a node this frame creates (a menu's first item) is refused until the frame
   * lands, and its `onFocus` state would take a second frame. When the staged publication will
   * hold the node as a live target, deliver the move now: publication applies the request.
   */
  const settlePendingFocus = (takeAt: () => DirectCommit | null): void => {
    const node = options.pendingFocus();
    if (node === null || publisher.staged === null) return;
    const live = publisher
      .peek()
      .targets.some((t) => t.nodeId === node && t.visible && t.focusable && !t.disabled);
    if (!live) return;
    const outstanding = signals.wake;
    events.focusAhead(node);
    flushPasses();
    publisher.restage(takeAt());
    signals.wake = outstanding;
  };
  return (takeAt) => {
    settleInitialFocus(takeAt);
    settlePendingFocus(takeAt);
  };
}

/** The frame source the host drives: it flushes React, then stages the commit `renderRoot` publishes. */
export function createDirectFrameSource(options: DirectFrameSourceOptions): FrameSource<null> {
  const { root, env, signals, publisher, events } = options;
  // A request for an element that is not mounted yet waits for the frame that mounts it.
  let wanted: bigint | string | null = null;
  const requestFocus = (target: bigint | string): void => {
    wanted = options.focusTarget(target) ? null : target;
    signals.requestFrame();
  };
  /** Renders until no work is left, up to `MAX_FRAME_PASSES`; what remains wakes a frame of its own. Throws what a component threw. */
  const flushPasses = (): void => {
    for (let pass = 0; pass < MAX_FRAME_PASSES; pass += 1) {
      signals.wake = false;
      env.store.runRender("frame", () => root.flush());
      if (!signals.wake) break;
    }
    if (signals.failure !== null) throw signals.failure.error;
  };
  const settleFocus = focusSettler(options, flushPasses);
  return Object.freeze({
    getSnapshot: (): null => null,
    subscribe: (listener: () => void): (() => void) => {
      signals.listeners.add(listener);
      const unsubscribe = root.subscribe(() => {
        // The frame being rendered takes its own commit.
        if (!signals.framing) listener();
      });
      return (): void => {
        signals.listeners.delete(listener);
        unsubscribe();
      };
    },
    render: (_state: null, context?: PublicTypes.RenderContext) => {
      signals.framing = true;
      options.profiler?.renderBegin();
      try {
        if (context !== undefined) env.store.update({ ...context, requestFocus });
        options.onContext();
        flushPasses();
        if (wanted !== null) {
          const target = wanted;
          wanted = null;
          options.focusTarget(target);
        }
        events.blurCovered();
        flushPasses();
        const takeAt = (): DirectCommit | null => root.take();
        publisher.stage(takeAt());
        settleFocus(takeAt);
      } finally {
        signals.framing = false;
        options.profiler?.renderEnd();
      }
      // Work that outlasted the passes renders in a frame of its own.
      if (signals.wake) queueMicrotask(signals.notify);
      return PLACEHOLDER_ROOT;
    },
    direct: Object.freeze({
      transactionAllocator: options.transactionAllocator,
      emptyCommit: () => publisher.emptyCommit(),
      generationOf: () => 1n,
      defaultFocusTarget: options.defaultFocusTarget,
      overlays: () => ({
        roots: root.overlays,
        handles: root.handles,
        formerIds: root.formerIds,
      }),
      styleNodes: () => events.styleNodes(),
      testIdOf: (node: bigint) => testIdOf(options.elementOf(node)),
      ...elementReads(options),
      sourceTextOf: options.sourceTextOf,
      styleEvidence: () => root.styleEvidence,
      reportStyleDiagnostics: (problems: readonly NativeStyleProblem[]) => {
        root.reportStyleDiagnostics(problems);
        options.tellImageFailures(problems, (run) => env.flushSync(run));
      },
      renderRoot: options.renderRoot,
      terminalFocus: options.terminalFocus,
      events,
      profile: options.profiler,
      layoutEffects: layoutEffects(options),
      bind: options.bind,
      prepare: options.prepare,
    }),
    dispose: options.dispose,
  });
}
