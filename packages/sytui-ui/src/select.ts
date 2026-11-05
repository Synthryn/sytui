import type { SelectionController } from "@sytui/controllers";
import {
  Overlay as NativeOverlay,
  View as NativeView,
  createElement,
  type UIActionBinding,
  type UIChild,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UISemantics,
} from "@sytui/jsx";
import { createActionBinding } from "./actions.ts";
import {
  fraction,
  mergeInteraction,
  mergeLayout,
  mergeUIStyle,
  withDisabled,
  withExpanded,
  withRole,
  withValue,
} from "./component-helpers.ts";
import { actionBindings, applyPartStyle, cleanProps } from "./component-utils.ts";
import { Button, Text } from "./controls.ts";
import { Icon } from "./icon.ts";
import { List, type ListProps } from "./list.ts";
import { Menu } from "./menu.ts";
import { Popover } from "./overlays.ts";
import { FailureState } from "./states.ts";
import { suffixedId } from "./catalogue/shell-policy.ts";
import { matchingSelectionSnapshot } from "./controllers.ts";
import { mergeUIClassName } from "./theme.ts";
import type { CatalogueComponent, ListItem, MenuItem, UIPartStyles } from "./component-types.ts";
import { boundedText as boundedCatalogText } from "./catalogue-phase2-shared.ts";

const MAX_SELECT_TEXT_LENGTH = 4_096;
const DEFAULT_LABEL = "select";
const DEFAULT_PLACEHOLDER = "select an option";
const DEFAULT_EMPTY_LABEL = "no options";

/** A single selectable value shared with the list renderer. */
export interface SelectItem extends Omit<ListItem, "label"> {
  readonly label?: string;
  /** Optional replacement for the default text cell. */
  readonly content?: UIChild;
  /** Compact visual text while retaining `label` as the accessible name. */
  readonly displayLabel?: string;
  /** Flat item grouping; contiguous groups are rendered under one heading. */
  readonly group?: string;
  /** Explicit group or separator entries for menu-like select surfaces. */
  readonly kind?: "item" | "separator" | "group";
  readonly type?: "item" | "separator" | "group";
  readonly separator?: boolean;
  readonly items?: readonly SelectItem[];
}

/** Alias for callers who use option terminology for a single-choice control. */
export type SelectOption = SelectItem;

export type SelectPartStyles = UIPartStyles<
  | "root"
  | "trigger"
  | "triggerContent"
  | "content"
  | "clear"
  | "popover"
  | "panel"
  | "options"
  | "item"
  | "group"
  | "backdrop"
  | "error"
>;

export interface SelectProps extends UICommonProps {
  readonly label?: string;
  readonly items: readonly SelectItem[];
  readonly selectedId?: UIKey;
  readonly selectedIds?: readonly UIKey[];
  /** Explicit selection mode; `multiple` is a short alias for multiple mode. */
  readonly selectionMode?: "single" | "multiple";
  readonly multiple?: boolean;
  /** Controlled visibility for the option surface. */
  readonly open?: boolean;
  readonly placeholder?: string;
  readonly emptyLabel?: string;
  /** Maximum number of option rows materialized around the active item. */
  readonly maxVisibleItems?: number;
  /** Advertise printable-key routes on the active option. */
  readonly typeahead?: boolean;
  /** Add a separate clear control with keyboard and pointer routes. */
  readonly clearable?: boolean;
  readonly clearCommandId?: string;
  /** Validation or loading failure text shown below the control. */
  readonly error?: string;
  readonly disabled?: boolean;
  /** Optional headless selection state used when item identity matches. */
  readonly controller?: SelectionController;
  readonly openCommandId?: string;
  readonly closeCommandId?: string;
  /** Command emitted when an enabled option is activated. */
  readonly selectCommandId?: string;
  readonly partStyles?: SelectPartStyles;
}

