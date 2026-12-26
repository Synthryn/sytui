import { omitUndefined } from "../../runtime/optional.ts";
import {
  createContext,
  createElement,
  useContext,
  useRef,
  type ReactElement,
  type Ref,
} from "react";
import { useToggleGroupState, type ToggleGroupState } from "../shared/lazy-stately.ts";
import { instanceOfHandle, type DirectHandle } from "../../react/index.ts";
import { SharedElementTransition } from "../shared-element-transition/index.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { mirrorRow, useLocale } from "../shared/i18n.ts";
import { InToolbarContext, useRovingFocus } from "../shared/roving-focus.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import { useMergedRefs } from "../shared/utils.ts";

export interface ToggleButtonGroupRenderProps extends RenderValues {
  isDisabled: boolean;
  orientation: "horizontal" | "vertical";
}

export interface ToggleButtonGroupProps extends RenderProps<ToggleButtonGroupRenderProps> {
  id?: string;
  /** `"single"` selects at most one button; its buttons are radios. Default `"single"`. */
  selectionMode?: "single" | "multiple";
  selectedKeys?: Iterable<string>;
  defaultSelectedKeys?: Iterable<string>;
  onSelectionChange?: (keys: Set<string>) => void;
  /** The last selected button cannot be toggled off. */
  disallowEmptySelection?: boolean;
  isDisabled?: boolean;
  /** Default `"horizontal"`. */
  orientation?: "horizontal" | "vertical";
  "aria-label"?: string;
  "aria-labelledby"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const ToggleButtonGroupContext = createSlotContext<ToggleButtonGroupProps, DirectHandle>();

/** The selection state the `ToggleButton`s of a group read; `null` outside a group. */
export const ToggleGroupStateContext = createContext<ToggleGroupState | null>(null);

const TOGGLE_BUTTON_GROUP_CLASS_NAMES = {
  horizontal: "flex flex-row gap-1",
  vertical: "flex flex-col gap-1",
} as const;

/** The keys the group holds, as strings: `ToggleButton`s are keyed by their `id`. */
function strings(keys: Set<string | number>): Set<string> {
  return new Set([...keys].map(String));
}

/** A radio entering by keyboard is the checked one. */
function isChecked(handle: DirectHandle): boolean {
  return instanceOfHandle(handle)?.props["aria-checked"] === true;
}

/** One Tab stop: arrow keys move between the buttons. Inside a `Toolbar`, its keys do. */
export function ToggleButtonGroup(props: ToggleButtonGroupProps): ReactElement {
  const [merged, ref] = useContextProps(props, ToggleButtonGroupContext);
  const orientation = merged.orientation ?? "horizontal";
  const { direction } = useLocale();
  const state = useToggleGroupState(
    omitUndefined({
      selectionMode: merged.selectionMode,
      selectedKeys: merged.selectedKeys,
      defaultSelectedKeys: merged.defaultSelectedKeys,
      disallowEmptySelection: merged.disallowEmptySelection,
      isDisabled: merged.isDisabled,
      onSelectionChange:
        merged.onSelectionChange === undefined
          ? undefined
          : (keys: Set<string | number>) => merged.onSelectionChange?.(strings(keys)),
    }),
  );
  const single = state.selectionMode === "single";
  const root = useRef<DirectHandle | null>(null);
  const rootRef = useMergedRefs<DirectHandle>(root, ref);
  const roving = useRovingFocus(root, orientation, single ? isChecked : undefined);
  const inToolbar = useContext(InToolbarContext);
  const values: ToggleButtonGroupRenderProps = { isDisabled: state.isDisabled, orientation };
  const resolved = useRenderProps({
    ...merged,
    values,
    defaultClassName: mirrorRow(TOGGLE_BUTTON_GROUP_CLASS_NAMES[orientation], direction),
  });
  return createElement(
    SharedElementTransition,
    null,
    createElement(
      ToggleGroupStateContext.Provider,
      { value: state },
      createElement(
        "div",
        toIntrinsicProps({
          id: merged.id,
          "aria-label": merged["aria-label"],
          "aria-labelledby": merged["aria-labelledby"],
          "aria-orientation": orientation,
          ...(state.isDisabled ? { isDisabled: true } : {}),
          ...resolved,
          ...(inToolbar ? {} : roving),
          role: single ? "radiogroup" : "group",
          ref: rootRef,
        }),
      ),
    ),
  );
}
