import { isDeepStrictEqual } from "node:util";
import { accessibilityByNode } from "./host/accessibility-index.ts";
import type { AbsoluteArtifactSnapshot } from "./host/absolute-artifacts.ts";
import { DEFAULT_TERMINAL_DIMENSIONS } from "./host/platform-adapter.ts";
import { announcedAlready } from "./core/accessibility.ts";
import type { NativeMutationTransactionAllocator } from "./host/index.ts";
import {
  SLICE_PROTOCOL_REVISION,
  encodeSliceMutationCommit,
  lastWrites,
  type NativeOverlayPlan,
  type SliceMutation,
} from "./jsx/index.ts";
import type { DirectCommit, InteractionDelta, ReactRootCommittedObserver } from "./react/index.ts";
import { lazyCommit } from "./react/direct/commit.ts";
import type { DirectInteractionGraph } from "./direct-interaction-graph.ts";
import type { SytuiRenderContext, SytuiRenderOutput } from "./facade-types.ts";
import type { DirectFramePayload } from "./host-source.ts";
import { planDirectOverlays, type DirectOverlays } from "./direct-overlay-plan.ts";
import type { FrameProfiler } from "./profile/index.ts";
import { append } from "./runtime/append.ts";

export interface DirectFramePublisherOptions {
  readonly graph: DirectInteractionGraph;
  readonly sessionGeneration: bigint;
  readonly transactionAllocator: NativeMutationTransactionAllocator;
  readonly onCommitted: ReactRootCommittedObserver | undefined;
  /** Present only when profiling: told each frame's encoded mutations. */
  readonly profiler?: FrameProfiler | undefined;
  /** The overlays of the tree that is published. */
  readonly overlays: () => DirectOverlays;
  /** Asks the host for another frame: mutations of an aborted frame wait for it. */
  readonly requestFrame: () => void;
  /** Counts what waits: told when a frame is published, and of mutations that come back from one. */
  readonly counter?: {
    sent: () => void;
    returned: (operations: readonly SliceMutation[]) => void;
  };
}

function encodeOperations(operations: readonly SliceMutation[]): Uint8Array {
  return encodeSliceMutationCommit({ revision: SLICE_PROTOCOL_REVISION, operations });
}

/** Runs `work` now, and gives its result or its error to whoever asks. */
function settled<Value>(work: () => Value): () => Value {
  try {
    const value = work();
    return () => value;
  } catch (cause: unknown) {
    return () => {
      throw cause;
    };
  }
}

function mergedDelta(
  a: InteractionDelta | null,
  b: InteractionDelta | null,
): InteractionDelta | null {
  if (a === null || b === null) return a ?? b;
  return Object.freeze({
    mounted: a.mounted + b.mounted,
    unmounted: a.unmounted + b.unmounted,
    moved: a.moved + b.moved,
    updated: a.updated + b.updated,
  });
}

/**
 * Turns each `take` of the direct root into the render output the native facade publishes:
 * interaction artifacts, SYC1 mutations, and the lifecycle that keeps a frame the host
 * aborted before sending from losing its mutations.
 */
