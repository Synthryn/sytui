import type { BridgeOverlay, DirectStyleEvidence, NativeStyleProblem } from "@sytui/react";
import type { DirectOverlays } from "./direct-overlay-plan.ts";
import type { NativeMutationTransactionAllocator } from "@sytui/host-node";
import type { DirectInputHooks, DirectStyleNodes } from "./direct-events.ts";
import type { SytuiAppOptions, SytuiRenderRoot } from "./facade-types.ts";
import type { SytuiInputBinding } from "./input-binding.ts";
import type { FrameProfiler } from "./profile/index.ts";
import type {
  RenderContext,
  StyleEnvironment,
  SytuiSourceChange,
  SytuiSourceChangeKind,
  SytuiTheme,
  UIElement,
} from "./public-types.ts";

/** What the facade plans overlays from after a natural commit: a legacy bridge subtree, or the direct tree's own overlays (planned together). */
export type DirectOverlayRequest =
  | { readonly kind: "bridge"; readonly overlay: BridgeOverlay }
  | { readonly kind: "direct"; readonly overlays: DirectOverlays; readonly key: string };

/** What the running application tells its direct React source once the host exists. */
export interface DirectHostBindings {
  /** The host's focused native node. */
  readonly focusedNode: () => bigint | null;
  /** The application's preferred focus target, as publication applies it (null: first focusable). */
  readonly defaultFocusTarget: () => bigint | null;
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
  /** Catalogue controller bindings remapped into the direct root's native id space. */
  inputBindings(): readonly SytuiInputBinding[];
  /** A SYC1 envelope whose only operation is the commit, for a frame with no native changes. */
  emptyCommit(): Uint8Array;
  /** The native generation of a node the direct root or a bridge subtree created. */
  generationOf(node: bigint): bigint;
  /** The application's preferred initial focus target, null when it has none. */
  defaultFocusTarget(): bigint | null;
  /** The overlays currently mounted (bridge subtrees and the direct tree's), which the facade plans after each natural commit. */
  overlays(): readonly DirectOverlayRequest[];
  /** The attribute and marker evidence of every direct node that has some, by native node id. */
  styleEvidence(): ReadonlyMap<bigint, DirectStyleEvidence>;
  /** Attributes the native evaluator's refused declarations to their components; strict policies throw the first. */
  reportStyleDiagnostics(problems: readonly NativeStyleProblem[]): void;
  /** The hover owner and pressed node the bridge subtrees were last styled with. */
  styleNodes(): DirectStyleNodes;
  /** Replaces the semantic render root: yields each frame's artifacts and mutations. */
  readonly renderRoot: SytuiRenderRoot;
  /** Raw key, press, hover and focus handlers around the legacy input route. */
  readonly events: DirectInputHooks;
  bind(host: DirectHostBindings): void;
  /** Settles once the application's style compiler exists; `start` and `run` wait for it before the first frame. */
  readonly prepare: () => Promise<void>;
  /** Present only when profiling is on. */
  readonly profile?: FrameProfiler | undefined;
}

/** One frame's native mutations, ready for `commitWithContext`; the facade sends them once. */
export interface DirectFramePayload {
  readonly encoded: Uint8Array;
  /** Whether the frame carries native changes; a frame without any can reuse the overlays of the one before. */
  readonly changed: boolean;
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
