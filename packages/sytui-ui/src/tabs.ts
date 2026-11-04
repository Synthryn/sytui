import {
  ScrollArea as NativeScrollArea,
  View as NativeView,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";
import { graphemeMetrics } from "@sytui/controllers";
import { matchingSelectionSnapshot } from "./controllers.ts";
import {
  disableBindings,
  fraction,
  mergeInteraction,
  mergeLayout,
  mergeUIStyle,
  withRelationships,
  withRole,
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
import { mergeUIClassName, uiThemePaintClassName, uiThemeStateClassName } from "./theme.ts";
import type { CatalogueComponent, TabItem, TabsProps } from "./component-types.ts";
import { boundedColumns, suffixedId } from "./catalogue/shell-policy.ts";
import { withResponsiveColumns } from "./responsive.ts";

const generatedTabsOwnerIds = new WeakMap<object, string>();
let nextGeneratedTabsOwnerId = 0n;

/** A browser-style tab strip with an active, focusable panel. */
export const Tabs: CatalogueComponent<TabsProps> = (props: TabsProps): UIElement => {
  if (props.columns === undefined) {
    const ownerId = tabsOwnerId(props);
    return withResponsiveColumns(props, (resolvedProps) =>
      Tabs(resolvedProps.id === undefined ? { ...resolvedProps, id: ownerId } : resolvedProps),
    );
  }
  const {
    children,
    items,
    activeId,
    columns,
    emptyLabel = "no tabs",
    label = "tabs",
    controller,
    bindings,
    className: sourceClassName,
    partStyles,
    ...rest
  } = props;
  const selection = tabsSelection(controller, items);
  const activeIndex = activeTabIndex(items, activeId, selection?.activeIndex);
  const focusIndex = tabsFocusIndex(controller, selection, items, activeIndex);
  const active = activeIndex < 0 ? undefined : items[activeIndex];
  const enabledCount = enabledTabCount(items);
  const rootStyle = mergeUIStyle(rest.style, partStyles?.root?.style);
  const surfaceDisabled = enabledCount === 0 || rootStyle?.interaction?.disabled === true;
  const routedBindings = surfaceDisabled ? disableBindings(bindings) : bindings;
  const itemKeys = collectionItemKeys(items.map((item) => item.id));
  const ownerId = tabsOwnerId(props);
  const tabListId = suffixedId(ownerId, "tablist");
  const panelId = suffixedId(ownerId, "panel");
  const tabIds = tabIdsFor(ownerId, itemKeys, items.length);
  const activeTabId = activeTabIdFor(ownerId, itemKeys, activeIndex);
  const tabChildren = renderTabChildren({
    activeIndex,
    columns,
    focusIndex,
    itemKeys,
    items,
    ownerId,
    panelId,
    routedBindings,
    surfaceDisabled,
    partStyles,
  });
  const tabList = renderTabList({
    active,
    activeIndex,
    columns,
    emptyLabel,
    focusIndex,
    id: tabListId,
    items,
    label,
    partStyle: partStyles?.tablist,
    surfaceDisabled,
    tabChildren,
    tabIds,
  });
  const panel = renderTabPanel({
    active,
    activeTabId,
    children,
    emptyLabel,
    id: panelId,
    label,
    partStyle: partStyles?.tabpanel,
    surfaceDisabled,
  });
  return NativeView(
    cleanProps({
      ...rest,
      children: [tabList, panel],
      label,
      className: mergeUIClassName(
        rootStyle?.recipe === undefined ? uiThemePaintClassName("ui-surface") : undefined,
        mergeUIClassName(sourceClassName, partStyles?.root?.className),
      ),
      style: mergeInteraction(
        mergeUIStyle(
          mergeLayout(rest.style, {
            direction: "column",
            width: rest.style?.layout?.width ?? fraction(1),
            overflow: "clip",
          }),
          partStyles?.root?.style,
        ),
        {
          disabled: surfaceDisabled,
          focusable: false,
        },
      ),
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

function tabsSelection(
  controller: TabsProps["controller"],
  items: readonly TabItem[],
): ReturnType<typeof matchingSelectionSnapshot> {
  return controller === undefined
    ? undefined
    : matchingSelectionSnapshot(
        controller.snapshot,
        items.map((item) => item.id),
      );
}

function tabsFocusIndex(
  controller: TabsProps["controller"],
  selection: ReturnType<typeof matchingSelectionSnapshot>,
  items: readonly TabItem[],
  activeIndex: number,
): number {
  if (controller?.activationMode !== "manual" || selection === undefined) return activeIndex;
  const focusedIndex = controller.focusedIndex;
  return focusedIndex >= 0 && focusedIndex < items.length && items[focusedIndex]?.disabled !== true
    ? focusedIndex
    : activeIndex;
}

function enabledTabCount(items: readonly TabItem[]): number {
  return items.reduce((count, item) => count + (item.disabled === true ? 0 : 1), 0);
}

function tabIdsFor(
  ownerId: UIKey,
  itemKeys: readonly (UIKey | undefined)[],
  itemCount: number,
): readonly UIKey[] {
  return Array.from({ length: itemCount }, (_, index) =>
    scopedNodeId(ownerId, "tab", itemKeys[index], index),
  ).filter((id): id is NonNullable<typeof id> => id !== undefined);
}

function activeTabIdFor(
  ownerId: UIKey,
  itemKeys: readonly (UIKey | undefined)[],
  activeIndex: number,
): UIKey | undefined {
  return activeIndex < 0
    ? undefined
    : scopedNodeId(ownerId, "tab", itemKeys[activeIndex], activeIndex);
}

interface TabListRenderOptions {
  readonly active: TabItem | undefined;
  readonly activeIndex: number;
  readonly columns: number;
  readonly focusIndex: number;
  readonly emptyLabel: string;
  readonly id: UIKey | undefined;
  readonly items: readonly TabItem[];
  readonly label: string;
  readonly partStyle: NonNullable<TabsProps["partStyles"]>["tablist"];
  readonly surfaceDisabled: boolean;
  readonly tabChildren: readonly UIElement[];
  readonly tabIds: readonly UIKey[];
}

function renderTabList(options: TabListRenderOptions): UIElement {
  return NativeScrollArea(
    cleanProps({
      id: options.id,
      offsetColumn: tabStripOffset(
        options.items,
        options.activeIndex,
        options.focusIndex,
        options.columns,
      ),
      label: `${options.label} list`,
      children: options.tabChildren,
      className: mergeUIClassName(
        options.partStyle?.style?.recipe === undefined
          ? mergeUIClassName("border-border", uiThemeStateClassName("ui-menu"))
          : undefined,
        options.partStyle?.className,
      ),
      style: mergeInteraction(
        mergeUIStyle(
          mergeLayout(undefined, {
            direction: "row",
            width: fraction(1),
            gap: 1,
            overflow: "scroll",
            flexShrink: 0,
          }),
          options.partStyle?.style,
        ),
        { disabled: options.surfaceDisabled, focusable: false },
      ),
      semantics: withRole(
        withRelationships(
          {
            value: options.active?.label ?? options.emptyLabel,
            ...(options.surfaceDisabled ? { state: { disabled: true } } : {}),
          },
          options.tabIds,
        ),
        "tablist",
        `${options.label} list`,
      ),
    }),
  );
}

/** Keep the focused tab visible when labels overflow the strip. */
function tabStripOffset(
  items: readonly TabItem[],
  activeIndex: number,
  focusIndex: number,
  columns: number,
): number {
  if (focusIndex <= 0 || items.length <= 1) return 0;
  const contentWidth = items.reduce(
    (total, item, index) => total + tabLabelWidth(item, index === activeIndex),
    Math.max(0, items.length - 1),
  );
  if (contentWidth <= boundedColumns(columns)) return 0;
  return items
    .slice(0, focusIndex)
    .reduce((total, item, index) => total + tabLabelWidth(item, index === activeIndex) + 1, 0);
}

function tabLabelWidth(item: TabItem, selected: boolean): number {
  const width = graphemeMetrics(item.displayLabel ?? item.label).widths.reduce(
    (total, current) => total + current,
    0,
  );
  return Math.max(1, width + (selected ? 1 : 0));
}

interface TabPanelRenderOptions {
  readonly active: TabItem | undefined;
  readonly activeTabId: UIKey | undefined;
  readonly children: TabsProps["children"];
  readonly emptyLabel: string;
  readonly id: UIKey | undefined;
  readonly label: string;
  readonly partStyle: NonNullable<TabsProps["partStyles"]>["tabpanel"];
  readonly surfaceDisabled: boolean;
}

function renderTabPanel(options: TabPanelRenderOptions): UIElement {
  return NativeView(
    cleanProps({
      id: options.id,
      label: options.active?.label ?? `${options.label} panel`,
      children:
        options.active?.panel ??
        options.children ??
        Text({ text: options.emptyLabel, tone: "muted" }),
      className: mergeUIClassName(
        options.partStyle?.style?.recipe === undefined
          ? uiThemePaintClassName("ui-panel")
          : undefined,
        options.partStyle?.className,
      ),
      style: mergeInteraction(
        mergeUIStyle(mergeLayout(undefined, { overflow: "clip" }), options.partStyle?.style),
        {
          disabled: options.surfaceDisabled,
          focusable: options.active !== undefined && !options.surfaceDisabled,
        },
      ),
      semantics: withRole(
        withRelationships(
          {
            value: options.active?.label ?? options.emptyLabel,
            state: { disabled: options.surfaceDisabled },
          },
          options.activeTabId === undefined ? [] : [options.activeTabId],
        ),
        "tabpanel",
        options.active?.label ?? `${options.label} panel`,
      ),
    }),
  );
}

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
  readonly columns: number;
  readonly focusIndex: number;
  readonly itemKeys: readonly (UIKey | undefined)[];
  readonly items: readonly TabItem[];
  readonly ownerId: TabsProps["id"];
  readonly panelId: UIKey | undefined;
  readonly routedBindings: TabsProps["bindings"];
  readonly surfaceDisabled: boolean;
  readonly partStyles: TabsProps["partStyles"];
}

/**
 * The selected tab already paints `inverse`, and the button recipe's focus cue
 * is `inverse` too, so focus on the selected tab (or a focused unselected one)
 * would be indistinguishable from selection. Underline is the extra cue.
 */
const TAB_PAINT_CLASS_NAME = `${uiThemePaintClassName("ui-button") ?? ""} focus:underline`.trim();

function renderTabChildren(options: TabRenderOptions): readonly UIElement[] {
  const narrow = boundedColumns(options.columns) < 40;
  return options.items.map((item, index) => {
    const itemKey = options.itemKeys[index];
    const disabled = options.surfaceDisabled || item.disabled === true;
    const selected = !disabled && options.activeIndex === index;
    const focused = !disabled && options.focusIndex === index;
    const tabLabel = Text({ text: item.displayLabel ?? item.label });
    const controls = selected && options.panelId !== undefined ? [options.panelId] : [];
    return scopedView(
      cleanProps({
        bindings: [
          ...(focused && options.routedBindings !== undefined ? options.routedBindings : []),
          ...actionBindings(
            item.commandId ?? "tabs.select",
            `select ${item.label}`,
            disabled,
            ["Enter", " ", "ArrowLeft", "ArrowRight", "Home", "End"],
            collectionActionId(options.ownerId, "tab", itemKey, index),
          ),
        ],
        label: item.label,
        children: selected ? [selectionMarker(), tabLabel] : tabLabel,
        className: mergeUIClassName(
          options.partStyles?.tab?.style?.recipe === undefined ? TAB_PAINT_CLASS_NAME : undefined,
          options.partStyles?.tab?.className,
        ),
        style: mergeInteraction(
          mergeUIStyle(
            mergeLayout(undefined, {
              direction: "row",
              width: narrow ? { kind: "cells", value: tabLabelWidth(item, selected) } : fraction(1),
              overflow: "clip",
            }),
            options.partStyles?.tab?.style,
          ),
          { disabled, focusable: focused },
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
