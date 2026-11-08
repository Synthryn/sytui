import type { SemanticArtifacts, SliceHandle, UIViewport } from "@sytui/jsx";

/** Hands out native node handles. Session fixed; node ids are monotonic from 1n and never reused (generation 1n). */
export interface NodeAllocator {
  next(): SliceHandle;
}

/** Hands out native mutation transaction ids (`NativeMutationTransactionAllocator` in host-node). */
export interface TransactionAllocator {
  allocate(): bigint;
}

export type DirectKind = "view" | "text" | "input" | "scroll-area" | "overlay" | "bridge";

export interface ClassContext {
  readonly component: string;
  readonly element: DirectKind;
}

/** Returns the class string native `set-style-classes` will accept; warns once per rejected token unless strict, where it throws. */
export interface ClassPolicy {
  admit(source: string, context: ClassContext): string;
}

/** One host record. Created detached (no ops); native nodes exist only once `emitted`. */
export interface DirectInstance {
  readonly handle: SliceHandle;
  readonly kind: DirectKind;
  /** The React host type (`view`, `text`, ...), `#text` for raw text children, `#root` for the container. */
  readonly type: string;
  parent: DirectInstance | null;
  readonly children: DirectInstance[];
  /** Last committed raw props (no deep clone). Empty for text children. */
  props: Readonly<Record<string, unknown>>;
  /** Native text of `text`/`input`/`#text` instances, null for the rest. */
  text: string | null;
  /** The class string last sent through `set-style-classes` ("" = none). */
  classes: string;
  /** Native nodes exist for this instance. A bridge instance has no node of its own; its descendants are never emitted. */
  emitted: boolean;
  /**
   * The native node standing for this instance in its parent's child list: its own handle, or for a
   * bridge instance the root of the lowered subtree (null until mounted), so the subtree lays out
   * exactly as if its elements were direct children.
   */
  native: SliceHandle | null;
  /** Detached from its native parent by a Suspense/offscreen hide; restored on unhide. */
  hidden: boolean;
}

/** What changed for interaction purposes in one commit; `null` on a commit means nothing did. */
export interface InteractionDelta {
  readonly mounted: number;
  readonly unmounted: number;
  readonly moved: number;
  /** Instances whose props changed beyond `className` and `children`. */
  readonly updated: number;
}

export interface DirectCommit {
  /** SYC1, ready for `commitWithContext`. */
  readonly encoded: Uint8Array;
  /** Commit counter from 1n; becomes the native `sceneRevision`. */
  readonly revision: bigint;
  /** Explicit `id` prop (decimal text) to handle. The root's live map, valid until the next `take`. */
  readonly handles: ReadonlyMap<string, SliceHandle>;
  readonly interaction: InteractionDelta | null;
  /** Remapped artifacts of the bridge subtrees mounted by this commit (only those that changed); empty without bridges. */
  readonly bridgeArtifacts: ReadonlyMap<DirectInstance, SemanticArtifacts>;
}

/** Host state the bridge subtrees read when styled: native node ids of the committed focus, hover owner and pressed node. */
export interface DirectTakeContext {
  readonly viewport: UIViewport;
  readonly focusedNode?: bigint | null;
  readonly hoveredNode?: bigint | null;
  readonly activeNode?: bigint | null;
}

export interface DirectCommitSource {
  subscribe(listener: () => void): () => void;
  take(context: DirectTakeContext): DirectCommit | null;
  /** The delete-root batch. */
  dispose(): DirectCommit;
}

/**
 * Implemented by the event slice; the host config calls it for every attached instance.
 * `Snapshot` is host-node's `InputInteractionArtifactSnapshot`, which this package cannot import.
 */
export interface InteractionGraph<Snapshot = unknown> {
  mount(instance: DirectInstance): void;
  update(instance: DirectInstance, previous: Readonly<Record<string, unknown>>): void;
  unmount(instance: DirectInstance): void;
  snapshot(revision: bigint, sessionGeneration: bigint): Snapshot;
}

export interface LegacyUsageSnapshot {
  readonly bridgeMounts: number;
  readonly bridgeUpdates: number;
  readonly rootFallbacks: number;
  readonly styleProps: number;
  readonly byComponent: Readonly<Record<string, number>>;
}

export interface LegacyUsage {
  /**
   * Counts one use of legacy machinery. `style-prop` and `root-fallback` have counters of
   * their own; any other name is a bridge component counted as a mount or, with `update`, an update.
   */
  record(component: string, phase?: "mount" | "update"): void;
  readonly snapshot: LegacyUsageSnapshot;
}
