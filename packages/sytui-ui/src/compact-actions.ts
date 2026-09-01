import {
  boundedGraphemePrefix,
  type DialogController,
  type ListController,
} from "@sytui/controllers";
import {
  createViewportElement,
  View as NativeView,
  type UIChild,
  type UICommonProps,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";

import { createActionBinding } from "./actions.ts";
import {
  cells,
  disableBindings,
  mergeInteraction,
  mergeLayout,
  withRelationships,
  withRole,
} from "./component-helpers.ts";
import type { CatalogueComponent } from "./component-types.ts";
import { cleanProps } from "./component-utils.ts";
import { KeyboardLegend, type KeyboardLegendItem } from "./legend.ts";
import { List } from "./list.ts";
import { Popover } from "./overlays.ts";
import { withResponsiveStyle } from "./responsive.ts";
import {
  boundedColumns,
  boundedRows,
  narrowDrawerWidth,
  responsiveMode,
  suffixedId,
} from "./catalogue/shell-policy.ts";
import { Text } from "./controls.ts";

/** Maximum action descriptors admitted by the compact action surface. */
export const MAX_COMPACT_ACTION_ITEMS = 512;
export const MAX_COMPACT_ACTION_LABEL_LENGTH = 4_096;
export const MAX_COMPACT_ACTION_COMMAND_LENGTH = 128;
export const MAX_COMPACT_ACTION_KEY_LENGTH = 512;
export const MAX_COMPACT_ACTION_KEYS = 16;

/** An action that remains available in both the inline and drawer surfaces. */
export interface CompactActionItem {
  readonly id: UIKey;
  readonly label: string;
  readonly description?: string;
  readonly commandId?: string;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  /** Display routes copied from the same command registry as the action. */
  readonly keys?: readonly string[];
}

export interface CompactActionsProps extends UICommonProps {
  readonly items: readonly CompactActionItem[];
  /** Terminal width supplied by the host; omitted values resolve at render time. */
  readonly columns?: number;
  /** Terminal height supplied by the host; omitted values resolve at render time. */
  readonly rows?: number;
  readonly label?: string;
  /** Keep the action list mounted when the compact surface has focus. */
  readonly expanded?: boolean;
  /** Convenience focus signal for callers without a separate expansion state. */
  readonly focused?: boolean;
  /** Controlled drawer state. The caller closes it from the close command. */
  readonly open?: boolean;
  /** Optional dialog lifecycle state for modal focus and invoker restoration. */
  readonly drawerController?: DialogController;
  /** Explicit node restored when the drawer closes; defaults to the trigger. */
  readonly invokerId?: UIKey;
  /** Active item selected by the caller when no controller snapshot is supplied. */
  readonly selectedId?: UIKey;
  /** Optional headless selection state used to reveal every bounded action row. */
  readonly controller?: ListController;
  /** Maximum action rows materialized around the active item. */
  readonly maxVisibleItems?: number;
  readonly toggleCommandId?: string;
  readonly closeCommandId?: string;
  readonly executeCommandId?: string;
  readonly scrollCommandId?: string;
  readonly overflowLabel?: string;
  readonly emptyLabel?: string;
  readonly legendLabel?: string;
  readonly showLegend?: boolean;
}

interface NormalizedCompactActionItem {
  readonly id: UIKey;
  readonly label: string;
  readonly description?: string;
  readonly commandId: string;
  readonly disabled: boolean;
  readonly selected?: boolean;
  readonly keys: readonly string[];
}

type ResolvedCompactActionsProps = CompactActionsProps & {
  readonly columns: number;
  readonly rows: number;
};

interface CompactActionRenderState {
  readonly children: UIChild | undefined;
  readonly columns: number;
  readonly rows: number;
  readonly label: string;
  readonly panelLabel: string;
  readonly isExpanded: boolean;
  readonly narrow: boolean;
  readonly drawerOpen: boolean;
  readonly normalized: readonly NormalizedCompactActionItem[];
  readonly enabledCount: number;
  readonly triggerDisabled: boolean;
  readonly panelColumns: number;
  readonly panelRows: number;
  readonly legendRows: number;
  readonly selectedId: UIKey | undefined;
  readonly controller: ListController | undefined;
  readonly drawerController: DialogController | undefined;
  readonly maxVisibleItems: number | undefined;
  readonly scrollCommandId: string;
  readonly emptyLabel: string;
  readonly showLegend: boolean;
  readonly legendLabel: string;
  readonly toggleCommandId: string;
  readonly closeCommandId: string;
  readonly id: UIKey | undefined;
  readonly triggerId: UIKey | undefined;
  readonly panelId: UIKey | undefined;
  readonly drawerId: UIKey | undefined;
  readonly invokerId: UIKey | undefined;
  readonly triggerName: string;
  readonly sourceDisabled: boolean;
  readonly sourceSemantics: CompactActionsProps["semantics"];
  readonly sourceStyle: CompactActionsProps["style"];
  readonly triggerBindings: CompactActionsProps["bindings"];
  readonly rest: Readonly<Record<string, unknown>>;
}

/**
 * Keeps action routes reachable when a terminal cannot fit the authored
 * toolbar. Wide surfaces show a bounded list; narrow surfaces collapse to one
 * trigger and use the same list inside a modal drawer when expanded.
 */
export const CompactActions: CatalogueComponent<CompactActionsProps> = (
  props: CompactActionsProps,
): UIElement => {
  if (props.columns === undefined || props.rows === undefined) {
    return responsiveCompactActions(props);
  }
  return renderCompactActions(withViewport(props, props.columns, props.rows));
};

function responsiveCompactActions(props: CompactActionsProps): UIElement {
  const fallback = renderCompactActions(
    withViewport(props, boundedColumns(props.columns), boundedRows(props.rows)),
  );
  return createViewportElement(
    ({ viewport }) =>
      renderCompactActions(
        withViewport(
          props,
          props.columns === undefined ? viewport.columns : props.columns,
          props.rows === undefined ? viewport.rows : props.rows,
        ),
      ),
    undefined,
    fallback.key,
    fallback,
  );
}

function withViewport(
  props: CompactActionsProps,
  columns: number,
  rows: number,
): ResolvedCompactActionsProps {
  return {
    ...props,
    columns,
    rows,
    style: withResponsiveStyle(props.style, { columns, rows }),
  };
}

function renderCompactActions(props: ResolvedCompactActionsProps): UIElement {
  const state = resolveCompactActionState(props);
  const panel = actionPanel({
    children: state.children,
    columns: state.panelColumns,
    controller: state.controller,
    emptyLabel: state.emptyLabel,
    id: state.panelId,
    items: state.normalized,
    label: state.panelLabel,
    maxVisibleItems: state.maxVisibleItems,
    panelRows: state.panelRows,
    scrollCommandId: state.scrollCommandId,
    selectedId: state.selectedId,
    showLegend: state.showLegend,
    legendExpanded: true,
    legendLabel: state.legendLabel,
    legendRows: state.legendRows,
  });
  const trigger = compactTrigger(state);
  const drawer = state.drawerOpen
    ? compactDrawer({
        children: panel,
        closeCommandId: state.closeCommandId,
        id: state.drawerId,
        label: state.label,
        panelWidth: state.panelColumns,
        invokerId: state.invokerId,
        controller: state.drawerController,
      })
    : undefined;
  return compactRoot(state, trigger, panel, drawer);
}

function resolveCompactActionState(props: ResolvedCompactActionsProps): CompactActionRenderState {
  const {
    children,
    items,
    columns,
    rows,
    label: sourceLabel,
    expanded,
    focused,
    open = false,
    drawerController,
    invokerId,
    selectedId,
    controller,
    maxVisibleItems,
    toggleCommandId = "compact-actions.toggle",
    closeCommandId = "compact-actions.close",
    executeCommandId = "compact-actions.execute",
    scrollCommandId = "compact-actions.scroll",
    overflowLabel = "more actions",
    emptyLabel = "no actions",
    legendLabel,
    showLegend = true,
    id,
    semantics: sourceSemantics,
    style: sourceStyle,
    bindings,
    ...rest
  } = props;
  const safeColumns = boundedColumns(columns);
  const safeRows = boundedRows(rows);
  const narrow = responsiveMode(safeColumns) === "narrow";
  const isExpanded = expanded ?? focused ?? !narrow;
  const sourceDisabled = sourceStyle?.interaction?.disabled === true;
  const normalized = normalizeItems(items, executeCommandId, sourceDisabled);
  const enabledCount = normalized.reduce((count, item) => count + (item.disabled ? 0 : 1), 0);
  const triggerDisabled = sourceDisabled || enabledCount === 0;
  const drawerOpen = (drawerController?.snapshot.open ?? open) && !sourceDisabled;
  const label = boundedText(
    sourceLabel ?? (id === undefined ? "actions" : String(id)),
    MAX_COMPACT_ACTION_LABEL_LENGTH,
    "actions",
  );
  const panelLabel = boundedText(
    sourceLabel ?? "actions",
    MAX_COMPACT_ACTION_LABEL_LENGTH,
    "actions",
  );
  const triggerId = suffixedId(id, "toggle");
  const panelId = suffixedId(id, "panel");
  const drawerId = suffixedId(id, "drawer");
  const triggerName = boundedText(
    `${boundedText(overflowLabel, MAX_COMPACT_ACTION_LABEL_LENGTH, "more actions")} (${String(enabledCount)})`,
    MAX_COMPACT_ACTION_LABEL_LENGTH,
    "more actions",
  );
  const safeEmptyLabel = boundedText(emptyLabel, MAX_COMPACT_ACTION_LABEL_LENGTH, "no actions");
  const safeLegendLabel = boundedText(
    legendLabel ?? `${panelLabel} shortcuts`,
    MAX_COMPACT_ACTION_LABEL_LENGTH,
    `${label} shortcuts`,
  );
  const panelColumns = narrow ? narrowDrawerWidth(safeColumns, safeColumns) : safeColumns;
  const legendRows = boundedLegendRows(normalized, showLegend);
  const panelRows = boundedPanelRows(safeRows, narrow && !drawerOpen && isExpanded, legendRows);
  const safeToggleCommandId = boundedCommandId(toggleCommandId, "compact-actions.toggle");
  const safeCloseCommandId = boundedCommandId(closeCommandId, "compact-actions.close");
  const safeScrollCommandId = boundedCommandId(scrollCommandId, "compact-actions.scroll");
  return {
    children,
    columns: safeColumns,
    rows: safeRows,
    label,
    panelLabel,
    isExpanded,
    narrow,
    drawerOpen,
    normalized,
    enabledCount,
    triggerDisabled,
    panelColumns,
    panelRows,
    legendRows,
    selectedId,
    controller,
    maxVisibleItems,
    scrollCommandId: safeScrollCommandId,
    emptyLabel: safeEmptyLabel,
    showLegend,
    legendLabel: safeLegendLabel,
    toggleCommandId: safeToggleCommandId,
    closeCommandId: safeCloseCommandId,
    id,
    triggerId,
    panelId,
    drawerId,
    invokerId: drawerController?.snapshot.invokerId ?? invokerId ?? triggerId,
    drawerController,
    triggerName,
    sourceDisabled,
    sourceSemantics,
    sourceStyle,
    triggerBindings: statefulBindings(bindings, triggerDisabled),
    rest,
  };
}

function statefulBindings(
  bindings: CompactActionsProps["bindings"],
  disabled: boolean,
): CompactActionsProps["bindings"] {
  return disabled ? disableBindings(bindings) : bindings;
}

function compactTrigger(state: CompactActionRenderState): UIElement {
  return NativeView(
    cleanProps({
      id: state.triggerId,
      label: state.triggerName,
      children: Text({
        text: boundedGraphemePrefix(state.triggerName, Math.max(1, state.columns)),
      }),
      style: mergeInteraction(
        mergeLayout(undefined, {
          direction: "row",
          width: { kind: "percent", basisPoints: 10_000 },
          height: cells(1),
          overflow: "clip",
        }),
        { disabled: state.triggerDisabled, focusable: !state.triggerDisabled },
      ),
      semantics: withRole(
        {
          state: {
            ...state.sourceSemantics?.state,
            disabled: state.triggerDisabled,
            expanded: state.drawerOpen || state.isExpanded,
          },
          value: `${String(state.enabledCount)} actions`,
        },
        "button",
        state.triggerName,
      ),
      bindings: triggerBindings(state),
    }),
  );
}

function compactRoot(
  state: CompactActionRenderState,
  trigger: UIElement,
  panel: UIElement,
  drawer: UIElement | undefined,
): UIElement {
  const rootChildren: UIChild[] = [];
  if (state.narrow || !state.isExpanded || state.drawerOpen) rootChildren.push(trigger);
  if (!state.drawerOpen && state.isExpanded) rootChildren.push(panel);
  if (drawer !== undefined) rootChildren.push(drawer);
  const relationships = [
    ...(state.narrow || !state.isExpanded || state.drawerOpen ? [state.triggerId] : []),
    ...(!state.drawerOpen && state.isExpanded ? [state.panelId] : []),
    ...(drawer === undefined ? [] : [state.drawerId]),
  ].filter(isDefined);
  return NativeView(
    cleanProps({
      ...state.rest,
      id: state.id,
      label: state.label,
      children: rootChildren,
      style: mergeInteraction(
        mergeLayout(state.sourceStyle, {
          direction: "column",
          width: { kind: "percent", basisPoints: 10_000 },
          overflow: state.sourceStyle?.layout?.overflow ?? "clip",
        }),
        { disabled: state.sourceDisabled, focusable: false },
      ),
      semantics: withRole(
        withRelationships(
          {
            ...state.sourceSemantics,
            state: {
              ...state.sourceSemantics?.state,
              disabled: state.sourceDisabled,
              expanded: state.isExpanded || state.drawerOpen,
            },
            value: `${String(state.enabledCount)} actions`,
          },
          relationships,
        ),
        "toolbar",
        state.label,
      ),
    }),
  );
}

function triggerBindings(state: CompactActionRenderState) {
  if (state.triggerBindings !== undefined) {
    return state.triggerDisabled ? disableBindings(state.triggerBindings) : state.triggerBindings;
  }
  return [
    createActionBinding({
      commandId: state.toggleCommandId,
      title: `${state.drawerOpen ? "close" : "open"} ${state.label}`,
      disabled: state.triggerDisabled,
      keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
      pointerRoutes: [{ gesture: "activate", button: "primary" }],
    }),
  ];
}

function actionPanel(options: {
  readonly children: UIChild | undefined;
  readonly columns: number;
  readonly controller: ListController | undefined;
  readonly emptyLabel: string;
  readonly id: UIKey | undefined;
  readonly items: readonly NormalizedCompactActionItem[];
  readonly label: string;
  readonly maxVisibleItems: number | undefined;
  readonly panelRows: number;
  readonly legendRows: number;
  readonly scrollCommandId: string;
  readonly selectedId: UIKey | undefined;
  readonly showLegend: boolean;
  readonly legendExpanded: boolean;
  readonly legendLabel: string;
}): UIElement {
  const listId = suffixedId(options.id, "list");
  const legendId = suffixedId(options.id, "legend");
  const listItems = options.items.map((item) => ({
    id: item.id,
    label: item.label,
    description: item.description,
    disabled: item.disabled,
    selected: item.selected,
    commandId: item.commandId,
  }));
  const list = List({
    id: listId,
    label: `${options.label} actions`,
    items: listItems,
    focusAllItems: true,
    selectedId: options.selectedId,
    controller: options.controller,
    maxVisibleItems: boundedVisibleItems(options.maxVisibleItems, options.panelRows),
    emptyLabel: options.emptyLabel,
    style: {
      layout: {
        direction: "column",
        width: { kind: "percent", basisPoints: 10_000 },
        height: cells(options.panelRows),
        overflow: "scroll",
      },
    },
  });
  const legend = options.showLegend
    ? KeyboardLegend({
        id: legendId,
        label: options.legendLabel,
        items: legendItems(options.items),
        columns: options.columns,
        expanded: options.legendExpanded,
        emptyLabel: "no shortcuts",
        maxItems: MAX_COMPACT_ACTION_ITEMS,
      })
    : undefined;
  const panelChildren: UIChild[] = [list];
  if (legend !== undefined) panelChildren.push(legend);
  if (options.children !== undefined) panelChildren.push(options.children);
  return NativeView(
    cleanProps({
      id: options.id,
      label: `${options.label} panel`,
      children: panelChildren,
      bindings: [
        createActionBinding({
          commandId: options.scrollCommandId,
          title: `scroll ${options.label}`,
          keyboardRoutes: [],
          pointerRoutes: [{ gesture: "scroll", button: null }],
        }),
      ],
      style: mergeInteraction(
        mergeLayout(undefined, {
          direction: "column",
          width: { kind: "percent", basisPoints: 10_000 },
          height: cells(options.panelRows + options.legendRows),
          overflow: "clip",
        }),
        { disabled: false, focusable: false },
      ),
      semantics: withRole(
        withRelationships(
          { value: `${String(options.items.length)} actions` },
          [listId, ...(legend === undefined ? [] : [legendId])].filter(isDefined),
        ),
        "toolbar",
        `${options.label} panel`,
      ),
    }),
  );
}

function compactDrawer(options: {
  readonly children: UIChild;
  readonly closeCommandId: string;
  readonly controller: DialogController | undefined;
  readonly id: UIKey | undefined;
  readonly label: string;
  readonly panelWidth: number;
  readonly invokerId: UIKey | undefined;
}): UIElement {
  const panel = NativeView(
    cleanProps({
      children: options.children,
      style: {
        layout: {
          direction: "column",
          width: cells(options.panelWidth),
          overflow: "clip",
        },
      },
    }),
  );
  const closeLabel = `close ${options.label}`;
  const backdrop = NativeView(
    cleanProps({
      label: closeLabel,
      stacking: "backdrop",
      style: {
        layout: {
          direction: "column",
          width: { kind: "fraction", weight: 1 },
          height: { kind: "percent", basisPoints: 10_000 },
        },
        interaction: { disabled: false, focusable: false, pointerEvents: "auto" },
      },
      semantics: { role: "region", name: closeLabel },
    }),
  );
  return Popover({
    id: options.id,
    label: options.label,
    description: `${options.label} actions`,
    open: true,
    controller: options.controller,
    role: "menu",
    layer: "modal",
    dismissible: true,
    closeCommandId: options.closeCommandId,
    semantics: {
      role: "menu",
      relationships: options.invokerId === undefined ? [] : [options.invokerId],
      state: { expanded: true },
    },
    style: {
      layout: {
        direction: "row",
        width: { kind: "percent", basisPoints: 10_000 },
        height: { kind: "percent", basisPoints: 10_000 },
        overflow: "clip",
      },
    },
    children: [panel, backdrop],
  });
}

function normalizeItems(
  items: readonly CompactActionItem[],
  executeCommandId: string,
  sourceDisabled: boolean,
): readonly NormalizedCompactActionItem[] {
  const normalized: NormalizedCompactActionItem[] = [];
  const seen = new Set<string>();
  const fallbackCommandId = boundedCommandId(executeCommandId, "compact-actions.execute");
  for (
    let index = 0;
    index < items.length && normalized.length < MAX_COMPACT_ACTION_ITEMS;
    index += 1
  ) {
    const item = items[index];
    if (item === undefined) continue;
    const itemKey = String(item.id);
    if (seen.has(itemKey)) continue;
    seen.add(itemKey);
    const label = boundedText(item.label, MAX_COMPACT_ACTION_LABEL_LENGTH, "action");
    const commandId = boundedCommandId(item.commandId ?? fallbackCommandId, fallbackCommandId);
    const description =
      item.description === undefined
        ? undefined
        : boundedText(item.description, MAX_COMPACT_ACTION_LABEL_LENGTH, label);
    const keys = (item.keys ?? [])
      .slice(0, MAX_COMPACT_ACTION_KEYS)
      .map((key) => boundedText(key, MAX_COMPACT_ACTION_KEY_LENGTH, "unbound"));
    normalized.push({
      id: item.id,
      label,
      ...(description === undefined ? {} : { description }),
      commandId,
      disabled: sourceDisabled || item.disabled === true,
      ...(item.selected === undefined ? {} : { selected: item.selected }),
      keys: Object.freeze(keys),
    });
  }
  return Object.freeze(normalized);
}

function legendItems(items: readonly NormalizedCompactActionItem[]): readonly KeyboardLegendItem[] {
  return Object.freeze(
    items.map((item) => ({
      label: item.label,
      keys: item.keys,
      disabled: item.disabled,
      ...(item.selected === undefined ? {} : { active: item.selected }),
      ...(item.description === undefined ? {} : { description: item.description }),
    })),
  );
}

function boundedLegendRows(
  items: readonly NormalizedCompactActionItem[],
  showLegend: boolean,
): number {
  if (!showLegend) return 0;
  return Math.max(1, items.length);
}

function boundedPanelRows(rows: number, reserveTrigger: boolean, legendRows: number): number {
  const available = Math.max(1, rows - (reserveTrigger ? 1 : 0));
  return Math.max(1, available - legendRows);
}

function boundedVisibleItems(value: number | undefined, panelRows: number): number {
  const requested = value === undefined || !Number.isSafeInteger(value) ? panelRows : value;
  return Math.max(1, Math.min(MAX_COMPACT_ACTION_ITEMS, panelRows, requested));
}

function boundedText(value: string, maximum: number, fallback: string): string {
  const normalized = value.replace(/[\r\n]+/gu, " ").trim();
  if (normalized.length === 0) return fallback;
  return normalized.length <= maximum ? normalized : boundedGraphemePrefix(normalized, maximum);
}

function boundedCommandId(value: string, fallback: string): string {
  const normalized = boundedText(value, MAX_COMPACT_ACTION_COMMAND_LENGTH, fallback);
  return /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u.test(normalized) ? normalized : fallback;
}

function isDefined<Value>(value: Value | undefined): value is Value {
  return value !== undefined;
}
