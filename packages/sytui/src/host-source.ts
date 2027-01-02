import type { TerminalFocus } from "./runtime/terminal-focus.ts";
import type { HandlerErrorReporter } from "./runtime/handler-error-reporter.ts";
import type { InputCaretQuery } from "./direct-input.ts";
import type { AppConsole } from "./console/port.ts";
import type { NativeStyleProblem, StyleEvidenceMap } from "./react/index.ts";
import type { DirectInstance } from "./react/direct/contract.ts";
import type { PointerHit, PointerPoint } from "./react/direct/pointer-place.ts";
import type { RefusedClass } from "./react/direct/classes.ts";
import type { ProgramRecord } from "./tailwind/contract.ts";
import type { InlineBridge } from "./inline-bridge.ts";
import type { TextSelectionSourceLookup } from "./controllers/text-selection-source.ts";
import type { DirectOverlays } from "./direct-overlay-plan.ts";
import type { NativeMutationTransactionAllocator } from "./host/index.ts";
import type { NativeOverlayPlan } from "./jsx/index.ts";
import type { RenderLayoutEffects } from "./host/render-layout-effects.ts";
import type { NativeLoaderOptions } from "./host/native-public-types.ts";
import type { DirectInputHooks, DirectStyleNodes } from "./direct-event-types.ts";
import type { SytuiAppOptions, SytuiRenderRoot } from "./facade-types.ts";
import type { FrameProfiler } from "./profile/index.ts";
import type { RenderContext, StyleEnvironment, SytuiTheme, UIElement } from "./public-types.ts";

/** What the running application tells its direct React source once the host exists. */
export interface DirectHostBindings {
  /** The host's focused native node. */
  readonly focusedNode: () => bigint | null;
  /** The application's preferred focus target, as publication applies it (null: first focusable). */
  readonly defaultFocusTarget: () => bigint | null;
  /** True for a node an explicit input binding owns: its controller edits it, the direct `input` leaves its keys, text and paste alone. */
  readonly isInputBound: (node: bigint) => boolean;
  /** The character an input shows at a window cell, from the applied native frame. */
  readonly caretAt: InputCaretQuery;
  /** What is shown at a place that takes the pointer, from the applied native frame. */
  readonly hitAt: (point: PointerPoint) => PointerHit | null;
  /** Moves host focus to a native node (`ref.focus()`, or `autoFocus` with `atMount`); throws when refused. */
  readonly focus: (node: bigint, atMount: boolean) => void;
  /** Leaves nothing focused (`ref.blur()`). */
  readonly blur: () => void;
  /** The presentation inputs the host styles with. */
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
  /** The native generation of a node the direct root created. */
  generationOf(node: bigint): bigint;
  /** The application's preferred initial focus target, null when it has none. */
  defaultFocusTarget(): bigint | null;
  /** The overlays currently mounted. */
  overlays(): DirectOverlays;
  /** The attribute and marker evidence of every direct node that has some, by native node id. */
  styleEvidence(): StyleEvidenceMap;
  /** Attributes the native evaluator's refused declarations to their components; strict policies throw the first. */
  reportStyleDiagnostics(problems: readonly NativeStyleProblem[]): void;
  /** The hover owner and pressed node the tree was last styled with. */
  styleNodes(): DirectStyleNodes;
  /** The `data-testid` of a live node, undefined when it has none. */
  testIdOf(node: bigint): string | undefined;
  /** The live element behind a node, undefined when it has none. */
  elementOf(node: bigint): Readonly<DirectInstance> | undefined;
  /** What the classes attached to a node compiled to, in class order; compiles nothing new. */
  classRecords(node: bigint): readonly ProgramRecord[];
  /** The classes attached to a node that set nothing because the compiler refused them. */
  refusedClasses(node: bigint): readonly RefusedClass[];
  /** The text a live text node was given and the text line it is a run of, by decimal native id. */
  readonly sourceTextOf?: TextSelectionSourceLookup;
  /** Replaces the semantic render root: yields each frame's artifacts and mutations. */
  readonly renderRoot: SytuiRenderRoot;
  /** The focus of the terminal window the app runs in. */
  readonly terminalFocus: TerminalFocus;
  /** Raw key, press, hover and focus handlers around the host input route. */
  readonly events: DirectInputHooks;
  /**
   * Tells the elements that wait for their first place where a frame puts them, before it is
   * written. True when one of them changed the tree, which makes the frame outdated.
   */
  readonly layoutEffects: RenderLayoutEffects;
  bind(host: DirectHostBindings): void;
  /** Settles once the application's style compiler exists; `start` and `run` wait for it before the first frame. */
  readonly prepare: () => Promise<void>;
  /** Present only when profiling is on. */
  readonly profile?: FrameProfiler | undefined;
}

/** One frame's native mutations, ready for `commitWithContext`; the facade sends them once. */
export interface DirectFramePayload {
  encoded: Uint8Array;
  /** Whether the frame carries native changes. */
  changed: boolean;
  /** The facade sets this when it hands the mutations to the native session; a repeat of the frame carries none. */
  submitted: boolean;
  /**
   * Where the overlays of this frame's tree go; every commit says it. The tree that React holds may
   * be ahead of what the engine has. Throws for an overlay that cannot be placed.
   */
  readonly overlayPlan: () => NativeOverlayPlan | null;
  /** The submission carrying this frame's mutations was refused before native admitted it: they are owed again. */
  readonly restore: () => void;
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
  /** The direct React source's host: its commits are the frame's native mutations. */
  readonly direct: DirectFrameHost;
  /** Optional invalidation seam for opaque controller/lifecycle state. */
  invalidate?: () => void;
  /** Wait for deferred source invalidations to notify subscribed hosts. */
  whenIdle?: () => Promise<void>;
  dispose(): void;
}

/** The per-app options of the native session. */
export type NativeSettings = Pick<
  NativeLoaderOptions,
  "renderer" | "log" | "splitFooterRows" | "terminalText" | "pixelLayout"
>;

/** Host options plus the frame producer the internal source host drives. */
export interface SourceAppOptions<State> extends SytuiAppOptions {
  readonly source: FrameSource<State>;
  /** The renderer and log settings this app's native session is created with. */
  readonly nativeSettings?: NativeSettings;
  /** Takes what an author's handler threw; absent when `strictHandlers` lets it end the app. */
  readonly onHandlerError?: HandlerErrorReporter | undefined;
  /** Internal: connects `<Scrollback>` and the auto-height footer to the split-footer host. */
  readonly inline?: InlineBridge;
  /** @internal What a running `sytui console` reads of this app. */
  readonly console?: AppConsole;
}
