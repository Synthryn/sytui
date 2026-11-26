import { createElement, useContext, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { content } from "../shared/list-collection.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { DisclosurePanelContext } from "./disclosure.ts";
import { useRefProp } from "../shared/utils.ts";

export type DisclosurePanelRenderProps = RenderValues;

export interface DisclosurePanelProps extends RenderProps<DisclosurePanelRenderProps> {
  /** Default `"group"`. */
  role?: "group" | "region";
  ref?: Ref<DirectHandle>;
}

const DISCLOSURE_PANEL_CLASS_NAME = "flex flex-col pl-[3ch]";

/** The content a `Disclosure` shows while expanded; collapsed, it is not mounted. */
export function DisclosurePanel(props: DisclosurePanelProps): ReactElement | null {
  const refProp = useRefProp(props);
  const disclosure = useContext(DisclosurePanelContext);
  if (disclosure === null) throw new Error("A DisclosurePanel belongs inside a Disclosure");
  const { children, ...resolved } = useRenderProps({
    ...props,
    values: {},
    defaultClassName: DISCLOSURE_PANEL_CLASS_NAME,
  });
  if (!disclosure.isExpanded) return null;
  return createElement(
    "div",
    toIntrinsicProps({
      ...resolved,
      id: disclosure.panelId,
      "aria-labelledby": disclosure.triggerId,
      role: props.role ?? "group",
      ...refProp,
    }),
    content(children),
  );
}