interface SelectModelBase {
  readonly id: UIKey | undefined;
  readonly label: string;
  readonly emptyLabel: string;
  readonly error: string | undefined;
  readonly rich: boolean;
  readonly activeId: UIKey | undefined;
  readonly selectedId: UIKey | undefined;
  readonly selectedIds: readonly string[];
  readonly selectionMode: "single" | "multiple";
  readonly triggerValue: string;
  readonly triggerDisabled: boolean;
  readonly expanded: boolean;
  readonly typeahead: boolean;
  readonly maxVisibleItems: number | undefined;
  readonly openCommandId: string;
  readonly closeCommandId: string;
  readonly clearable: boolean;
  readonly clearCommandId: string;
  readonly partStyles: SelectPartStyles | undefined;
}

type SelectModel = SelectModelBase &
  (
    | { readonly rich: true; readonly menuItems: readonly MenuItem[] }
    | { readonly rich: false; readonly listItems: ListProps["items"] }
  );

type NormalizedSelectItem = Omit<SelectItem, "items" | "label"> & {
  readonly label: string;
  readonly items?: readonly NormalizedSelectItem[];
};

function selectModel(options: {
  readonly id: UIKey | undefined;
  readonly sourceItems: readonly SelectItem[];
  readonly selectedId: UIKey | undefined;
  readonly selectedIds: readonly UIKey[] | undefined;
  readonly sourceSelectionMode: SelectProps["selectionMode"];
  readonly multiple: boolean;
  readonly open: boolean;
  readonly sourceLabel: string;
  readonly sourcePlaceholder: string;
  readonly sourceEmptyLabel: string;
  readonly maxVisibleItems: number | undefined;
  readonly typeahead: boolean;
  readonly clearable: boolean;
  readonly clearCommandId: string;
  readonly sourceError: string | undefined;
  readonly disabled: boolean;
  readonly controller: SelectionController | undefined;
  readonly openCommandId: string;
  readonly closeCommandId: string;
  readonly selectCommandId: string;
  readonly partStyles: SelectPartStyles | undefined;
  readonly style: SelectProps["style"];
}): SelectModel {
  const label = boundedText(options.sourceLabel, DEFAULT_LABEL);
  const placeholder = boundedText(options.sourcePlaceholder, DEFAULT_PLACEHOLDER);
  const emptyLabel = boundedText(options.sourceEmptyLabel, DEFAULT_EMPTY_LABEL);
  const error = normalizeOptionalText(options.sourceError);
  const items = normalizeItems(options.sourceItems);
  const selection =
    options.controller === undefined
      ? undefined
      : matchingSelectionSnapshot(
          options.controller.snapshot,
          actionableSelectItems(items).map((item) => item.id),
        );
  const selectionMode =
    options.sourceSelectionMode ??
    (options.multiple || (options.selectedIds !== undefined && options.selectedIds.length > 1)
      ? "multiple"
      : (selection?.selectionMode ?? "single"));
  const effectiveSelectedIds = selectedIdsFor(
    items,
    options.selectedId,
    options.selectedIds,
    selection,
    selectionMode,
  );
  const selectedIdSet = new Set(effectiveSelectedIds);
  const selectionProvided =
    selection !== undefined ||
    options.selectedId !== undefined ||
    options.selectedIds !== undefined;
  const selectedLabels = actionableSelectItems(items)
    .filter((item) => selectedIdSet.has(String(item.id)))
    .map((item) => item.label);
  const triggerValue = selectedLabels.length
    ? boundedText(selectedLabels.join(", "), placeholder)
    : items.length === 0
      ? emptyLabel
      : placeholder;
  const rootStyle = mergeUIStyle(options.style, options.partStyles?.root?.style);
  const triggerStyle = mergeUIStyle(rootStyle, options.partStyles?.trigger?.style);
  const unavailable = options.disabled || triggerStyle?.interaction?.disabled === true;
  const triggerDisabled =
    unavailable || actionableSelectItems(items).every((item) => item.disabled === true);
  const rich = options.typeahead || selectionMode === "multiple" || hasRichItems(items);
  const common = {
    id: options.id,
    label,
    emptyLabel,
    error,
    rich,
    activeId: selection?.activeId ?? effectiveSelectedIds[0],
    selectedId: effectiveSelectedIds[0],
    selectedIds: effectiveSelectedIds,
    selectionMode,
    triggerValue,
    triggerDisabled,
    expanded: options.open && !unavailable,
    typeahead: options.typeahead,
    maxVisibleItems: boundedMaxVisibleItems(options.maxVisibleItems),
    openCommandId: options.openCommandId,
    closeCommandId: options.closeCommandId,
    clearable: options.clearable,
    clearCommandId: options.clearCommandId,
    partStyles: options.partStyles,
  };
  if (rich) {
    return {
      ...common,
      rich: true,
      menuItems: menuItemsFor(
        items,
        selectedIdSet,
        options.selectCommandId,
        selectionMode === "multiple",
      ),
    };
  }
  return {
    ...common,
    rich: false,
    listItems: items.map((item) => ({
      ...item,
      commandId: item.commandId ?? options.selectCommandId,
      selected:
        selectedIdSet.has(String(item.id)) || (!selectionProvided && item.selected === true),
    })),
  };
}

