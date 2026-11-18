import { createElement, useContext, type ReactElement, type Ref } from "react";
import { content } from "../shared/list-collection.ts";
import type { Key } from "react-stately";
import type { DirectHandle } from "../../react/index.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { TabsContext } from "./tabs.ts";
import { useRefProp } from "../shared/utils.ts";

export type TabPanelRenderProps = RenderValues;

export interface TabPanelProps extends RenderProps<TabPanelRenderProps> {
  /** The `id` of the `Tab` this panel belongs to; without it the panel shows for whichever tab is selected. */
  id?: Key;
  ref?: Ref<DirectHandle>;
}

const TAB_PANEL_CLASS_NAME = "flex flex-col";

/**
 * The content of a tab: a `tabpanel` named by its tab that shows while the tab is selected and
 * is not mounted otherwise.
 */
export function TabPanel(props: TabPanelProps): ReactElement | null {
  const refProp = useRefProp(props);
  const tabs = useContext(TabsContext);
  if (tabs === null) throw new Error("A TabPanel belongs inside Tabs");
  const { selectedKey } = tabs;
  const { children, ...rest } = useRenderProps({
    ...props,
    values: {},
    defaultClassName: TAB_PANEL_CLASS_NAME,
  });
  if (selectedKey === null || (props.id !== undefined && props.id !== selectedKey)) return null;
  return createElement(
    "div",
    toIntrinsicProps({
      ...rest,
      id: tabs.idOf("panel", selectedKey),
      "aria-labelledby": tabs.idOf("tab", selectedKey),
      role: "tabpanel",
      ...refProp,
    }),
    content(children),
  );
}
