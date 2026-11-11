import {
  DEFAULT_TERMINAL_DIMENSIONS,
  type NativeMutationTransactionAllocator,
} from "@sytui/host-node";
import type { BridgeMounter, DirectCommit, DirectRoot, NativeStyleProblem } from "@sytui/react";
import type { DirectEnvironment } from "@sytui/react/_internal/host";
import type { DirectFramePublisher } from "./direct-frame-publisher.ts";
import { directOverlayRequest } from "./direct-overlay-followup.ts";
import { predictedFocus } from "./direct-style-states.ts";
import type { DirectInputHooks } from "./direct-events.ts";
import type { SytuiRenderRoot } from "./facade-types.ts";
import { synchronizeBoundInputFocus, type SytuiInputBinding } from "./input-binding.ts";
import type { DirectHostBindings, FrameSource } from "./host-source.ts";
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
  /** The next frame throws it, so the run fails like the legacy path. */
  failure: { readonly error: unknown } | null = null;

  readonly notify = (): void => {
    for (const listener of this.listeners) listener();
  };

  /** Work requested while a frame renders goes into one more pass of that frame. */
  readonly requestFrame = (): void => {
    if (this.framing) this.wake = true;
    else this.notify();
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
  readonly bridgeMounter: BridgeMounter;
  readonly transactionAllocator: NativeMutationTransactionAllocator;
  readonly generations: ReadonlyMap<bigint, bigint>;
  readonly focusedNode: () => bigint | null;
  readonly defaultFocusTarget: () => bigint | null;
  readonly inputBindings: () => readonly SytuiInputBinding[];
  readonly bind: (host: DirectHostBindings) => void;
  readonly prepare: () => Promise<void>;
  readonly renderRoot: SytuiRenderRoot;
  readonly dispose: () => void;
  /** Present only when profiling. */
  readonly profiler?: FrameProfiler | undefined;
}

/** The frame source the host drives: it flushes React, then stages the commit `renderRoot` publishes. */
export function createDirectFrameSource(options: DirectFrameSourceOptions): FrameSource<null> {
  const { root, env, signals, publisher, events, bridgeMounter } = options;
  /** Renders until no work is left, up to `MAX_FRAME_PASSES`; what remains wakes a frame of its own. */
  const flushPasses = (): void => {
    for (let pass = 0; pass < MAX_FRAME_PASSES; pass += 1) {
      signals.wake = false;
      env.store.runRender("frame", () => root.flush());
      if (!signals.wake) break;
    }
  };
  /**
   * Publication focuses the first focusable control when nothing is focused: bound inputs and
   * focus-styled bridges lower for it in this frame, and the second take joins the first.
   */
  const settleInitialFocus = (
    takeAt: (focusedNode: bigint | null) => DirectCommit | null,
  ): void => {
    if (options.focusedNode() !== null || publisher.staged === null) return;
    const artifacts = publisher.peek();
    const predicted = predictedFocus(artifacts, options.defaultFocusTarget());
    if (predicted === null) return;
    const outstanding = signals.wake;
    // Controller focus invalidates its bridge; this take lowers it.
    synchronizeBoundInputFocus(options.inputBindings(), artifacts, predicted);
    // `onFocus` state (focus rings, `isFocused` render props) renders into this frame too.
    events.focusAhead(predicted);
    flushPasses();
    if (signals.failure !== null) throw signals.failure.error;
    publisher.restage(takeAt(predicted));
    publisher.paintFocus(predicted);
    signals.wake = outstanding;
  };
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
      const viewport = context?.viewport ?? DEFAULT_TERMINAL_DIMENSIONS;
      signals.framing = true;
      options.profiler?.renderBegin();
      try {
        if (context !== undefined) env.store.update(context);
        flushPasses();
        if (signals.failure !== null) throw signals.failure.error;
        const { hovered, active } = events.styleNodes();
        const takeAt = (focusedNode: bigint | null) =>
          root.take({ viewport, focusedNode, hoveredNode: hovered, activeNode: active });
        publisher.stage(takeAt(options.focusedNode()));
        settleInitialFocus(takeAt);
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
      inputBindings: options.inputBindings,
      emptyCommit: () => publisher.emptyCommit(),
      generationOf: (node: bigint) => options.generations.get(node) ?? 1n,
      defaultFocusTarget: options.defaultFocusTarget,
      overlays: () => [
        ...bridgeMounter.overlays().map((overlay) => ({ kind: "bridge" as const, overlay })),
        ...(root.overlays.size === 0
          ? []
          : [
              directOverlayRequest({
                roots: root.overlays,
                handles: root.handles,
                scrollRequests: root.scrollRequests(),
              }),
            ]),
      ],
      styleNodes: () => events.styleNodes(),
      styleEvidence: () => root.styleEvidence,
      reportStyleDiagnostics: (problems: readonly NativeStyleProblem[]) =>
        root.reportStyleDiagnostics(problems),
      renderRoot: options.renderRoot,
      events,
      profile: options.profiler,
      bind: options.bind,
      prepare: options.prepare,
    }),
    dispose: options.dispose,
  });
}