/**
 * A controlled single- or multiple-choice trigger and option list.
 *
 * Select intentionally does not own open or selected state. The trigger and
 * list emit portable commands, while SelectionController supplies the active
 * item snapshot when its item identity matches the current props.
 */
export const Select: CatalogueComponent<SelectProps> = (props: SelectProps): UIElement => {
  const {
    children,
    items: sourceItems,
    selectedId,
    selectedIds,
    selectionMode: sourceSelectionMode,
    multiple = false,
    open = false,
    label: sourceLabel = DEFAULT_LABEL,
    placeholder: sourcePlaceholder = DEFAULT_PLACEHOLDER,
    emptyLabel: sourceEmptyLabel = DEFAULT_EMPTY_LABEL,
    maxVisibleItems,
    typeahead = false,
    clearable = false,
    clearCommandId = "select.clear",
    error: sourceError,
    disabled = false,
    controller,
    openCommandId = "select.open",
    closeCommandId = "select.close",
    selectCommandId = "select.select",
    bindings,
    partStyles,
    id,
    semantics,
    style,
    className,
    ...rest
  } = props;
  const model = selectModel({
    id,
    sourceItems,
    selectedId,
    selectedIds,
    sourceSelectionMode,
    multiple,
    open,
    sourceLabel,
    sourcePlaceholder,
    sourceEmptyLabel,
    maxVisibleItems,
    typeahead,
    clearable,
    clearCommandId,
    sourceError,
    disabled,
    controller,
    openCommandId,
    closeCommandId,
    selectCommandId,
    partStyles,
    style,
  });
  const { label, emptyLabel, error } = model;
  const trigger = renderTrigger(model, semantics, error, bindings);
  const overlay = renderOptions(model, controller, emptyLabel);
  const clear = renderClear(model);
  const feedback = renderError(model, error);
  const rootChildren: UIChild[] = [
    trigger,
    overlay,
    ...(clear === undefined ? [] : [clear]),
    ...(feedback === undefined ? [] : [feedback]),
  ];
  if (children !== undefined) rootChildren.push(children);
  return NativeView(
    cleanProps({
      ...rest,
      id,
      className: mergeUIClassName(className, partStyles?.root?.className),
      children: rootChildren,
      label,
      style: mergeLayout(mergeUIStyle(style, partStyles?.root?.style), {
        direction: "column",
        overflow: "clip",
      }),
      semantics: withRole(
        {
          ...semantics,
          value: semantics?.value ?? model.triggerValue,
          state: {
            ...semantics?.state,
            disabled: model.triggerDisabled,
            expanded: model.expanded,
          },
        },
        "region",
        label,
      ),
    }),
  );
};

