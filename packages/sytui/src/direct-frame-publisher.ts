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
import type { DirectCommit, ReactRootCommittedObserver } from "@sytui/react";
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

/**
 * Turns each `take` of the direct root into the render output the native facade publishes:
 * interaction artifacts, SYC1 mutations, and the lifecycle that keeps a frame the host
 * aborted before sending from losing its mutations.
 */
export class DirectFramePublisher {
  readonly #options: DirectFramePublisherOptions;
  #staged: DirectCommit | null = null;
  #revision = 0n;
  #previous: InputInteractionArtifactSnapshot | null = null;
  /** Mutations of frames aborted before the native session saw them, oldest first. */
  #lost: SliceMutation[] = [];

  constructor(options: DirectFramePublisherOptions) {
    this.#options = options;
  }

  /** The commit the next published frame carries. */
  stage(commit: DirectCommit | null): void {
    this.#staged = commit;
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
    this.#staged = null;
    this.#revision += 1n;
    const artifacts = this.#artifacts(commit);
    this.#previous = artifacts;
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
      artifacts,
      nativeFrameId: this.#revision.toString(10),
      nativeOnly: true as const,
      direct,
      onAbort: (): void => this.#abandon(direct),
    });
  }

  #artifacts(commit: DirectCommit | null): InputInteractionArtifactSnapshot {
    const { graph, sessionGeneration } = this.#options;
    let changed = false;
    for (const [wrapper, bridge] of commit?.bridgeArtifacts ?? []) {
      graph.setBridgeArtifacts(wrapper, bridge);
      changed = true;
    }
    if (this.#previous === null || changed || (commit?.interaction ?? null) !== null) {
      return graph.snapshot(this.#revision, sessionGeneration);
    }
    const stamp = this.#revision.toString(10);
    return Object.freeze({
      ...this.#previous,
      sceneRevision: stamp,
      accessibility: Object.freeze({ ...this.#previous.accessibility, revision: stamp }),
      unchanged: true as const,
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
