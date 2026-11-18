import { createElement as h, useMemo, type ReactElement, type ReactNode } from "react";
import { useListState, type Key, type ListState, type Node, type Selection } from "react-stately";
import { useLocale } from "../../src/components/shared/i18n.ts";
import {
  Collection,
  Header,
  ListKeyboardDelegate,
  assertUniqueKeys,
  defineCollectionItem,
  itemNode,
  sectionNode,
  useCollator,
  useCollectionSource,
  useSelectableCollection,
  useSelectableItem,
  type ItemNodeProps,
  type SectionNodeProps,
} from "../../src/components/shared/collections/index.ts";
import { toIntrinsicProps } from "../../src/components/shared/props-render.ts";
import { omitUndefined } from "../../src/runtime/optional.ts";

export { Collection, Header };

export interface HarnessItemProps extends ItemNodeProps {
  isDisabled?: boolean;
  children?: ReactNode;
}

/** The leaf item of the reference ListBox (test-only; the real one is `ListBoxItem`, slice A). */
export const HarnessItem = defineCollectionItem(function HarnessItem(
  _props: HarnessItemProps,
): ReactElement | null {
  return null;
}, itemNode);

export interface HarnessSectionProps extends SectionNodeProps {
  children?: ReactNode | ((item: never) => ReactNode);
}

export const HarnessSection = defineCollectionItem(function HarnessSection(
  _props: HarnessSectionProps,
): ReactElement | null {
  return null;
}, sectionNode);

/** The item objects of dynamic harness lists. */
export interface HarnessData {
  id: string;
  name: string;
}

export interface HarnessListBoxProps {
  children?: ReactNode | ((item: HarnessData) => ReactNode);
  items?: Iterable<HarnessData>;
  dependencies?: readonly unknown[];
  selectionMode?: "none" | "single" | "multiple";
  selectionBehavior?: "toggle" | "replace";
  selectedKeys?: Selection;
  defaultSelectedKeys?: Selection;
  onSelectionChange?: (keys: Selection) => void;
  disabledKeys?: Iterable<Key>;
  disabledBehavior?: "all" | "selection";
  disallowEmptySelection?: boolean;
  shouldFocusWrap?: boolean;
  autoFocus?: boolean | "first" | "last";
  onAction?: (key: Key) => void;
  pageSize?: number;
  escapeKeyBehavior?: "clearSelection" | "none";
  disallowTypeAhead?: boolean;
  "aria-label"?: string;
}

function HarnessOption(props: {
  node: Node<HarnessData>;
  state: ListState<HarnessData>;
  tabStopKey: Key | null;
  onAction?: ((key: Key) => void) | undefined;
}): ReactElement {
  const { node, state, tabStopKey, onAction } = props;
  const { itemProps, ref, isSelected, isFocused, isDisabled, isPressed } = useSelectableItem({
    selectionManager: state.selectionManager,
    key: node.key,
    isTabStop: tabStopKey === node.key,
    onAction: onAction === undefined ? undefined : () => onAction(node.key),
  });
  return h(
    "view",
    toIntrinsicProps({
      ...itemProps,
      id: `opt-${String(node.key)}`,
      role: "option",
      "aria-selected": isSelected,
      "aria-disabled": isDisabled,
      "data-focused": isFocused,
      "data-pressed": isPressed,
      className: isFocused ? "bg-muted" : "",
      ref,
    }),
    h("text", null, node.textValue),
  );
}

/** A minimal listbox over the F1 pieces: builder, keyboard delegate, selection manager, typeahead. */
export function HarnessListBox(props: HarnessListBoxProps): ReactElement {
  const source = useCollectionSource<HarnessData>(props);
  const state = useListState<HarnessData>(
    omitUndefined({
      ...source,
      selectionMode: props.selectionMode ?? "single",
      ...(props.selectionBehavior === undefined
        ? {}
        : { selectionBehavior: props.selectionBehavior }),
      ...(props.selectedKeys === undefined ? {} : { selectedKeys: props.selectedKeys }),
      ...(props.defaultSelectedKeys === undefined
        ? {}
        : { defaultSelectedKeys: props.defaultSelectedKeys }),
      ...(props.onSelectionChange === undefined
        ? {}
        : { onSelectionChange: props.onSelectionChange }),
      ...(props.disabledKeys === undefined ? {} : { disabledKeys: props.disabledKeys }),
      ...(props.disabledBehavior === undefined ? {} : { disabledBehavior: props.disabledBehavior }),
      ...(props.disallowEmptySelection === undefined
        ? {}
        : { disallowEmptySelection: props.disallowEmptySelection }),
    }),
  );
  useMemo(() => assertUniqueKeys(state.collection), [state.collection]);
  const { direction } = useLocale();
  const collator = useCollator();
  const delegate = useMemo(
    () =>
      new ListKeyboardDelegate({
        collection: state.collection,
        disabledKeys: state.disabledKeys,
        disabledBehavior: props.disabledBehavior,
        collator,
        direction,
        getPageSize: () => props.pageSize ?? 1,
      }),
    [
      state.collection,
      state.disabledKeys,
      props.disabledBehavior,
      collator,
      direction,
      props.pageSize,
    ],
  );
  const { collectionProps, tabStopKey } = useSelectableCollection({
    selectionManager: state.selectionManager,
    keyboardDelegate: delegate,
    shouldFocusWrap: props.shouldFocusWrap,
    autoFocus: props.autoFocus,
    escapeKeyBehavior: props.escapeKeyBehavior,
    disallowTypeAhead: props.disallowTypeAhead,
    direction,
  });
  const option = (node: Node<HarnessData>): ReactElement =>
    h(HarnessOption, { key: node.key, node, state, tabStopKey, onAction: props.onAction });
  const nodes: ReactElement[] = [];
  for (const node of state.collection) {
    if (node.type !== "section") {
      nodes.push(option(node));
      continue;
    }
    const children = [...(state.collection.getChildren?.(node.key) ?? [])];
    nodes.push(
      h(
        "view",
        toIntrinsicProps({
          key: node.key,
          role: "group",
          "aria-label": node["aria-label"] ?? node.textValue,
        }),
        node.rendered,
        ...children.map(option),
      ),
    );
  }
  return h(
    "view",
    toIntrinsicProps({
      ...collectionProps,
      role: "listbox",
      "aria-label": props["aria-label"] ?? "list",
      "aria-multiselectable": props.selectionMode === "multiple",
      className: "flex-col",
    }),
    ...nodes,
  );
}
