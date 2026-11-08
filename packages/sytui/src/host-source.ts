import type { NativeMutationTransactionAllocator } from "@sytui/host-node";
import type { DirectInputHooks } from "./direct-events.ts";
import type { SytuiAppOptions, SytuiRenderRoot } from "./facade-types.ts";
import type {
  RenderContext,
  StyleEnvironment,
  SytuiSourceChange,
  SytuiSourceChangeKind,
  SytuiTheme,
  UIElement,
} from "./public-types.ts";

/** What the running application tells its direct React source once the host exists. */
export interface DirectHostBindings {
  /** The host's focused native node. */
  readonly focusedNode: () => bigint | null;
  /** Moves host focus to a native node (`ref.focus()`); throws when refused. */
  readonly focus: (node: bigint) => void;
  /** The presentation inputs the legacy bridge lowers catalogue subtrees with. */
  readonly style: () => Readonly<{
    theme: SytuiTheme | undefined;
    styleEnvironment: Readonly<StyleEnvironment> | undefined;
  }>;
}

/** What a direct React source gives the native facade and the host that runs it. */
export interface DirectFrameHost {
  readonly transactionAllocator: NativeMutationTransactionAllocator;
  /** A SYC1 envelope whose only operation is the commit, for a frame with no native changes. */
  emptyCommit(): Uint8Array;
  /** The native generation of a node the direct root or a bridge subtree created. */
  generationOf(node: bigint): bigint;
  /** Replaces the semantic render root: yields each frame's artifacts and mutations. */
  readonly renderRoot: SytuiRenderRoot;
  /** Raw key, press, hover and focus handlers around the legacy input route. */
  readonly events: DirectInputHooks;
  bind(host: DirectHostBindings): void;
}

/** One frame's native mutations, ready for `commitWithContext`; the facade sends them once. */
export interface DirectFramePayload {
  readonly encoded: Uint8Array;
  /** The facade sets this when it hands the mutations to the native session; a repeat of the frame carries none. */
  submitted: boolean;
}

/**
 * The host's internal frame producer: the facade renders the React root (or a
 * test fixture) through this contract. Applications author React trees and
 * never implement it.
 */
export interface FrameSource<State> {
  getSnapshot(): State;
  subscribe(listener: () => void): () => void;
  render(state: State, context?: RenderContext): UIElement;
  /** Present on a direct React source: its commits replace lowering the frame's element tree. */
  readonly direct?: DirectFrameHost;
  /** Optional invalidation seam for opaque controller/lifecycle state. */
  invalidate?: (change?: SytuiSourceChange | SytuiSourceChangeKind) => void;
  /** Wait for deferred source invalidations to notify subscribed hosts. */
  whenIdle?: () => Promise<void>;
  dispose(): void;
}

/** Host options plus the frame producer the internal source host drives. */
export interface SourceAppOptions<State> extends SytuiAppOptions {
  readonly source: FrameSource<State>;
}
