import {
  DEFAULT_TERMINAL_DIMENSIONS,
  type InputInteractionArtifactSnapshot,
  type NativeMutationTransactionAllocator,
} from "@sytui/host-node";
import {
  SLICE_PROTOCOL_REVISION,
  decodeSliceMutationCommit,
  encodeSliceMutationCommit,
  type SliceMutation,
} from "@sytui/jsx";
import type { DirectCommit, InteractionDelta, ReactRootCommittedObserver } from "@sytui/react";
import type { DirectInteractionGraph } from "./direct-interaction-graph.ts";
import type { SytuiRenderContext, SytuiRenderOutput } from "./facade-types.ts";
import type { DirectFramePayload } from "./host-source.ts";
import type { FrameProfiler } from "./profile/index.ts";

export interface DirectFramePublisherOptions {
  readonly graph: DirectInteractionGraph;
  readonly sessionGeneration: bigint;
  readonly transactionAllocator: NativeMutationTransactionAllocator;
  readonly onCommitted: ReactRootCommittedObserver | undefined;
  /** Present only when profiling: told each frame's encoded mutations. */
  readonly profiler?: FrameProfiler | undefined;
  /** Asks the host for another frame: mutations of an aborted frame wait for it. */
  readonly requestFrame: () => void;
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
  /** The commit the next published frame carries, if any. */
  get staged(): DirectCommit | null {
    return this.#staged;
  }
  #revision = 0n;
  #previous: InputInteractionArtifactSnapshot | null = null;
  /** Mutations of frames aborted before the native session saw them, oldest first. */
  #lost: SliceMutation[] = [];
  #paintedFocus: bigint | null = null;
  #peeked: {
    readonly commit: DirectCommit | null;
    readonly artifacts: InputInteractionArtifactSnapshot;
  } | null = null;

  constructor(options: DirectFramePublisherOptions) {
    this.#options = options;
  }

  /** The commit the next published frame carries. */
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
    const operations = decodeSliceMutationCommit(first.encoded).operations.slice(0, -1);
    this.stage(
      Object.freeze({
        ...next,
        encoded: encodeSliceMutationCommit({
          revision: SLICE_PROTOCOL_REVISION,
          operations: [...operations, ...decodeSliceMutationCommit(next.encoded).operations],
        }),
        bridgeArtifacts: new Map([...first.bridgeArtifacts, ...next.bridgeArtifacts]),
        interaction: mergedDelta(first.interaction, next.interaction),
      }),
    );
  }

  /** The interaction artifacts the staged commit will publish; `publish` reuses them. */
  peek(): InputInteractionArtifactSnapshot {
    const commit = this.#staged;
    if (this.#peeked?.commit !== commit || commit === null) {
      this.#peeked = { commit, artifacts: this.#artifacts(commit, this.#revision + 1n) };
    }
    return this.#peeked.artifacts;
  }

  /** A SYC1 envelope whose only operation is the commit, for a frame with no native changes. */
  emptyCommit(): Uint8Array {
    return encodeSliceMutationCommit({
      revision: SLICE_PROTOCOL_REVISION,
      operations: [{ kind: "commit", transaction: this.#options.transactionAllocator.allocate() }],
    });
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
      !artifacts.accessibility.nodes.some((node) => node.id === focused)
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
    const direct: DirectFramePayload = {
      encoded: this.#encoded(commit),
      changed,
      submitted: false,
    };
    this.#options.profiler?.published(direct.encoded);
    return Object.freeze({
      artifacts: published,
      nativeFrameId: this.#revision.toString(10),
      nativeOnly: true as const,
      direct,
      onAbort: (): void => this.#abandon(direct),
    });
  }

  #artifacts(commit: DirectCommit | null, revision: bigint): InputInteractionArtifactSnapshot {
    const { graph, sessionGeneration } = this.#options;
    let changed = false;
    for (const [wrapper, bridge] of commit?.bridgeArtifacts ?? []) {
      graph.setBridgeArtifacts(wrapper, bridge);
      changed = true;
    }
    if (this.#previous === null || changed || (commit?.interaction ?? null) !== null) {
      return graph.snapshot(revision, sessionGeneration);
    }
    const stamp = revision.toString(10);
    return Object.freeze({
      ...this.#previous,
      sceneRevision: stamp,
      accessibility: Object.freeze({ ...this.#previous.accessibility, revision: stamp }),
      unchanged: this.#previous.sceneRevision,
    });
  }

  #encoded(commit: DirectCommit | null): Uint8Array {
    if (this.#lost.length === 0) return commit?.encoded ?? this.emptyCommit();
    const own = commit === null ? [] : [...decodeSliceMutationCommit(commit.encoded).operations];
    const closing = own.pop() ?? {
      kind: "commit" as const,
      transaction: this.#options.transactionAllocator.allocate(),
    };
    const operations = [...this.#lost, ...own, closing];
    this.#lost = [];
    return encodeSliceMutationCommit({ revision: SLICE_PROTOCOL_REVISION, operations });
  }

  #abandon(frame: DirectFramePayload): void {
    if (frame.submitted) return;
    frame.submitted = true;
    const operations = decodeSliceMutationCommit(frame.encoded).operations;
    this.#lost.push(...operations.slice(0, -1));
    if (this.#lost.length > 0) this.#options.requestFrame();
  }
}
