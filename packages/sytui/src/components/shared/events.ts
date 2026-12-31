import type { DirectHandle, DirectLayoutEvent } from "../../react/index.ts";
import type {
  DirectKeyEvent,
  DirectPointerEvent,
  DirectPressEvent,
  DirectStateEvent,
} from "../../direct-event-types.ts";

export type { DirectHandle };

/** `onPress`, `onPressStart`, `onPressEnd`: `pointerType` is `"keyboard"` for Enter/Space and `"mouse"` for a click. */
export type PressEvent = DirectPressEvent;

/** `onHoverStart`/`onHoverEnd`/`onFocus`/`onBlur`. `focusVisible` is set on focus events only. */
export type StateEvent = DirectStateEvent;

/** `onPointerDown/Move/Up/Cancel`: cell coordinates, window-relative and element-relative. */
export type PointerEvent = DirectPointerEvent;

/** `onLayoutChange`: border box, content box, scroll offset and extent, in cells, after an accepted commit changed any of them. */
export type LayoutEvent = DirectLayoutEvent;

/**
 * A key event for a component handler. Like React Aria, a handler that receives the
 * event stops it propagating unless it calls `continuePropagation()`. Its functions work when
 * taken out of the event.
 */
export interface KeyboardEvent extends DirectKeyEvent {
  preventDefault(this: void): void;
  stopPropagation(this: void): void;
  stopImmediatePropagation(this: void): void;
  /** Keeps the event travelling to ancestors after this handler. */
  continuePropagation(this: void): void;
}
