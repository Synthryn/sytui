import { watchHandlerProps } from "../../handler-errors.ts";
import { createContext, createElement, type ReactElement, type Ref } from "react";
import { useDisclosureGroupState } from "../shared/lazy-stately.ts";
import type { DisclosureGroupState, Key } from "react-stately";
import type { DirectHandle } from "../../react/index.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { useRefProp } from "../shared/utils.ts";

export interface DisclosureGroupRenderProps extends RenderValues {
  isDisabled: boolean;
}

export interface DisclosureGroupProps extends RenderProps<DisclosureGroupRenderProps> {
  id?: string;
  /** Several disclosures can be open at once. Default: opening one closes the others. */
  allowsMultipleExpanded?: boolean;
  /** Disables every disclosure of the group. */
  isDisabled?: boolean;
  /** The keys (the `id`s) of the open disclosures (controlled). */
  expandedKeys?: Iterable<Key>;
  /** The keys of the disclosures open at first (uncontrolled). */
  defaultExpandedKeys?: Iterable<Key>;
  onExpandedChange?: (keys: Set<Key>) => void;
  ref?: Ref<DirectHandle>;
}

/** The expansion state a `Disclosure` inside a `DisclosureGroup` reads and writes by its `id`. */
export const DisclosureGroupStateContext = createContext<DisclosureGroupState | null>(null);

const DISCLOSURE_GROUP_CLASS_NAME = "flex flex-col gap-1";

/**
 * A stack of `Disclosure`s that open together or one at a time (`allowsMultipleExpanded`). Each
 * `Disclosure` needs an `id`, the key the group tracks it by; every trigger is its own Tab stop.
 */
export function DisclosureGroup(given: DisclosureGroupProps): ReactElement {
  const props = watchHandlerProps(given);
  const refProp = useRefProp(props);
  const state = useDisclosureGroupState(props);
  const { children, ...resolved } = useRenderProps({
    ...props,
    values: { isDisabled: state.isDisabled },
    defaultClassName: DISCLOSURE_GROUP_CLASS_NAME,
  });
  return createElement(
    DisclosureGroupStateContext.Provider,
    { value: state },
    createElement("div", toIntrinsicProps({ ...resolved, id: props.id, ...refProp }), children),
  );
}
