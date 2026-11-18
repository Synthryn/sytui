import { FIELD_STACK } from "../shared/spacing.ts";
import { createContext, createElement, type ReactElement, type Ref } from "react";
import type { Key } from "react-stately";
import type { DirectHandle } from "../../react/index.ts";
import type { CollectionSourceProps } from "../shared/collections/index.ts";
import { useFieldGroup } from "../shared/field-group.ts";
import type { ListBehaviorProps, ListCollectionProps } from "../shared/list-collection.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { Provider } from "../shared/slots.ts";
import { useRefProp } from "../shared/utils.ts";

export type TagGroupRenderProps = RenderValues;

type GroupSelectionProps = Omit<ListCollectionProps<never>, keyof CollectionSourceProps<never>>;

export interface TagGroupProps
  extends GroupSelectionProps, ListBehaviorProps, RenderProps<TagGroupRenderProps> {
  id?: string;
  /** Runs with the keys to remove: Backspace or Delete on a tag (every selected tag when it is selected), or its `Button slot="remove"`. Without it tags cannot be removed. */
  onRemove?: (keys: Set<Key>) => void;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  ref?: Ref<DirectHandle>;
}

/** What a `TagList` reads from its `TagGroup`. */
export interface TagGroupValue {
  props: TagGroupProps;
  /** `aria-label`, `aria-labelledby` and `aria-describedby` for the list, from the group's field. */
  naming: Record<string, unknown>;
}

export const TagGroupContext = createContext<TagGroupValue | null>(null);

const TAG_GROUP_CLASS_NAME = FIELD_STACK;

/**
 * A labelled group of tags: a `Label`, a `TagList` of `Tag`s and an optional description `Text`.
 * It owns the selection and removal settings of its list; the list owns the keyboard.
 */
export function TagGroup(props: TagGroupProps): ReactElement {
  const refProp = useRefProp(props);
  const group = useFieldGroup({
    "aria-label": props["aria-label"],
    "aria-labelledby": props["aria-labelledby"],
    "aria-describedby": props["aria-describedby"],
    isDisabled: false,
    isInvalid: false,
    ...refProp,
  });
  const { ref, onFocusWithin, onBlurWithin, ...naming } = group.hostProps;
  const resolved = useRenderProps({
    ...props,
    values: {},
    defaultClassName: TAG_GROUP_CLASS_NAME,
  });
  const { children, ...rest } = resolved;
  return createElement(
    TagGroupContext.Provider,
    { value: { props, naming } },
    createElement(Provider, {
      values: group.provided,
      children: createElement(
        "div",
        toIntrinsicProps({ id: props.id, ...rest, onFocusWithin, onBlurWithin, ref }),
        children,
      ),
    }),
  );
}
