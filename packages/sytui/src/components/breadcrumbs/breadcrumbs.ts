import { omitUndefined } from "../../runtime/optional.ts";
import { createElement, type ReactElement, type ReactNode, type Ref } from "react";
import type { Key, Node } from "react-stately";
import type { DirectHandle } from "../../react/index.ts";
import { LinkContext } from "../link/link.ts";
import type { CollectionSourceProps } from "../shared/collections/index.ts";
import { mirrorRow, useLocale } from "../shared/i18n.ts";
import { content, propsOf, useListCollectionState } from "../shared/list-collection.ts";
import {
  toIntrinsicProps,
  forwardedAttributes,
  useRenderProps,
  type ClassNameProp,
  type RenderValues,
  type StyleProp,
} from "../shared/props-render.ts";
import { provide, Provider } from "../shared/slots.ts";
import {
  BREADCRUMB_CLASS_NAME,
  type BreadcrumbProps,
  type BreadcrumbRenderProps,
} from "./breadcrumb.ts";
import { useRefProp } from "../shared/utils.ts";

export type BreadcrumbsRenderProps = RenderValues;

export interface BreadcrumbsProps<T = object> extends CollectionSourceProps<T> {
  id?: string;
  /** Disables every link of the trail. */
  isDisabled?: boolean;
  /** Runs with the key of a breadcrumb whose link is pressed (the current one cannot be). */
  onAction?: (key: Key) => void;
  /** Shown between breadcrumbs. Default `"›"`. */
  separator?: ReactNode;
  className?: ClassNameProp<BreadcrumbsRenderProps>;
  style?: StyleProp<BreadcrumbsRenderProps>;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  ref?: Ref<DirectHandle>;
}

/** A trail of steps, wrapping onto further lines; right-to-left mirrors each line. */
const BREADCRUMBS_CLASS_NAME = "flex flex-row flex-wrap gap-1";

const BREADCRUMB_SEPARATOR_CLASS_NAME = "text-muted-foreground";

function BreadcrumbItem(props: {
  node: Node<unknown>;
  isCurrent: boolean;
  isDisabled: boolean;
  onAction: ((key: Key) => void) | undefined;
}): ReactElement {
  const { node, isCurrent, isDisabled } = props;
  const { direction } = useLocale();
  const crumb = propsOf<BreadcrumbProps>(node);
  const values: BreadcrumbRenderProps = { isCurrent, isDisabled };
  const { children, ...resolved } = useRenderProps({
    ...forwardedAttributes(crumb),
    className: crumb.className,
    style: crumb.style,
    children: crumb.children,
    values,
    defaultClassName: mirrorRow(BREADCRUMB_CLASS_NAME, direction),
  });
  // The current step is where the user is: its link is marked and cannot be pressed.
  const link = provide(
    LinkContext,
    omitUndefined({
      "aria-current": isCurrent ? "page" : undefined,
      isDisabled: isDisabled || isCurrent,
      onPress: () => props.onAction?.(node.key),
    }),
  );
  return createElement(
    "div",
    toIntrinsicProps({
      ...resolved,
      ...(isCurrent ? { "data-current": "true" } : {}),
      role: "listitem",
    }),
    createElement(Provider, { values: [link] }, content(children)),
  );
}

function BreadcrumbsView<T>(props: BreadcrumbsProps<T>): ReactElement {
  const refProp = useRefProp(props);
  const { direction } = useLocale();
  const state = useListCollectionState<T>(props);
  const resolved = useRenderProps({
    ...forwardedAttributes(props),
    className: props.className,
    style: props.style,
    values: {},
    defaultClassName: mirrorRow(BREADCRUMBS_CLASS_NAME, direction),
  });
  const { children: _children, ...rest } = resolved;
  const nodes = [...state.collection].filter((node) => node.type === "item");
  const separator = props.separator ?? "›";
  const steps: ReactNode[] = [];
  nodes.forEach((node, index) => {
    const isCurrent = index === nodes.length - 1;
    steps.push(
      createElement(BreadcrumbItem, {
        key: node.key,
        node,
        isCurrent,
        isDisabled: props.isDisabled === true,
        onAction: props.onAction,
      }),
    );
    if (!isCurrent) {
      steps.push(
        createElement(
          "div",
          { key: `${String(node.key)}:separator`, className: BREADCRUMB_SEPARATOR_CLASS_NAME },
          content(separator),
        ),
      );
    }
  });
  return createElement(
    "div",
    toIntrinsicProps({
      id: props.id,
      "aria-label": props["aria-label"],
      "aria-labelledby": props["aria-labelledby"],
      "aria-describedby": props["aria-describedby"],
      ...rest,
      role: "navigation",
      ...refProp,
    }),
    ...steps,
  );
}

/**
 * The trail to the current page: static `Breadcrumb`s, or `items` with a function child. The last
 * step is the current one (`aria-current="page"`, its `Link` cannot be pressed); the others'
 * links are Tab stops that run `onAction` with the step's key.
 */
export function Breadcrumbs<T = object>(props: BreadcrumbsProps<T>): ReactElement {
  return createElement(BreadcrumbsView<T>, props);
}
