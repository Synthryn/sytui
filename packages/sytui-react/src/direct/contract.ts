import type { SemanticArtifacts, SliceHandle, SliceMutation, UIViewport } from "@sytui/jsx";

/** Hands out native node handles. Session fixed; node ids are monotonic from 1n and never reused (generation 1n). */
export interface NodeAllocator {
  next(): SliceHandle;
}

/** Hands out native mutation transaction ids (`NativeMutationTransactionAllocator` in host-node). */
export interface TransactionAllocator {
  allocate(): bigint;
}

export type DirectKind =
  | "view"
  | "text"
  | "input"
  | "scroll-area"
  | "overlay"
  | "custom-surface"
  | "bridge"
  | "scope";

export interface ClassContext {
  readonly component: string;
  readonly element: DirectKind;
  readonly owner: string;
}

/** One refused class candidate with its stable code and remedy. */
export interface ClassProblem {
  readonly token: string;
  readonly code: string;
  readonly reason: string;
  readonly remedy: string;
  /** Present when the native evaluator refused one declaration of the candidate. */
  readonly property?: string;
  readonly value?: string;
  /** Present when the compiler refused it while admitting this class string. */
  readonly source?: string;
}

/** What a commit owes the native program registry besides the per-node attaches. */
export interface ClassFlush {
  /** `register-programs` operations, sent before any attach of the commit. */
  readonly register: readonly SliceMutation[];
  /** `retire-programs` operations, sent after the commit's detaches. */
  readonly retire: readonly SliceMutation[];
  /** Class sources whose program ids moved since they were admitted; their nodes attach again. */
  readonly changed: ReadonlySet<string>;
}

/**
 * Turns class strings into native program ids. Strict policies throw on a candidate that is
 * unknown or unrepresentable before anything is retained; lenient ones warn once per
 * (token, component) and keep the rest.
 */
export interface ClassPolicy {
  /** The program ids of `source`, pinned until the matching `release`. */
  admit(source: string, context: ClassContext): readonly number[];
  /** Serialized inline declarations, pinned until the matching `releaseInline`. */
  admitInline(source: string, context: ClassContext): readonly number[];
  releaseInline(source: string): void;
  /** One candidate the compiler or the native evaluator refused; strict policies throw, others warn once. */
  report(problem: ClassProblem, context: ClassContext): void;
  release(source: string): void;
  flush(): ClassFlush;
}

/** One host record. Created detached (no ops); native nodes exist only once `emitted`. */
export interface DirectInstance {
  readonly handle: SliceHandle;
  readonly kind: DirectKind;
  /** The React host type (`view`, `text`, ...), `#text` for raw text children, `#root` for the container. */
  readonly type: string;
  /** The React component owner stack (`App > Card`) the element was created under; empty outside development builds. */
  readonly owner: string;
  parent: DirectInstance | null;
  readonly children: DirectInstance[];
  /** Last committed raw props (no deep clone). Empty for text children. */
  props: Readonly<Record<string, unknown>>;
  /** Native text of `text`/`input`/`#text` instances, null for the rest. */
  text: string | null;
  /** The class string whose programs are attached, pinned in the policy ("" = none). */
  classes: string;
  /** Canonical serialized inline declarations whose programs are attached ("" = none). */
  inline: string;
  /** Program ids last attached, in class order. */
  programs: readonly number[];
  /** Theme scope last attached with them (0 = session root). */
  scopeId: number;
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
