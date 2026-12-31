import type { UIElement, UIElementKind, UIPropValue } from "./jsx/index.ts";

export type { AppRenderContext, RenderContext, UIChild, UIElement, UIViewport } from "./jsx/index.ts";

export type SytuiUIElementKind = UIElementKind;
export type SytuiUIPropValue = UIPropValue;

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
