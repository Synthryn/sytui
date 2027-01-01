import type { ReactElement } from "react";
import type { Key } from "react-stately";
import { defineCollectionItem } from "../shared/collections/index.ts";
import type { RenderProps, RenderValues } from "../shared/props-render.ts";

export interface BreadcrumbRenderProps extends RenderValues {
  /** The last breadcrumb: where the user is now. */
  isCurrent: boolean;
  isDisabled: boolean;
}

export interface BreadcrumbProps extends RenderProps<BreadcrumbRenderProps> {
  /** The breadcrumb's key, passed to `onAction`; unique in the trail. */
  id?: Key;
  /** Not a prop: `onAction` of the `Breadcrumbs` runs with the key of the pressed step. */
  onClick?: "SyTUI has no onClick: use onAction on Breadcrumbs";
}

export const BREADCRUMB_CLASS_NAME = "flex flex-row";

/**
 * One step of a `Breadcrumbs` trail, usually holding a `Link`. The `Breadcrumbs` renders it:
 * this element only describes the step (its `id` is the key, its `children` the content), so it
 * is never mounted itself.
 */
export const Breadcrumb = defineCollectionItem(
  function Breadcrumb(_props: BreadcrumbProps): ReactElement | null {
    return null;
  },
  (props: BreadcrumbProps) => ({
    type: "item",
    key: props.id,
    props,
    rendered: props.children,
    // A step is never matched by typing, so it has no text value to warn about.
    textValue: "",
    hasChildNodes: false,
  }),
);