function renderTrigger(
  model: SelectModel,
  semantics: UISemantics | undefined,
  error: string | undefined,
  bindings: SelectProps["bindings"],
): UIElement {
  const triggerDescription =
    error === undefined
      ? semantics?.description
      : semantics?.description === undefined
        ? `error: ${error}`
        : `${semantics.description}; error: ${error}`;
  return Button({
    id: suffixedId(model.id, "trigger"),
    className: model.partStyles?.trigger?.className,
    label: model.label,
    disabled: model.triggerDisabled,
    commandId: model.expanded ? model.closeCommandId : model.openCommandId,
    bindings:
      bindings ??
      actionBindings(
        model.expanded ? model.closeCommandId : model.openCommandId,
        model.expanded ? `close ${model.label}` : `open ${model.label}`,
        model.triggerDisabled,
        model.expanded
          ? ["Enter", " ", "ArrowDown", "ArrowUp", "Escape"]
          : ["Enter", " ", "ArrowDown", "ArrowUp"],
      ),
    semantics: withRole(
      withValue(
        withExpanded(
          withDisabled(
            {
              ...semantics,
              ...(triggerDescription === undefined ? {} : { description: triggerDescription }),
            },
            model.triggerDisabled,
          ),
          model.expanded,
        ),
        semantics?.value ?? model.triggerValue,
      ),
      "button",
      model.label,
    ),
    style: mergeUIStyle(
      { layout: { width: fraction(1), overflow: "clip" } },
      model.partStyles?.trigger?.style,
    ),
    partStyles:
      model.partStyles?.triggerContent === undefined && model.partStyles?.content === undefined
        ? undefined
        : { content: model.partStyles?.triggerContent ?? model.partStyles?.content },
    children: [
      Text({ text: model.triggerValue, className: "grow" }),
      Icon({
        name: model.expanded ? "chevron-up" : "chevron-down",
        className: "fg-muted",
        cellFallback: Text({ text: model.expanded ? "▴" : "▾" }),
      }),
    ],
  });
}

function renderClear(model: SelectModel): UIElement | undefined {
  if (!model.clearable) return undefined;
  const disabled = model.triggerDisabled || model.selectedIds.length === 0;
  return Button({
    id: suffixedId(model.id, "clear"),
    className: model.partStyles?.clear?.className,
    label: `clear ${model.label}`,
    disabled,
    commandId: model.clearCommandId,
    bindings: actionBindings(model.clearCommandId, `clear ${model.label}`, disabled, ["Control+U"]),
    style: model.partStyles?.clear?.style,
    semantics: withRole(
      withDisabled({ value: "clear" }, disabled),
      "button",
      `clear ${model.label}`,
    ),
    children: Text({ text: "clear" }),
  });
}

function renderOptions(
  model: SelectModel,
  controller: SelectionController | undefined,
  emptyLabel: string,
): UIElement {
  const options = model.rich
    ? applyGroupPartStyle(
        Menu({
          id: suffixedId(model.id, "options"),
          label: `${model.label} options`,
          items: model.menuItems,
          selectedId: model.selectionMode === "single" ? model.selectedId : undefined,
          controller,
          emptyLabel,
          navigation: true,
          maxVisibleItems: model.maxVisibleItems,
          typeahead: model.typeahead,
          role: "listbox",
          partStyles: {
            root: model.partStyles?.options,
            item: model.partStyles?.item,
            content: model.partStyles?.triggerContent ?? model.partStyles?.content,
          },
        }),
        model.partStyles?.group,
      )
    : List({
        id: suffixedId(model.id, "options"),
        label: `${model.label} options`,
        items: model.listItems,
        selectedId: model.selectionMode === "single" ? model.selectedId : undefined,
        controller,
        emptyLabel,
        maxVisibleItems: model.maxVisibleItems,
        navigation: true,
        partStyles: {
          root: model.partStyles?.options,
          item: model.partStyles?.item,
        },
        style: { layout: { overflow: "scroll" } },
      });
  const anchorId = suffixedId(model.id, "trigger");
  const panel = NativeOverlay(
    cleanProps({
      id: suffixedId(model.id, "panel"),
      className: model.partStyles?.panel?.className,
      layer: "popover",
      label: `${model.label} option panel`,
      children: options,
      style: mergeInteraction(
        mergeLayout(model.partStyles?.panel?.style, {
          direction: "column",
          overflow: "clip",
        }),
        {
          disabled: model.triggerDisabled,
          focusable: false,
        },
      ),
      semantics: withRole(
        anchorId === undefined ? {} : { relationships: [anchorId] },
        "region",
        `${model.label} option panel`,
      ),
    }),
  );
  const backdrop = outsideCloseSurface({
    id: suffixedId(model.id, "close"),
    label: model.label,
    commandId: model.closeCommandId,
    disabled: !model.expanded,
    partStyle: model.partStyles?.backdrop,
  });
  return Popover({
    id: suffixedId(model.id, "popover"),
    label: `${model.label} options`,
    description: `choose a value for ${model.label}`,
    open: model.expanded,
    transparent: true,
    dismissible: true,
    closeCommandId: model.closeCommandId,
    anchorId,
    role: model.rich ? "listbox" : "menu",
    layer: "popover",
    partStyles:
      model.partStyles?.popover === undefined ? undefined : { root: model.partStyles.popover },
    style: {
      layout: {
        direction: "row",
        width: { kind: "percent", basisPoints: 10_000 },
        height: { kind: "percent", basisPoints: 10_000 },
        overflow: "clip",
      },
      interaction: { focusable: false },
    },
    children: [panel, backdrop],
  });
}

