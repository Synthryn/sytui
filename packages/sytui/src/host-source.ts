import type { SytuiAppOptions } from "./facade-types.ts";
import type {
  RenderContext,
  SytuiSourceChange,
  SytuiSourceChangeKind,
  UIElement,
} from "./public-types.ts";

/**
 * The host's internal frame producer: the facade renders the React root (or a
 * test fixture) through this contract. Applications author React trees and
 * never implement it.
 */
export interface FrameSource<State> {
  getSnapshot(): State;
  subscribe(listener: () => void): () => void;
  render(state: State, context?: RenderContext): UIElement;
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
