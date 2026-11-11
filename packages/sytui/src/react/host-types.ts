import type { UIElementKind } from "../jsx/index.ts";

export type ReactPrimitiveType = Exclude<UIElementKind, "fragment">;

export interface ReactPrimitiveHandle {
  readonly kind: ReactPrimitiveType | "text";
  readonly id: string | null;
}

/**
 * Lets a root hold React's scheduled work until the host renders a frame.
 * While `active()`, scheduled work waits for `flush()`; `requestFrame()` asks
 * the host for that frame.
 */
export interface ReactHostFrameGate {
  active(): boolean;
  requestFrame(): void;
}
