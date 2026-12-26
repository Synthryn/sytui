import { createElement, useRef, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { focusReveals } from "../../direct-event-records.ts";
import type { KeyboardEvent, StateEvent } from "../shared/events.ts";
import { useFocusManagerRef } from "../shared/focus-scope.ts";
import { useKeyboard } from "../shared/keyboard.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { mirrorRow, useLocale } from "../shared/i18n.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import { useEvent, useMergedRefs } from "../shared/utils.ts";
import { ControlSizeContext, useControl, type ControlSize } from "../shared/control.ts";

export interface ToolbarRenderProps extends RenderValues {
  orientation: "horizontal" | "vertical";
}

export interface ToolbarProps extends RenderProps<ToolbarRenderProps> {
  id?: string;
  /** Default `"horizontal"`: Left and Right move focus; `"vertical"` uses Up and Down. */
  orientation?: "horizontal" | "vertical";
  /** A toolbar publishes to accessibility only with a name. */
  /** One size for every control in the bar; a control's own `size` wins. */
  size?: ControlSize;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const ToolbarContext = createSlotContext<ToolbarProps, DirectHandle>();

const TOOLBAR_CLASS_NAMES = {
  horizontal: "flex flex-row items-center gap-1",
  vertical: "flex flex-col gap-1",
} as const;

const RTL_ARROWS = { next: "arrowleft", previous: "arrowright" } as const;

const ARROWS = {
  horizontal: { next: "arrowright", previous: "arrowleft" },
  vertical: { next: "arrowdown", previous: "arrowup" },
} as const;

/** Arrow keys move between the controls; Tab leaves the toolbar and returns to the last one. */
export function Toolbar(props: ToolbarProps): ReactElement {
  const [merged, ref] = useContextProps(props, ToolbarContext);
  const orientation = merged.orientation ?? "horizontal";
  const { direction } = useLocale();
  const root = useRef<DirectHandle | null>(null);
  const rootRef = useMergedRefs<DirectHandle>(root, ref);
  const focus = useFocusManagerRef(root);
  // The control that held focus when it left the toolbar: Tab comes back to it.
  const last = useRef<DirectHandle | null>(null);
  const onBlurWithin = useEvent((event: StateEvent): void => {
    last.current = event.target;
  });
  const onFocusWithin = useEvent((event: StateEvent): void => {
    const remembered = last.current;
    // Only a keyboard entry lands on an end control; a click focuses what it hit.
    if (remembered === null || event.focusVisible !== true || event.target === remembered) return;
    focus.focusFirst({ accept: (handle) => handle === remembered });
  });
  const { keyboardProps } = useKeyboard({
    onKeyDown: (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      // A right-to-left locale walks a horizontal toolbar from the right.
      const arrows =
        direction === "rtl" && orientation === "horizontal" ? RTL_ARROWS : ARROWS[orientation];
      const shift = event.modifiers.includes("shift");
      event.continuePropagation();
      if (event.modifiers.some((name) => name !== "shift")) return;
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
  const { size } = useControl(merged.size);
  const resolved = useRenderProps({
    ...merged,
    values: { orientation },
    defaultClassName: mirrorRow(TOOLBAR_CLASS_NAMES[orientation], direction),
  });
  const bar = createElement(
    "div",
    toIntrinsicProps({
      id: merged.id,
      "aria-label": merged["aria-label"],
      "aria-labelledby": merged["aria-labelledby"],
      "aria-orientation": orientation,
      ...resolved,
      ...keyboardProps,
      onFocusWithin,
      onBlurWithin,
      role: "toolbar",
      ref: rootRef,
    }),
  );
  return createElement(ControlSizeContext.Provider, { value: size }, bar);
}