export class DirectFramePublisher {
  readonly #options: DirectFramePublisherOptions;
  #staged: DirectCommit | null = null;
  get staged(): DirectCommit | null {
    return this.#staged;
  }
  #revision = 0n;
  #previous: AbsoluteArtifactSnapshot | null = null;
  /** Mutations of frames aborted before the native session saw them, oldest first. */
  #lost: SliceMutation[] = [];
  /** Each published frame's mutations (commit last) while it may still be given back. */
  readonly #operations = new WeakMap<DirectFramePayload, readonly SliceMutation[]>();
  #latest: DirectFramePayload | null = null;
  #overlayPlan: NativeOverlayPlan | null = null;
  #paintedFocus: bigint | null = null;
  #peeked: {
    readonly commit: DirectCommit | null;
    readonly artifacts: AbsoluteArtifactSnapshot;
  } | null = null;

  constructor(options: DirectFramePublisherOptions) {
    this.#options = options;
  }

  stage(commit: DirectCommit | null): void {
    this.#staged = commit;
    this.#peeked = null;
    this.#paintedFocus = null;
  }

  /** The staged frame is styled for `node`, which publication focuses: the host need not repaint it. */
  paintFocus(node: bigint): void {
    this.#paintedFocus = node;
  }

  /** Adds a later take to the staged commit: one frame carries both. */
  restage(next: DirectCommit | null): void {
    const first = this.#staged;
    if (next === null) return;
    if (first === null) return this.stage(next);
    this.stage(
      lazyCommit(
        lastWrites([...first.operations.slice(0, -1), ...next.operations]),
        next.revision,
        next.handles,
        mergedDelta(first.interaction, next.interaction),
      ),
    );
  }

  /** The interaction artifacts the staged commit will publish; `publish` reuses them. */
  peek(): AbsoluteArtifactSnapshot {
    const commit = this.#staged;
    if (this.#peeked?.commit !== commit || commit === null) {
      this.#peeked = { commit, artifacts: this.#artifacts(commit, this.#revision + 1n) };
    }
    return this.#peeked.artifacts;
  }

  /** A SYC1 envelope whose only operation is the commit, for a frame with no native changes. */
  emptyCommit(): Uint8Array {
    return encodeOperations([this.#closing()]);
  }

  publish(context: SytuiRenderContext): SytuiRenderOutput {
    const commit = this.#staged;
    const peeked = this.#peeked;
    const paintedFocus = this.#paintedFocus;
    this.#staged = null;
    this.#peeked = null;
    this.#paintedFocus = null;
    this.#revision += 1n;
    const artifacts =
      peeked?.commit === commit && commit !== null
        ? peeked.artifacts
        : this.#artifacts(commit, this.#revision);
    this.#previous = artifacts;
    const focused = paintedFocus?.toString(10);
    const published =
      focused === undefined ||
      artifacts.accessibility.focusedNodeId !== null ||
      !accessibilityByNode(artifacts.accessibility.nodes).has(focused)
        ? artifacts
        : Object.freeze({
            ...artifacts,
            accessibility: Object.freeze({ ...artifacts.accessibility, focusedNodeId: focused }),
          });
    this.#options.onCommitted?.(
      Object.freeze({
        viewport: context.interaction.viewport ?? DEFAULT_TERMINAL_DIMENSIONS,
        nodeIds: new Set(artifacts.targets.map((target) => target.nodeId.toString(10))),
      }),
    );
    const changed = commit !== null || this.#lost.length > 0;
    const { operations, encoded } = this.#frame(commit);
    const direct: DirectFramePayload = {
      encoded,
      changed,
      submitted: false,
      overlayPlan: settled(() => this.#planned()),
      restore: () => this.#restore(direct),
    };
    this.#operations.set(direct, operations);
    this.#latest = direct;
    this.#options.counter?.sent();
    this.#options.profiler?.published(operations, encoded.byteLength);
    return Object.freeze({
      artifacts: published,
      nativeFrameId: this.#revision.toString(10),
      nativeOnly: true as const,
      direct,
      onAbort: (): void => this.#abandon(direct),
    });
  }

  /** The last plan itself while the overlays are as they were: what was made by it then holds. */
  #planned(): NativeOverlayPlan | null {
    const plan = planDirectOverlays(this.#options.overlays());
    if (!isDeepStrictEqual(plan, this.#overlayPlan)) this.#overlayPlan = plan;
    return this.#overlayPlan;
  }

  #artifacts(commit: DirectCommit | null, revision: bigint): AbsoluteArtifactSnapshot {
    const { graph, sessionGeneration } = this.#options;
    if (this.#previous === null || (commit?.interaction ?? null) !== null) {
      return graph.snapshot(revision, sessionGeneration);
    }
    const stamp = revision.toString(10);
    return Object.freeze({
      ...this.#previous,
      sceneRevision: stamp,
      accessibility: Object.freeze({
        ...announcedAlready(this.#previous.accessibility),
        revision: stamp,
      }),
      unchanged: this.#previous.sceneRevision,
    });
  }

  /** The mutations of the frame (the commit operation last) and their SYC1 envelope, lost ones first. */
  #frame(commit: DirectCommit | null): {
    readonly operations: readonly SliceMutation[];
    readonly encoded: Uint8Array;
  } {
    if (commit !== null && this.#lost.length === 0) {
      return { operations: commit.operations, encoded: commit.encoded };
    }
    const own = commit?.operations ?? [this.#closing()];
    const operations = lastWrites([...this.#lost, ...own]);
    this.#lost = [];
    return { operations, encoded: encodeOperations(operations) };
  }

  #closing(): SliceMutation {
    return { kind: "commit", transaction: this.#options.transactionAllocator.allocate() };
  }

  /** A frame no one will send: its mutations ride the next frame out, ahead of that frame's own. */
  #abandon(frame: DirectFramePayload): void {
    if (frame.submitted) return;
    frame.submitted = true;
    this.#giveBack(frame);
  }

  /** A submission refused before native admitted it: its mutations were consumed but never applied. */
  #restore(frame: DirectFramePayload): void {
    if (frame.submitted) this.#giveBack(frame);
  }

  // Assumes at most one frame is unsent at a time (`#latest`); an older unsent frame would be skipped.
  #giveBack(frame: DirectFramePayload): void {
    const operations = this.#operations.get(frame);
    this.#operations.delete(frame);
    const own = operations?.slice(0, -1) ?? [];
    if (own.length === 0) return;
    // A newer frame already published but not sent holds deltas over these: it must carry them first.
    const next = this.#latest;
    const nextOperations = next === null ? undefined : this.#operations.get(next);
    if (next !== null && next !== frame && !next.submitted && nextOperations !== undefined) {
      const merged = lastWrites([...own, ...nextOperations]);
      this.#operations.set(next, merged);
      next.encoded = encodeOperations(merged);
      next.changed = true;
      return;
    }
    if (this.#lost.length === 0) this.#lost = own;
    else append(this.#lost, own);
    this.#options.counter?.returned(own);
    this.#options.requestFrame();
  }
}
