import { omitUndefined } from "../../runtime/optional.ts";
import {
  createElement,
  useContext,
  useLayoutEffect,
  useMemo,
  type ReactElement,
  type Ref,
} from "react";
import { useTabListState } from "../shared/lazy-stately.ts";
import type { Key, ListState, Node } from "react-stately";
import type { DirectHandle } from "../../react/index.ts";
import {
  assertUniqueKeys,
  useCollectionSource,
  type CollectionSelectionManager,
  type CollectionSourceProps,
} from "../shared/collections/index.ts";
import { mirrorRow, useLocale } from "../shared/i18n.ts";
import { content, propsOf, useListBehavior, useListItem } from "../shared/list-collection.ts";
import { selectionScope } from "../shared/selection-scope.ts";
import {
  toIntrinsicProps,
  forwardedAttributes,
  useRenderProps,
  type ClassNameProp,
  type RenderValues,
  type StyleProp,
} from "../shared/props-render.ts";
import { TAB_CLASS_NAME, type TabProps } from "./tab.ts";
import { TabsContext, type TabsValue } from "./tabs.ts";

export interface TabListRenderProps extends RenderValues {
  orientation: "horizontal" | "vertical";
}

export interface TabListProps<T = object> extends CollectionSourceProps<T> {
  className?: ClassNameProp<TabListRenderProps>;
  style?: StyleProp<TabListRenderProps>;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  ref?: Ref<DirectHandle>;
}

const TAB_LIST_CLASS_NAMES = {
  horizontal: "flex flex-row gap-1",
  vertical: "flex flex-col",
} as const;

/** The manager as a disabled `TabList` sees it: every tab is disabled and none can be selected. */
function disabledManager(manager: CollectionSelectionManager): CollectionSelectionManager {
  return new Proxy(manager, {
    get: (target, name) => {
      if (name === "isDisabled") return () => true;
      if (name === "canSelectItem") return () => false;
      const value: unknown = Reflect.get(target, name);
      return value;
    },
  });
}

function TabRow(props: {
  node: Node<unknown>;
  state: ListState<unknown>;
  tabs: TabsValue;
  isDisabled: boolean;
  tabStopKey: Key | null;
  itemRef: Ref<DirectHandle>;
  onFocusedLayout: () => void;
}): ReactElement {
  const { node, state, tabs } = props;
  const tabProps = propsOf<TabProps>(node);
  const manager = useMemo(
    () => (props.isDisabled ? disabledManager(state.selectionManager) : state.selectionManager),
    [props.isDisabled, state.selectionManager],
  );
  const item = useListItem({
    manager,
    node,
    props: tabProps,
    isTabStop: props.tabStopKey === node.key,
    ref: props.itemRef,
    onFocusedLayout: props.onFocusedLayout,
    defaultClassName: TAB_CLASS_NAME,
  });
  const { children, ...resolved } = item.resolved;
  return createElement(
    "div",
    toIntrinsicProps({
      ...item.hostProps,
      "aria-label": tabProps["aria-label"],
      "aria-selected": item.values.isSelected,
      ...resolved,
      id: tabs.idOf("tab", node.key),
      role: "tab",
      ref: item.ref,
    }),
    selectionScope(item.values.isSelected, content(children)),
  );
}

function TabListView<T extends object>(props: {
  props: TabListProps<T>;
  tabs: TabsValue;
}): ReactElement {
  const { props: merged, tabs } = props;
  const settings = tabs.props;
  const { orientation } = tabs;
  const { direction } = useLocale();
  const source = useCollectionSource<T>(merged);
  // Automatic activation is "selection follows focus", which the collection does for `replace`.
  const options = {
    ...source,
    selectedKey: settings.selectedKey,
    defaultSelectedKey: settings.defaultSelectedKey,
    onSelectionChange: settings.onSelectionChange,
    disabledKeys: settings.disabledKeys,
    isDisabled: settings.isDisabled,
    selectionBehavior: settings.keyboardActivation === "manual" ? "toggle" : "replace",
  };
  const state = useTabListState<T>(omitUndefined(options));
  useMemo(() => assertUniqueKeys(state.collection), [state.collection]);
  const { publish } = tabs;
  const { selectedKey } = state;
  // The panels show the selected tab: the list says which it is, defaults included.
  useLayoutEffect(() => publish(selectedKey), [publish, selectedKey]);
  const behavior = useListBehavior(
    state,
    omitUndefined({
      orientation,
      shouldFocusWrap: true,
      ref: merged.ref,
    }),
  );
  const values: TabListRenderProps = { orientation };
  const resolved = useRenderProps({
    ...forwardedAttributes(merged),
    className: merged.className,
    style: merged.style,
    values,
    defaultClassName: mirrorRow(TAB_LIST_CLASS_NAMES[orientation], direction),
  });
  const { children: _children, ...rest } = resolved;
  const rows: ReactElement[] = [];
  for (const node of state.collection) {
    if (node.type !== "item") continue;
    rows.push(
      createElement(TabRow, {
        key: node.key,
        node,
        state,
        tabs,
        isDisabled: settings.isDisabled === true,
        tabStopKey: behavior.tabStopKey,
        itemRef: behavior.itemRef(node.key),
        onFocusedLayout: behavior.onFocusedLayout,
      }),
    );
  }
  return createElement(
    "div",
    toIntrinsicProps({
      "aria-label": merged["aria-label"],
      "aria-labelledby": merged["aria-labelledby"],
      "aria-describedby": merged["aria-describedby"],
      "aria-orientation": orientation,
      ...rest,
      ...behavior.collectionProps,
      role: "tablist",
      ref: behavior.rootRef,
    }),
    ...rows,
  );
}

/**
 * The tabs of a `Tabs`: static `Tab`s, or `items` with a function child. Tab reaches the
 * selected tab; the arrow keys of the orientation (mirrored in right-to-left) move between tabs
 * and wrap, Home and End jump to the ends. With automatic activation focus selects.
 */
export function TabList<T extends object = object>(props: TabListProps<T>): ReactElement {
  const tabs = useContext(TabsContext);
  if (tabs === null) throw new Error("A TabList belongs inside Tabs");
  return createElement(TabListView<T>, { props, tabs });
}