function applyGroupPartStyle(element: UIElement, part: SelectPartStyles["group"]): UIElement {
  if (part === undefined) return element;
  const children = element.children.map((child) => applyGroupPartStyle(child, part));
  const next = children.every((child, index) => child === element.children[index])
    ? element
    : createElement(element.kind, element.props, children, element.key);
  const id = next.props.id;
  return typeof id === "string" && id.includes(":menu-group:") ? applyPartStyle(next, part) : next;
}

function renderError(model: SelectModel, error: string | undefined): UIElement | undefined {
  return error === undefined
    ? undefined
    : FailureState({
        id: suffixedId(model.id, "error"),
        className: model.partStyles?.error?.className,
        label: `${model.label} error`,
        message: error,
        style: model.partStyles?.error?.style,
      });
}

function outsideCloseSurface(options: {
  readonly id: UIKey | undefined;
  readonly label: string;
  readonly commandId: string;
  readonly disabled: boolean;
  readonly partStyle: SelectPartStyles["backdrop"];
}): UIElement {
  const closeLabel = `close ${options.label}`;
  const bindings: readonly UIActionBinding[] = Object.freeze([
    createActionBinding({
      commandId: options.commandId,
      title: closeLabel,
      disabled: options.disabled,
      keyboardRoutes: Object.freeze([]),
      pointerRoutes: Object.freeze([
        Object.freeze({ gesture: "activate" as const, button: "primary" as const }),
        Object.freeze({ gesture: "context" as const, button: "secondary" as const }),
      ]),
    }),
  ]);
  const style = mergeInteraction(
    mergeLayout(undefined, {
      direction: "column",
      width: fraction(1),
      height: { kind: "percent", basisPoints: 10_000 },
    }),
    { disabled: options.disabled, focusable: false },
  );
  return NativeView(
    cleanProps({
      id: options.id,
      className: options.partStyle?.className,
      label: closeLabel,
      stacking: "backdrop",
      children: Text({ text: "" }),
      style: {
        ...mergeUIStyle(style, options.partStyle?.style),
        interaction: {
          ...style.interaction,
          ...options.partStyle?.style?.interaction,
          pointerEvents: "auto",
        },
      },
      semantics: withRole({ state: { disabled: options.disabled } }, "region", closeLabel),
      bindings,
    }),
  );
}

function selectedIdsFor(
  items: readonly NormalizedSelectItem[],
  selectedId: UIKey | undefined,
  selectedIds: readonly UIKey[] | undefined,
  selection: ReturnType<typeof matchingSelectionSnapshot>,
  mode: "single" | "multiple",
): readonly string[] {
  if (selection !== undefined) return selection.selectedIds;
  const actionable = actionableSelectItems(items);
  const requested = selectedIds ?? (selectedId === undefined ? undefined : [selectedId]);
  if (requested !== undefined) {
    if (requested.length === 0) return [];
    if (requested.length === 1) {
      const id = requested[0];
      const item = actionable.find((candidate) => String(candidate.id) === String(id));
      return item === undefined || item.disabled === true ? [] : [String(item.id)];
    }
    const itemsById = new Map<string, NormalizedSelectItem>();
    for (const item of actionable) {
      const key = String(item.id);
      if (!itemsById.has(key)) itemsById.set(key, item);
    }
    const result: string[] = [];
    const selected = new Set<string>();
    for (const id of requested) {
      const key = String(id);
      const item = itemsById.get(key);
      if (item === undefined || item.disabled === true) continue;
      if (mode === "single") return [key];
      if (selected.has(key)) continue;
      result.push(key);
      selected.add(key);
    }
    return result;
  }
  return actionable
    .filter((item) => item.selected === true && item.disabled !== true)
    .slice(0, mode === "single" ? 1 : undefined)
    .map((item) => String(item.id));
}

