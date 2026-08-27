import { View as NativeView, type UIElement, type UIKey } from "@sytui/jsx";
import { matchingSelectionSnapshot } from "./controllers.ts";
import {
  disableBindings,
  fraction,
  mergeInteraction,
  mergeLayout,
  withRole,
  withRelationships,
  withTabState,
} from "./component-helpers.ts";
import {
  actionBindings,
  activeTabIndex,
  cleanProps,
  collectionActionId,
  collectionItemKeys,
  scopedView,
  scopedNodeId,
} from "./component-utils.ts";
import { Text } from "./controls.ts";
import { selectionMarker } from "./selection.ts";
import type { CatalogueComponent, TabItem, TabsProps } from "./component-types.ts";
import { suffixedId } from "./catalogue/shell-policy.ts";

const generatedTabsOwnerIds = new WeakMap<object, string>();
let nextGeneratedTabsOwnerId = 0n;

/** A browser-style tab strip with an active, focusable panel. */
export const Tabs: CatalogueComponent<TabsProps> = (props: TabsProps): UIElement => {
  const {
    children,
    items,
    activeId,
    emptyLabel = "no tabs",
    label = "tabs",
    controller,
    bindings,
    ...rest
  } = props;
  const selection =
    controller === undefined
      ? undefined
      : matchingSelectionSnapshot(
          controller.snapshot,
          items.map((item) => item.id),
        );
  const activeIndex = activeTabIndex(items, activeId, selection?.activeIndex);
  const active = activeIndex < 0 ? undefined : items[activeIndex];
  const enabledCount = items.reduce((count, item) => count + (item.disabled === true ? 0 : 1), 0);
  const surfaceDisabled = enabledCount === 0 || rest.style?.interaction?.disabled === true;
  const routedBindings = surfaceDisabled ? disableBindings(bindings) : bindings;
  const itemKeys = collectionItemKeys(items.map((item) => item.id));
  const ownerId = tabsOwnerId(props);
  const tabListId = suffixedId(ownerId, "tablist");
  const panelId = suffixedId(ownerId, "panel");
  const tabIds = items
    .map((item, index) => scopedNodeId(ownerId, "tab", itemKeys[index], index))
    .filter((id): id is NonNullable<typeof id> => id !== undefined);
  const activeTabId =
    activeIndex < 0 ? undefined : scopedNodeId(ownerId, "tab", itemKeys[activeIndex], activeIndex);
  const tabChildren = renderTabChildren({
    activeIndex,
    itemKeys,
    items,
    ownerId,
    panelId,
    routedBindings,
    surfaceDisabled,
  });
  const tabList = NativeView(
    cleanProps({
      id: tabListId,
      label: `${label} list`,
      children: tabChildren,
      style: mergeInteraction(
        mergeLayout(undefined, { direction: "row", gap: 1, overflow: "scroll" }),
        { disabled: surfaceDisabled, focusable: false },
      ),
      semantics: withRole(
        withRelationships(
          {
            value: active?.label ?? emptyLabel,
            ...(surfaceDisabled ? { state: { disabled: true } } : {}),
          },
          tabIds,
        ),
        "tablist",
        `${label} list`,
      ),
    }),
  );
  const panel = NativeView(
    cleanProps({
      id: panelId,
      label: active?.label ?? `${label} panel`,
      children: active?.panel ?? children ?? Text({ text: emptyLabel, tone: "muted" }),
      style: mergeInteraction(mergeLayout(undefined, { overflow: "clip" }), {
        disabled: surfaceDisabled,
        focusable: active !== undefined && !surfaceDisabled,
      }),
      semantics: withRole(
        withRelationships(
          {
            value: active?.label ?? emptyLabel,
            state: { disabled: surfaceDisabled },
          },
          activeTabId === undefined ? [] : [activeTabId],
        ),
        "tabpanel",
        active?.label ?? `${label} panel`,
      ),
    }),
  );
  return NativeView(
    cleanProps({
      ...rest,
      children: [tabList, panel],
      label,
      style: mergeInteraction(mergeLayout(rest.style, { direction: "column", overflow: "clip" }), {
        disabled: surfaceDisabled,
        focusable: false,
      }),
      semantics: withRole(
        withRelationships(
          {
            ...rest.semantics,
            ...(surfaceDisabled ? { state: { ...rest.semantics?.state, disabled: true } } : {}),
          },
          [tabListId, panelId].filter((id): id is NonNullable<typeof id> => id !== undefined),
        ),
        "region",
        label,
      ),
    }),
  );
};

export type { TabItem, TabsProps };

function tabsOwnerId(props: TabsProps): UIKey {
  if (props.id !== undefined) return props.id;
  const cached = generatedTabsOwnerIds.get(props);
  if (cached !== undefined) return cached;
  nextGeneratedTabsOwnerId += 1n;
  const generated = `sytui-tabs-instance-${nextGeneratedTabsOwnerId.toString(10)}`;
  generatedTabsOwnerIds.set(props, generated);
  return generated;
}

interface TabRenderOptions {
  readonly activeIndex: number;
  readonly itemKeys: readonly (UIKey | undefined)[];
  readonly items: readonly TabItem[];
  readonly ownerId: TabsProps["id"];
  readonly panelId: UIKey | undefined;
  readonly routedBindings: TabsProps["bindings"];
  readonly surfaceDisabled: boolean;
}

function renderTabChildren(options: TabRenderOptions): readonly UIElement[] {
  return options.items.map((item, index) => {
    const itemKey = options.itemKeys[index];
    const disabled = options.surfaceDisabled || item.disabled === true;
    const selected = !disabled && options.activeIndex === index;
    const tabLabel = Text({ text: item.displayLabel ?? item.label });
    const controls = selected && options.panelId !== undefined ? [options.panelId] : [];
    return scopedView(
      cleanProps({
        bindings: [
          ...(selected && options.routedBindings !== undefined ? options.routedBindings : []),
          ...actionBindings(
            item.commandId ?? "tabs.select",
            `select ${item.label}`,
            disabled,
            ["Enter", " ", "ArrowLeft", "ArrowRight"],
            collectionActionId(options.ownerId, "tab", itemKey, index),
          ),
        ],
        label: item.label,
        children: selected ? [selectionMarker(), tabLabel] : tabLabel,
        style: mergeInteraction(
          mergeLayout(undefined, { direction: "row", width: fraction(1), overflow: "clip" }),
          { disabled, focusable: selected },
        ),
        semantics: withRole(
          withTabState(withRelationships({ name: item.label }, controls), selected, disabled),
          "tab",
          item.label,
        ),
      }),
      options.ownerId,
      "tab",
      itemKey,
      index,
    );
  });
}
