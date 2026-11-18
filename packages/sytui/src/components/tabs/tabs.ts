import { createContext, createElement, useId, useState, type ReactElement, type Ref } from "react";
import type { Key } from "react-stately";
import type { DirectHandle } from "../../react/index.ts";
import { SharedElementTransition } from "../shared-element-transition/index.ts";
import { mirrorRow, useLocale } from "../shared/i18n.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { useRefProp } from "../shared/utils.ts";

export interface TabsRenderProps extends RenderValues {
  orientation: "horizontal" | "vertical";
}

export interface TabsProps extends RenderProps<TabsRenderProps> {
  id?: string;
  /** Default `"horizontal"`: the tabs sit above their panel and Left and Right move between them; `"vertical"` puts them beside it and uses Up and Down. */
  orientation?: "horizontal" | "vertical";
  /** `"automatic"` (default) selects a tab when it takes focus; `"manual"` selects on Enter, Space or a press. */
  keyboardActivation?: "automatic" | "manual";
  /** The key of the selected tab (controlled). */
  selectedKey?: Key;
  /** The key of the initially selected tab (uncontrolled); default the first enabled tab. */
  defaultSelectedKey?: Key;
  onSelectionChange?: (key: Key) => void;
  /** Tabs that cannot be focused or selected. */
  disabledKeys?: Iterable<Key>;
  /** Every tab is disabled: the selection shows but nothing can be chosen. */
  isDisabled?: boolean;
  ref?: Ref<DirectHandle>;
}

/** What a `TabList` and its `TabPanel`s read from their `Tabs`. */
export interface TabsValue {
  props: TabsProps;
  orientation: "horizontal" | "vertical";
  /** The selected tab's key: the `TabList` publishes it after it selects the default. */
  selectedKey: Key | null;
  publish: (key: Key | null) => void;
  /** The element id of the tab (`kind` `"tab"`) or panel with key `key`; they name each other. */
  idOf: (kind: "tab" | "panel", key: Key) => string;
}

export const TabsContext = createContext<TabsValue | null>(null);

const TABS_CLASS_NAMES = {
  horizontal: "flex flex-col gap-1",
  vertical: "flex flex-row gap-1",
} as const;

/**
 * A set of tabs and their panels: a `TabList` of `Tab`s and a `TabPanel` per tab, of which the
 * selected one shows. It owns the selection; the list owns the keyboard.
 */
export function Tabs(props: TabsProps): ReactElement {
  const refProp = useRefProp(props);
  const orientation = props.orientation ?? "horizontal";
  const { direction } = useLocale();
  const generated = useId();
  const base = props.id ?? generated;
  const [published, publish] = useState<Key | null>(
    props.selectedKey ?? props.defaultSelectedKey ?? null,
  );
  const value: TabsValue = {
    props,
    orientation,
    selectedKey: props.selectedKey ?? published,
    publish,
    // `aria-labelledby` splits on spaces, so a key with one is encoded.
    idOf: (kind, key) => `${base}-${kind}-${encodeURIComponent(String(key))}`,
  };
  const resolved = useRenderProps({
    ...props,
    values: { orientation },
    defaultClassName: mirrorRow(TABS_CLASS_NAMES[orientation], direction),
  });
  return createElement(
    SharedElementTransition,
    null,
    createElement(
      TabsContext.Provider,
      { value },
      createElement("div", toIntrinsicProps({ ...resolved, id: props.id, ...refProp })),
    ),
  );
}