function actionableSelectItems(
  items: readonly NormalizedSelectItem[],
  parentDisabled = false,
): readonly NormalizedSelectItem[] {
  const result: NormalizedSelectItem[] = [];
  for (const item of items) {
    if (item.separator === true || item.kind === "separator" || item.type === "separator") continue;
    const disabled = parentDisabled || item.disabled === true;
    if (item.kind === "group" || item.type === "group" || item.items !== undefined) {
      result.push(...actionableSelectItems(item.items ?? [], disabled));
    } else {
      result.push(disabled && item.disabled !== true ? { ...item, disabled: true } : item);
    }
  }
  return result;
}

function normalizeItems(items: readonly SelectItem[]): readonly NormalizedSelectItem[] {
  const seen = new Set<string>();
  const normalized: NormalizedSelectItem[] = [];
  for (const item of items) {
    const key = String(item.id);
    if (seen.has(key)) continue;
    seen.add(key);
    const { items: childItems, label: itemLabel, ...rest } = item;
    normalized.push({
      ...rest,
      label: boundedText(itemLabel ?? String(item.id), "option"),
      ...(rest.description === undefined
        ? {}
        : { description: normalizeOptionalText(rest.description) }),
      ...(childItems === undefined ? {} : { items: normalizeItems(childItems) }),
    });
  }
  return normalized;
}

function menuItemsFor(
  items: readonly NormalizedSelectItem[],
  selectedIds: ReadonlySet<string>,
  commandId: string,
  multiple: boolean,
  parentDisabled = false,
): readonly MenuItem[] {
  const result: MenuItem[] = [];
  let groupName: string | undefined;
  let groupItems: MenuItem[] = [];
  const flushGroup = (): void => {
    if (groupName === undefined || groupItems.length === 0) return;
    result.push({
      id: `select-group:${groupName}:${result.length}`,
      label: groupName,
      kind: "group",
      items: groupItems,
    });
    groupName = undefined;
    groupItems = [];
  };
  for (const item of items) {
    if (item.group !== undefined && item.group !== groupName) {
      flushGroup();
      groupName = boundedText(item.group, "group");
    }
    if (item.group === undefined) flushGroup();
    const selected = selectedIds.has(String(item.id));
    const mapped: MenuItem = {
      ...item,
      ...(parentDisabled ? { disabled: true } : {}),
      label: item.label,
      commandId: item.commandId ?? commandId,
      selected,
      ...(multiple
        ? {
            checkbox: true,
            checked: selected,
          }
        : {}),
      ...(item.displayLabel === undefined || item.content !== undefined
        ? {}
        : { content: Text({ text: boundedText(item.displayLabel, item.label) }) }),
      ...(item.items === undefined
        ? {}
        : {
            items: menuItemsFor(
              item.items,
              selectedIds,
              commandId,
              multiple,
              parentDisabled || item.disabled === true,
            ),
          }),
    };
    if (groupName === undefined) result.push(mapped);
    else groupItems.push(mapped);
  }
  flushGroup();
  return result;
}

function hasRichItems(items: readonly SelectItem[]): boolean {
  return items.some(
    (item) =>
      item.content !== undefined ||
      item.displayLabel !== undefined ||
      item.group !== undefined ||
      item.kind !== undefined ||
      item.type !== undefined ||
      item.separator === true ||
      item.items !== undefined,
  );
}

function boundedMaxVisibleItems(value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || value <= 0) return 1;
  return Math.min(65_536, value);
}

function normalizeOptionalText(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const normalized = boundedText(value, "").trim();
  return normalized.length === 0 ? undefined : normalized;
}

function boundedText(value: string, fallback: string): string {
  return boundedCatalogText(value, MAX_SELECT_TEXT_LENGTH, fallback);
}
