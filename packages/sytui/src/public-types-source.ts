import type { NativeAppliedCommit, NativeGeometryTarget } from "@sytui/host-node";
import type { RenderContext as JsxRenderContext } from "@sytui/jsx";

/** Host-neutral terminal viewport supplied to source renders. */
export interface UIViewport {
  readonly columns: number;
  readonly rows: number;
}

/** One accepted native scroll witness and its generation-bound owner target. */
export interface SytuiMeasuredScroll {
  readonly commit: NativeAppliedCommit;
  readonly target: NativeGeometryTarget;
}

/** Resolve measured scroll geometry for one canonical public decimal node id. */
export type SytuiMeasuredScrollLookup = (publicNodeId: string) => SytuiMeasuredScroll | null;

/**
 * Context supplied to high-level source renders. It extends the host-neutral
 * `@sytui/jsx` context with the applied-commit types, so `useRenderContext()`
 * from `@sytui/react` and a source `render` read the same fields.
 */
export interface RenderContext extends JsxRenderContext {
  readonly viewport: UIViewport;
  /**
   * Rust-applied scroll geometry from the latest accepted commit, resolved when
   * called; `null` until a commit matching the render's viewport and scene exists.
   */
  readonly measuredScrollFor?: SytuiMeasuredScrollLookup;
}

/** Familiar alias for callers that prefer an app-specific context name. */
export type AppRenderContext = RenderContext;

export type SytuiUIElementKind =
  | "custom-paint"
  | "custom-surface"
  | "fragment"
  | "input"
  | "overlay"
  | "portal"
  | "scroll-area"
  | "text"
  | "view";
export type SytuiUIPropValue =
  | boolean
  | bigint
  | null
  | number
  | string
  | Uint8Array
  | readonly SytuiUIPropValue[]
  | Readonly<{ readonly [key: string]: SytuiUIPropValue }>;

/** Child values accepted by facade-owned components before JSX normalization. */
export type UIChild = UIElement | boolean | null | number | string | bigint | readonly UIChild[];

/** Immutable element shape accepted by the facade's TSX and source APIs. */
export interface UIElement {
  readonly kind: SytuiUIElementKind;
  readonly key: string | null;
  readonly props: Readonly<{ readonly [key: string]: SytuiUIPropValue }>;
  readonly children: readonly UIElement[];
}

/** Typed component authoring function for custom facade-owned components. */
export type UIComponent<Props extends object = object> = (props: Props) => UIElement;

/** The bounded origin of one source scheduler invalidation. */
export type SytuiSourceChangeKind = "controller" | "local-action" | "source" | "stream";

/** One coalesced source change carried by an explicit commit. */
export interface SytuiSourceChange {
  readonly kind: SytuiSourceChangeKind;
  /** Optional stable source identity used to coalesce independent bridges. */
  readonly source?: string;
}

/** One published source invalidation commit. */
export interface SytuiSourceCommit {
  readonly revision: bigint;
  readonly changes: readonly SytuiSourceChange[];
}

/** Handle for one nested source transaction. */
export interface SytuiSourceTransaction {
  readonly id: bigint;
  readonly depth: number;
  readonly active: boolean;
  commit(): SytuiSourceCommit | null;
  cancel(): void;
  /** Alias for cancellation used by rollback-oriented callers. */
  rollback(): void;
}

/** The sole bounded invalidation authority for one source bridge. */
export interface SytuiSourceScheduler {
  readonly disposed: boolean;
  readonly pending: boolean;
  readonly revision: bigint;
  beginTransaction(onCancel?: () => void): SytuiSourceTransaction;
  transaction<Value>(run: () => Value): Value;
  /** Explicit spelling for transaction runners used by action bridges. */
  runTransaction<Value>(run: () => Value): Value;
  /** Alias for `transaction`, useful for local action batches. */
  batch<Value>(run: () => Value): Value;
  invalidate(change?: SytuiSourceChange | SytuiSourceChangeKind): void;
  flush(): SytuiSourceCommit | null;
  subscribe(listener: (commit: SytuiSourceCommit) => void): () => void;
  whenIdle(): Promise<void>;
  dispose(): void;
}

/** State source contract used by the high-level facade. */
export interface AppSource<State> {
  getSnapshot(): State;
  subscribe(listener: () => void): () => void;
  render(state: State, context?: RenderContext): UIElement;
  /** Optional invalidation seam for opaque controller/lifecycle state. */
  invalidate?: (change?: SytuiSourceChange | SytuiSourceChangeKind) => void;
  /** Wait for deferred source invalidations to notify subscribed hosts. */
  whenIdle?: () => Promise<void>;
  dispose(): void;
}
