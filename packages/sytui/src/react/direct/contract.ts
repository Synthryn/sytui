import type { SliceHandle, SliceMutation } from "../../jsx/index.ts";

/** Hands out native node handles. Session fixed; node ids are monotonic from 1n and never reused (generation 1n). */
export interface NodeAllocator {
  next(): SliceHandle;
}

/** Hands out native mutation transaction ids. */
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
  /** The class string holding the token; absent for a token of no class string. */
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
  /** Class strings about to be admitted in one commit; lets the compiler build their sheet once. */
  prime(sources: readonly string[]): void;
  /** Whether `source` is attached to a mounted node, so nothing of it is new. */
  knows(source: string): boolean;
  /** The program ids of `source`, pinned until the matching `release`. */
  admit(source: string, context: ClassContext): readonly number[];
  /** Serialized inline declarations, pinned until the matching `releaseInline`. */
  admitInline(source: string, context: ClassContext): readonly number[];
  releaseInline(source: string): void;
  /** One candidate the compiler or the native evaluator refused; strict policies throw, others warn once. */
  report(problem: ClassProblem, context: ClassContext): void;
  release(source: string): void;
  /** Retained sources must be resolved again: the compiler learned a class after they were admitted. */
  readonly dirty: boolean;
  flush(): ClassFlush;
}

/**
 * Where a host-edited input's caret is, in UTF-16 offsets of its text; the sink turns it into the
 * native `input*` properties. A viewport (multiline) windows the wrapped text.
 */
export interface DirectInputCaret {
  readonly focused: boolean;
  readonly cursor: number;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  /** At a soft wrap, draws the caret at the start of the lower row. */
  readonly startsRow?: boolean;
  readonly viewport?: { readonly topLine: number; readonly leftColumn: number };
}

/** One host record. Created detached (no ops); native nodes exist only once `emitted`. */
export interface DirectInstance {
  handle: SliceHandle;
  kind: DirectKind;
  /** The React host type (`view`, `text`, ...), `#text` for raw text children, `#root` for the container. */
  type: string;
  /** The tag the application wrote (`span`), which `type` may have lowered (`text`). */
  readonly tag: string;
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
  /** Native nodes exist for this instance. */
  emitted: boolean;
  /** The native node standing for this instance in its parent's child list: its own handle (null until emitted). */
  native: SliceHandle | null;
  /** Detached from its native parent by a Suspense/offscreen hide; restored on unhide. */
  hidden: boolean;
  /**
   * Stamp of the last change at or below this instance that interaction artifacts read: every
   * change counted in {@link InteractionDelta}. A snapshot record of the subtree taken under
   * another stamp is stale.
   */
  changed: number;
  /** Stamp of the last time this instance took or lost its place in the shown tree (emit, release, hide, unhide, new parent). */
  placed: number;
}

/** What changed for interaction purposes in one commit; `null` on a commit means nothing did. */
export interface InteractionDelta {
  readonly mounted: number;
  readonly unmounted: number;
  readonly moved: number;
  /** Instances whose props changed beyond `className` and `children`, or whose text can name an accessible element. */
  readonly updated: number;
}

export interface DirectCommit {
  /** The mutations, the commit operation last: a frame that merges takes concatenates these instead of decoding `encoded`. */
  readonly operations: readonly SliceMutation[];
  /** SYC1, ready for `commitWithContext`; encoded on first read, so a take that is merged into a later one never pays for it. */
  readonly encoded: Uint8Array;
  /** Commit counter from 1n; becomes the native `sceneRevision`. */
  readonly revision: bigint;
  /** Explicit `id` prop (decimal text) to handle. The root's live map, valid until the next `take`. */
  readonly handles: ReadonlyMap<string, SliceHandle>;
  readonly interaction: InteractionDelta | null;
}

export interface DirectCommitSource {
  subscribe(listener: () => void): () => void;
  take(): DirectCommit | null;
  /** The delete-root batch. */
  dispose(): DirectCommit;
}

/** `Snapshot` is the host's `InputInteractionArtifactSnapshot`, left generic to avoid importing it. */
export interface InteractionGraph<Snapshot = unknown> {
  mount(instance: DirectInstance): void;
  update(instance: DirectInstance, previous: Readonly<Record<string, unknown>>): void;
  unmount(instance: DirectInstance): void;
  focusedNode?(): bigint | null;
  snapshot(revision: bigint, sessionGeneration: bigint): Snapshot;
}
