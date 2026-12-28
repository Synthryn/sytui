import { createContext, useRef } from "react";
import { focusReveals } from "../../direct-event-records.ts";
import type { DirectHandle } from "../../react/index.ts";
import type { KeyboardEvent, StateEvent } from "./events.ts";
import { inNestedOverlay, useFocusManagerRef } from "./focus-scope.ts";
import { useLocale } from "./i18n.ts";
import { useKeyboard } from "./keyboard.ts";
import { useEvent } from "./utils.ts";

/** True inside a `Toolbar`, whose keys already cover every control under it. */
export const InToolbarContext = createContext(false);

const RTL_ARROWS = { next: "arrowleft", previous: "arrowright" } as const;

const ARROWS = {
  horizontal: { next: "arrowright", previous: "arrowleft" },
  vertical: { next: "arrowdown", previous: "arrowup" },
} as const;

/**
 * One Tab stop for the controls under `root`: the arrow keys of `orientation` move between them,
 * Tab leaves, and a keyboard entry returns to the last one, or to the one `entry` accepts.
 */
export function useRovingFocus(
  root: { readonly current: DirectHandle | null },
  orientation: "horizontal" | "vertical",
  entry?: (handle: DirectHandle) => boolean,
) {
  const { direction } = useLocale();
  const focus = useFocusManagerRef(root);
  // The control that held focus when it left the group: Tab comes back to it.
  const last = useRef<DirectHandle | null>(null);
  const onBlurWithin = useEvent((event: StateEvent): void => {
    if (!inNestedOverlay(root.current, event.target)) last.current = event.target;
  });
  const onFocusWithin = useEvent((event: StateEvent): void => {
    // Only a keyboard entry moves focus; a click focuses what it hit.
    if (event.focusVisible !== true || inNestedOverlay(root.current, event.target)) return;
    if (entry !== undefined && focus.focusFirst({ accept: entry }) !== null) return;
    const remembered = last.current;
    if (remembered === null || event.target === remembered) return;
    focus.focusFirst({ accept: (handle) => handle === remembered });
  });
  const { keyboardProps } = useKeyboard({
    onKeyDown: (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      // A right-to-left locale walks a horizontal group from the right.
      const arrows =
        direction === "rtl" && orientation === "horizontal" ? RTL_ARROWS : ARROWS[orientation];
      const shift = event.modifiers.includes("shift");
      event.continuePropagation();
      if (event.modifiers.some((name) => name !== "shift")) return;
      // A control that used the key keeps it, and an open overlay owns its own keys.
      if (event.defaultPrevented || inNestedOverlay(root.current, event.target)) return;
      if (key === "tab") {
        if (focusReveals.has(event)) return;
        // Focus the end Tab would leave from, then let the host's own Tab step past it.
        if (shift) focus.focusFirst();
        else focus.focusLast();
        return;
      }
      // Arrow keys belong to a text field's caret.
      if (event.target.kind === "input" || event.modifiers.length > 0) return;
      if (key !== arrows.next && key !== arrows.previous) return;
      event.preventDefault();
      if (key === arrows.next) focus.focusNext({ wrap: true });
      else focus.focusPrevious({ wrap: true });
    },
  });
  return { ...keyboardProps, onFocusWithin, onBlurWithin };
}
