import type { DirectHandle } from "@sytui/react";
import type {
  DirectKeyEvent,
  DirectPointerEvent,
  DirectPressEvent,
  DirectStateEvent,
} from "../../direct-events.ts";

export type { DirectHandle };

/** `onPress`, `onPressStart`, `onPressEnd`: `pointerType` is `"keyboard"` for Enter/Space and `"mouse"` for a click. */
export type PressEvent = DirectPressEvent;

/** `onHoverStart`/`onHoverEnd`/`onFocus`/`onBlur`. `focusVisible` is set on focus events only. */
export type StateEvent = DirectStateEvent;

/** `onPointerDown/Move/Up/Cancel`: cell coordinates, window-relative and element-relative. */
export type PointerEvent = DirectPointerEvent;

/**
 * A key event for a component handler. Like React Aria, a handler that receives the
 * event stops it propagating unless it calls `continuePropagation()`.
 */
export interface KeyboardEvent extends DirectKeyEvent {
  /** Keeps the event travelling to ancestors after this handler. */
  continuePropagation(): void;
}
