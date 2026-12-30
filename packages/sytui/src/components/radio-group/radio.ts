import { radioMark } from "../shared/selection-marks.ts";
import {
  createContext,
  createElement,
  useContext,
  useLayoutEffect,
  type ReactElement,
  type Ref,
} from "react";
import type { RadioGroupState } from "react-stately/useRadioGroupState";
import type { DirectHandle } from "../../react/index.ts";
import {
  SELECTION_GLYPHS,
  useSelectionControl,
  useSelectionRoot,
  useStateMarker,
  type SelectionGlyphSet,
  type SelectionInteractionProps,
} from "../shared/selection-control.ts";
import type { KeyboardEvent, PressEvent, StateEvent } from "../shared/events.ts";
import type { RenderProps, RenderValues } from "../shared/props-render.ts";
import { useLocale } from "../shared/i18n.ts";
import { useAscii, useDrawing } from "../../react/root-context.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import { chain } from "../shared/utils.ts";

export interface RadioRenderProps extends RenderValues {
  isSelected: boolean;
  isHovered: boolean;
  isPressed: boolean;
  isFocused: boolean;
  isFocusVisible: boolean;
  isDisabled: boolean;
  isReadOnly: boolean;
  isInvalid: boolean;
  isRequired: boolean;
}

export interface RadioProps extends SelectionInteractionProps, RenderProps<RadioRenderProps> {
  id?: string;
  /** What the group's `value` becomes when this radio is selected. */
  value: string;
  isDisabled?: boolean;
  /** Takes focus when it mounts. */
  autoFocus?: boolean;
  /** Keeps it focusable by ref but off the Tab walk. */
  excludeFromTabOrder?: boolean;
  onPress?: (event: PressEvent) => void;
  /** Which default glyphs draw the radio. */
  glyphs?: SelectionGlyphSet;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const RadioContext = createSlotContext<RadioProps, DirectHandle>();

/** The state of the enclosing `RadioGroup`, which owns the selection of its radios. */
export const RadioGroupStateContext = createContext<RadioGroupState | null>(null);

/** What the radios of a group share for roving focus: who they are and how focus moves between them. */
export interface RadioRoving {
  /** The value of each radio's host element, filled by the radios themselves. */
  readonly values: WeakMap<DirectHandle, string>;
  /** Moves focus to the next (or previous) enabled radio of the group, wrapping; returns the radio focused. */
  move(forward: boolean): DirectHandle | null;
}

export const RadioRovingContext = createContext<RadioRoving | null>(null);

/** Default utilities (theme tokens only). */
const RADIO_CLASS_NAME =
  "relative flex flex-row items-center gap-1 text-foreground data-[invalid]:text-destructive data-[disabled]:text-muted-foreground data-[invalid]:data-[disabled]:text-muted-foreground";

const FORWARD_KEYS: ReadonlySet<string> = new Set(["arrowdown", "arrowright", "down", "right"]);
const BACKWARD_KEYS: ReadonlySet<string> = new Set(["arrowup", "arrowleft", "up", "left"]);

/** One choice of a `RadioGroup`; Space or a click selects it, the arrow keys move between radios. */
export function Radio(props: RadioProps): ReactElement {
  const [merged, ref] = useContextProps(props, RadioContext);
  const state = useContext(RadioGroupStateContext);
  const roving = useContext(RadioRovingContext);
  const rtl = useLocale().direction === "rtl";
  if (state === null || roving === null) throw new Error("A Radio must be inside a RadioGroup");
  const { value } = merged;
  const isDisabled = merged.isDisabled === true || state.isDisabled;
  const isSelected = state.selectedValue === value;
  // Tab visits the selected radio, or while none is selected the one focused last (initially all, so Tab lands on the first).
  const isTabStop =
    state.selectedValue === null
      ? state.lastFocusedValue === null || state.lastFocusedValue === value
      : isSelected;
  const onFocus = (): void => state.setLastFocusedValue(value);
  const onKeyDown = (event: KeyboardEvent): void => {
    const key = event.key.toLowerCase();
    // Right-to-left locales swap the horizontal arrows only.
    const flipped =
      rtl && (key === "arrowright" || key === "right" || key === "arrowleft" || key === "left");
    const forward = FORWARD_KEYS.has(key) !== flipped;
    if (!FORWARD_KEYS.has(key) && !BACKWARD_KEYS.has(key)) return;
    // The group used the arrow: an enclosing toolbar must not move focus with it too.
    event.stopPropagation();
    // No preventDefault: the host publishes focus changes (and the focus ring) only for keys it routes.
    const target = roving.move(forward);
    const next = target === null ? undefined : roving.values.get(target);
    if (next !== undefined) state.setSelectedValue(next);
  };
  const control = useSelectionControl({
    props: {
      ...merged,
      excludeFromTabOrder: merged.excludeFromTabOrder === true || !isTabStop,
      onFocus: chain<[StateEvent]>(onFocus, merged.onFocus),
      onKeyDown: chain<[KeyboardEvent]>(onKeyDown, merged.onKeyDown),
    },
    isDisabled,
    onActivate: () => state.setSelectedValue(value),
    ref,
  });
  useLayoutEffect(() => {
    const handle = control.handle.current;
    if (handle !== null) roving.values.set(handle, value);
  });
  const values: RadioRenderProps = {
    isSelected,
    isHovered: control.isHovered,
    isPressed: control.isPressed,
    isFocused: control.isFocused,
    isFocusVisible: control.isFocusVisible,
    isDisabled,
    isReadOnly: state.isReadOnly,
    isInvalid: state.isInvalid,
    isRequired: state.isRequired,
  };
  const drawing = useDrawing();
  const ascii = useAscii();
  const glyphSet = merged.glyphs ?? (ascii ? "ascii" : "unicode");
  const glyphs = SELECTION_GLYPHS[glyphSet];
  const tone = isDisabled
    ? "text-muted-foreground"
    : state.isInvalid
      ? "text-destructive"
      : isSelected
        ? "text-primary"
        : "text-foreground";
  return useSelectionRoot({
    role: "radio",
    props: merged,
    values,
    // On pixels the mark wears a ring; an underline there would run through its dot.
    defaultClassName:
      drawing === "cells" ? `${RADIO_CLASS_NAME} data-[focus-visible]:underline` : RADIO_CLASS_NAME,
    indicator:
      glyphSet === "ascii"
        ? createElement(
            "span",
            { key: "indicator", className: tone },
            isSelected ? glyphs.radioOn : glyphs.radioOff,
          )
        : radioMark(values, drawing),
    control,
    marker: useStateMarker(false, state.isInvalid),
    isSelected,
    indicatorRadius: "rounded-md",
    state: {
      "aria-checked": isSelected,
      ...(state.isReadOnly ? { "aria-readonly": true } : {}),
      ...(state.isRequired ? { "aria-required": true } : {}),
      ...(state.isInvalid ? { isInvalid: true } : {}),
    },
  });
}
