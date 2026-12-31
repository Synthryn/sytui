import type { RenderContext as JsxRenderContext } from "./jsx/index.ts";

/** Host-neutral terminal viewport supplied to source renders. */
export interface UIViewport {
  readonly columns: number;
  readonly rows: number;
}

/**
 * Context supplied to high-level source renders: what `useRenderContext()` returns and a source
 * `render` reads.
 */
export interface RenderContext extends JsxRenderContext {
  readonly viewport: UIViewport;
}

export type AppRenderContext = RenderContext;

export type SytuiUIElementKind =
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
  /** Alias for `cancel`. */
  rollback(): void;
}

/** The bounded invalidation scheduler of one source bridge. */
export interface SytuiSourceScheduler {
  readonly disposed: boolean;
  readonly pending: boolean;
  readonly revision: bigint;
  beginTransaction(onCancel?: () => void): SytuiSourceTransaction;
  transaction<Value>(run: () => Value): Value;
  /** Alias for `transaction`. */
  runTransaction<Value>(run: () => Value): Value;
  /** Alias for `transaction`. */
  batch<Value>(run: () => Value): Value;
  invalidate(change?: SytuiSourceChange | SytuiSourceChangeKind): void;
  flush(): SytuiSourceCommit | null;
  subscribe(listener: (commit: SytuiSourceCommit) => void): () => void;
  whenIdle(): Promise<void>;
  dispose(): void;
}
