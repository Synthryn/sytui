import { createElement, useMemo, useRef, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "@sytui/react";
import { focusFirst, focusLast, focusNext, focusPrevious } from "../../direct-focus.ts";
import type { KeyboardEvent } from "../shared/events.ts";
import { useKeyboard } from "../shared/keyboard.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import { mergeRefs } from "../shared/utils.ts";

export interface ToolbarRenderProps extends RenderValues {
  orientation: "horizontal" | "vertical";
}

export interface ToolbarProps extends RenderProps<ToolbarRenderProps> {
  id?: string;
  /** Default `"horizontal"`: Left and Right move focus; `"vertical"` uses Up and Down. */
  orientation?: "horizontal" | "vertical";
  /** A toolbar publishes to accessibility only with a name. */
  "aria-label"?: string;
  "aria-labelledby"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const ToolbarContext = createSlotContext<ToolbarProps, DirectHandle>();

export const TOOLBAR_CLASS_NAMES = {
  horizontal: "flex flex-row gap-1",
  vertical: "flex flex-col gap-1",
} as const;

const ARROWS = {
  horizontal: { next: "arrowright", previous: "arrowleft" },
  vertical: { next: "arrowdown", previous: "arrowup" },
} as const;

/**
 * A `toolbar` whose controls share one Tab stop's worth of travel: the arrow keys of its
 * orientation move focus between them (wrapping), and Tab leaves the toolbar from either end.
 */
export function Toolbar(props: ToolbarProps): ReactElement {
  const [merged, ref] = useContextProps(props, props.ref, ToolbarContext);
  const orientation = merged.orientation ?? "horizontal";
  const root = useRef<DirectHandle | null>(null);
  const rootRef = useMemo(() => mergeRefs<DirectHandle>(root, ref), [ref]);
  const { keyboardProps } = useKeyboard({
    onKeyDown: (event: KeyboardEvent) => {
      const toolbar = root.current;
      const key = event.key.toLowerCase();
      const arrows = ARROWS[orientation];
      const shift = key === "previous" || event.modifiers.includes("shift");
      event.continuePropagation();
      if (toolbar === null || event.modifiers.some((name) => name !== "shift")) return;
      if (key === "tab" || key === "previous") {
        // Focus the end Tab would leave from, then let the host's own Tab step past it.
        if (shift) focusFirst(toolbar);
        else focusLast(toolbar);
        return;
      }
      // Arrow keys belong to a text field's caret.
      if (event.target.kind === "input" || event.modifiers.length > 0) return;
      if (key !== arrows.next && key !== arrows.previous) return;
      event.preventDefault();
      const walk = key === arrows.next ? focusNext : focusPrevious;
      walk(toolbar, { wrap: true });
    },
  });
  const resolved = useRenderProps({
    ...merged,
    values: { orientation },
    defaultClassName: TOOLBAR_CLASS_NAMES[orientation],
  });
  return createElement(
    "view",
    toIntrinsicProps({
      id: merged.id,
      "aria-label": merged["aria-label"],
      "aria-labelledby": merged["aria-labelledby"],
      "aria-orientation": orientation,
      ...resolved,
      ...keyboardProps,
      role: "toolbar",
      ref: rootRef,
    }),
  );
}
