import {
  holdScrolledFrame,
  stepSelectionScroll,
  type TextSelectionScroller,
} from "./text-selection-scroll.ts";
import {
  activateTextSelection,
  blurTextSelection,
  clearTextSelection,
  copyTextSelection,
  deactivateTextSelection,
  dispatchTextSelectionKeyboard,
  dispatchTextSelectionPointer,
  extendTextSelection,
  focusTextSelection,
  keyboardTextSelection,
  pointerTextSelection,
  selectTextSelection,
  setTextSelection,
  setTextSelectionFrame,
  setTextSelectionFrameSource,
  setTextSelectionGranularity,
  setTextSelectionSource,
} from "./text-selection-command.ts";
import { createTextSelectionRuntime, type TextSelectionRuntime } from "./text-selection-state.ts";
import type { TextSelectionFrame } from "./text-selection-frame.ts";
import {
  createTextSelectionSnapshot,
  disposeTextSelection,
  subscribeTextSelection,
  type TextSelectionControllerOptions,
  type TextSelectionDispatch,
  type TextSelectionGranularity,
  type TextSelectionKeyboardInput,
  type TextSelectionPoint,
  type TextSelectionPointerInput,
  type TextSelectionRange,
  type TextSelectionSnapshot,
} from "./text-selection-snapshot.ts";
import type { TextSelectionSourceLookup } from "./text-selection-source.ts";
import type { ControllerError, ControllerResult } from "./shared.ts";

export type { TextSelectionFrame } from "./text-selection-frame.ts";

/** Works on whole grapheme spans, so copy never splits a wide or combining glyph. */
export class TextSelectionController {
  readonly #state: TextSelectionRuntime;

  constructor(options: TextSelectionControllerOptions = {}) {
    this.#state = createTextSelectionRuntime(options);
  }

  get snapshot(): TextSelectionSnapshot {
    return createTextSelectionSnapshot(this.#state);
  }

  get frame(): TextSelectionFrame | null {
    return this.#state.frame;
  }

  get active(): boolean {
    return this.#state.active;
  }

  get focused(): boolean {
    return this.#state.focused;
  }

  get listenerFailure(): ControllerError | null {
    return this.#state.listenerFailure;
  }

  get disposed(): boolean {
    return this.#state.disposed;
  }

  focus(): TextSelectionSnapshot {
    return focusTextSelection(this.#state);
  }

  blur(): TextSelectionSnapshot {
    return blurTextSelection(this.#state);
  }

  activate(): TextSelectionSnapshot {
    return activateTextSelection(this.#state);
  }

  deactivate(): TextSelectionSnapshot {
    return deactivateTextSelection(this.#state);
  }

  subscribe(listener: (snapshot: TextSelectionSnapshot) => void): () => void {
    return subscribeTextSelection(this.#state, listener);
  }

  dispose(): ControllerResult<null> {
    return disposeTextSelection(this.#state);
  }

  setFrame(frame: TextSelectionFrame | null): TextSelectionSnapshot {
    return setTextSelectionFrame(this.#state, frame);
  }

  /**
   * Like `setFrame`, but reads and validates the frame only when something needs it (a pointer
   * gesture, a selection, `frame`). Hosts publishing a frame per commit should prefer it.
   */
  setFrameSource(source: () => TextSelectionFrame | null): TextSelectionSnapshot {
    return setTextSelectionFrameSource(this.#state, source);
  }

  /** Where copied text comes from; without it, it is read off the screen. */
  setSource(source: TextSelectionSourceLookup | undefined): void {
    setTextSelectionSource(this.#state, source);
  }

  /** The scroll areas a drag held outside one of them scrolls. */
  setScroller(scroller: TextSelectionScroller | undefined): void {
    this.#state.scroller = scroller;
  }

  /** Scrolls a drag held outside its scroll area by one step; false when there is none to take. */
  scrollDrag(): boolean {
    const pointer = this.#state.dragPointer;
    return pointer !== null && stepSelectionScroll(this.#state, pointer);
  }

  /** Keeps a frame published during a scrolled drag; false when the drag has not scrolled. */
  holdDragFrame(source: () => TextSelectionFrame | null): boolean {
    return holdScrolledFrame(this.#state, source);
  }

  setGranularity(granularity: TextSelectionGranularity): TextSelectionSnapshot {
    return setTextSelectionGranularity(this.#state, granularity);
  }

  setSelection(selection: TextSelectionRange | null): TextSelectionSnapshot {
    return setTextSelection(this.#state, selection);
  }

  clear(): TextSelectionSnapshot {
    return clearTextSelection(this.#state);
  }

  copy(): string {
    return copyTextSelection(this.#state);
  }

  select(point: TextSelectionPoint, granularity?: TextSelectionGranularity): TextSelectionSnapshot {
    return selectTextSelection(this.#state, point, granularity);
  }

  extend(point: TextSelectionPoint): TextSelectionSnapshot {
    return extendTextSelection(this.#state, point);
  }

  dispatchPointer(input: TextSelectionPointerInput): TextSelectionDispatch {
    return dispatchTextSelectionPointer(this.#state, input);
  }

  pointer(input: TextSelectionPointerInput): TextSelectionSnapshot {
    return pointerTextSelection(this.#state, input);
  }

  dispatchKeyboard(input: TextSelectionKeyboardInput): TextSelectionDispatch {
    return dispatchTextSelectionKeyboard(this.#state, input);
  }

  keyboard(input: TextSelectionKeyboardInput): TextSelectionSnapshot {
    return keyboardTextSelection(this.#state, input);
  }
}
