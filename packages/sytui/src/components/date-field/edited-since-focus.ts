import { useLayoutEffect, useRef } from "react";
import { useEvent } from "../shared/utils.ts";

export interface EditedSinceFocus {
  /** Focus came in; a move between the parts keeps the first snapshot. */
  readonly enter: () => void;
  /** Focus left: whether `shown` changed while it was inside, even if it changed back. */
  readonly leave: () => boolean;
  /** Forget the edits so far: the value shown next is the starting one. */
  readonly forget: () => void;
}

/**
 * Whether the value written as `shown` was edited while it held focus. An empty field judges itself
 * on blur only then: tabbing through a required one shows no error, as in a browser.
 */
export function useEditedSinceFocus(shown: string): EditedSinceFocus {
  const atFocus = useRef<string | null>(null);
  const edited = useRef(false);
  useLayoutEffect(() => {
    if (atFocus.current !== null && atFocus.current !== shown) edited.current = true;
  }, [shown]);
  const enter = useEvent((): void => {
    atFocus.current ??= shown;
  });
  const leave = useEvent((): boolean => {
    const changed = edited.current || (atFocus.current !== null && atFocus.current !== shown);
    atFocus.current = null;
    edited.current = false;
    return changed;
  });
  const forget = useEvent((): void => {
    atFocus.current = null;
    edited.current = false;
  });
  return { enter, leave, forget };
}
