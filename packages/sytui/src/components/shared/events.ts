import type { DirectHandle, DirectLayoutEvent } from "../../react/index.ts";
import type {
  DirectKeyEvent,
  DirectPointerEvent,
  DirectPressEvent,
  DirectStateEvent,
} from "../../direct-events.ts";

export type { DirectHandle };

/** `onPress`, `onPressStart`, `onPressEnd`: `pointerType` is `"keyboard"` for Enter/Space, `"mouse"` for a click, or `"touch"` for a touch press. */
export type PressEvent = DirectPressEvent;

/** `onHoverStart`/`onHoverEnd`/`onFocus`/`onBlur`. `focusVisible` is set on focus events only. */
export type StateEvent = DirectStateEvent;

/** `onPointerDown/Move/Up/Cancel`: cell coordinates, window-relative and element-relative. */
export type PointerEvent = DirectPointerEvent;

/** `onLayoutChange`: border box, content box, scroll offset and extent, in cells, after an accepted commit changed any of them. */
export type LayoutEvent = DirectLayoutEvent;

/**
 * A key event for a component handler. Like React Aria, a handler that receives the
 * event stops it propagating unless it calls `continuePropagation()`.
 */
export interface KeyboardEvent extends DirectKeyEvent {
  /** Keeps the event travelling to ancestors after this handler. */
  continuePropagation(): void;
}
