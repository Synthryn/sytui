import {
  SelectionController,
  type ComboboxController,
  type TextInputController,
} from "@sytui/controllers";
import {
  Overlay as NativeOverlay,
  View as NativeView,
  createElement,
  type UIActionBinding,
  type UIChild,
  type UIElement,
  type UIKey,
  type StyleClassName,
  type UISemantics,
  retainInputControllerMetadata,
} from "@sytui/jsx";

import { createActionBinding } from "./actions.ts";
import {
  fraction,
  mergeInteraction,
  mergeLayout,
  mergeUIStyle,
  withRole,
  withValue,
} from "./component-helpers.ts";
import { actionBindings, applyPartStyle, cleanProps } from "./component-utils.ts";
import { Input } from "./controls.ts";
import { Menu } from "./menu.ts";
import { Popover } from "./overlays.ts";
import { FailureState } from "./states.ts";
import { suffixedId } from "./catalogue/shell-policy.ts";
import type {
  CatalogueComponent,
  ComboboxPartStyles,
  ComboboxProps,
  MenuItem,
  UIPartStyle,
} from "./component-types.ts";
import { mergeUIClassName } from "./theme.ts";
import { withResponsiveColumns } from "./responsive.ts";

const MAX_COMBOBOX_TEXT_LENGTH = 4_096;

/** A controlled query input paired with a keyboard- and pointer-safe menu. */
export const Combobox: CatalogueComponent<ComboboxProps> = (props: ComboboxProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Combobox(resolvedProps));
  }
  return renderCombobox(props);
};

interface ComboboxModel {
  readonly children: UIChild | undefined;
  readonly className: StyleClassName | undefined;
  readonly closeCommandId: string;
  readonly displayValue: string;
  readonly emptyLabel: string;
  readonly error: string | undefined;
  readonly expanded: boolean;
  readonly id: UIKey | undefined;
  readonly inputBindings: readonly UIActionBinding[];
  readonly label: string;
  readonly loading: boolean;
  readonly maxVisibleItems: number | undefined;
  readonly partStyles: ComboboxPartStyles | undefined;
  readonly placeholder: string;
  readonly query: string;
  readonly queryController: TextInputController | undefined;
  readonly queryControllerValue: string | undefined;
  readonly selectCommandId: string;
  readonly selectedId: UIKey | undefined;
  readonly semantics: ComboboxProps["semantics"];
  readonly style: ComboboxProps["style"];
  readonly unavailable: boolean;
  readonly visibleController: SelectionController | undefined;
  readonly visibleItems: readonly MenuItem[];
}

function renderCombobox(props: ComboboxProps): UIElement {
  const model = comboboxModel(props);
  const inputAnchorId = suffixedId(model.id, "input");
  const input = renderInput({
    className: model.className,
    id: model.id,
    label: model.label,
    value: model.displayValue,
    placeholder: model.placeholder,
    disabled: model.unavailable,
    expanded: model.expanded,
    bindings: model.inputBindings,
    controller:
      model.queryControllerValue === model.displayValue ? model.queryController : undefined,
    controllerAttachment: model.queryController,
    semantics: model.semantics,
    style: model.style,
    error: model.error,
    partStyles: model.partStyles,
    selection: completionSelection(model.query, model.displayValue),
  });
  const menu = styleMenuState(
    Menu({
      id: suffixedId(model.id, "menu"),
      label: `${model.label} options`,
      items: model.visibleItems,
      selectedId: model.selectedId,
      controller: model.visibleController,
      emptyLabel: model.emptyLabel,
      role: "listbox",
      loading: model.loading,
      maxVisibleItems: model.maxVisibleItems,
      selectCommandId: model.selectCommandId,
      closeCommandId: model.closeCommandId,
      columns: props.columns,
      partStyles: menuPartStyles(model.partStyles),
      style: { layout: { direction: "column", overflow: "scroll" } },
    }),
    menuStatePart(model.partStyles, model.visibleItems.length, model.loading),
  );
  const popover = renderPopover({
    id: model.id,
    anchorId: model.queryController === undefined ? inputAnchorId : model.id,
    label: model.label,
    menu,
    expanded: model.expanded,
    closeCommandId: model.closeCommandId,
    loading: model.loading,
    columns: props.columns,
    partStyles: model.partStyles,
  });
  return NativeView(
    cleanProps({
      id: model.id,
      children: comboboxChildren({
        input,
        popover,
        error: model.error,
        id: model.id,
        label: model.label,
        children: model.children,
        partStyles: model.partStyles,
      }),
      label: model.label,
      style: mergeLayout(mergeUIStyle(model.style, model.partStyles?.root?.style), {
        direction: "column",
        width: model.style?.layout?.width ?? fraction(1),
        overflow: "clip",
      }),
      semantics: withRole(
        {
          ...model.semantics,
          value: model.semantics?.value ?? (model.displayValue || model.emptyLabel),
          state: {
            ...model.semantics?.state,
            disabled: model.unavailable,
            expanded: model.expanded,
          },
        },
        "combobox",
        model.label,
      ),
      className: mergeUIClassName(model.className, model.partStyles?.root?.className),
    }),
  );
}

function comboboxModel(props: ComboboxProps): ComboboxModel {
  const enhancedProps = props;
  const {
    children,
    items,
    selectedId,
    query: sourceQuery = "",
    open = false,
    placeholder = "type to filter",
    emptyLabel = "no matches",
    loading = false,
    error,
    label = "combobox",
    disabled = false,
    controller,
    openCommandId = "combobox.open",
    closeCommandId = "combobox.close",
    selectCommandId = "combobox.select",
    bindings,
    className,
    id,
    semantics,
    style,
  } = enhancedProps;
  const partStyles = enhancedProps.partStyles;
  const queryController = enhancedProps.queryController;
  const queryControllerValue = queryController?.snapshot.value;
  const query = boundedText(queryControllerValue ?? controller?.snapshot.query ?? sourceQuery);
  const safeLabel = boundedText(label, "combobox");
  const safePlaceholder = boundedText(placeholder, "type to filter");
  const safeEmptyLabel = boundedText(emptyLabel, "no matches");
  const normalizedError = normalizeError(error);
  const styledDisabled = isDisabled(disabled, style, semantics);
  const unavailable = styledDisabled || loading;
  const expanded = (controller?.snapshot.open ?? open) && !styledDisabled;
  const normalizedItems = normalizeItems(items);
  const selectedIdFromController = selectedItemId(controller);
  const effectiveSelectedId = selectedId ?? selectedIdFromController;
  const selected = normalizedItems.find((item) => sameKey(item.id, effectiveSelectedId));
  const visibleItems = filterItems(normalizedItems, query).map((item) => ({
    ...item,
    commandId: item.commandId ?? selectCommandId,
  }));
  const visibleController = controllerForItems(controller, visibleItems);
  const autocomplete = enhancedProps.autocomplete ?? enhancedProps.autoComplete;
  const completion = inlineCompletion(visibleItems, query, expanded ? autocomplete : undefined);
  const allowsFreeForm = enhancedProps.freeForm ?? enhancedProps.allowFreeForm ?? true;
  const displayValue = displayValueFor(
    query,
    selected?.label,
    completion,
    expanded,
    allowsFreeForm,
  );
  const inputBindings =
    bindings ??
    comboboxInputBindings(expanded ? closeCommandId : openCommandId, expanded, unavailable);
  return {
    children,
    className,
    closeCommandId,
    displayValue,
    emptyLabel: safeEmptyLabel,
    error: normalizedError,
    expanded,
    id,
    inputBindings,
    label: safeLabel,
    loading,
    maxVisibleItems: enhancedProps.maxVisibleItems,
    partStyles,
    placeholder: safePlaceholder,
    query,
    queryController,
    queryControllerValue,
    selectCommandId,
    selectedId: effectiveSelectedId,
    semantics,
    style,
    unavailable,
    visibleController,
    visibleItems,
  };
}

export type { ComboboxPartStyles, ComboboxProps };

function renderInput(options: {
  readonly className: StyleClassName | undefined;
  readonly id: UIKey | undefined;
  readonly label: string;
  readonly value: string;
  readonly placeholder: string;
  readonly disabled: boolean;
  readonly expanded: boolean;
  readonly bindings: readonly UIActionBinding[];
  readonly controller: TextInputController | undefined;
  readonly controllerAttachment: TextInputController | undefined;
  readonly semantics: ComboboxProps["semantics"];
  readonly style: ComboboxProps["style"];
  readonly error: string | undefined;
  readonly partStyles: ComboboxPartStyles | undefined;
  readonly selection: Readonly<{ readonly start: number; readonly end: number }> | undefined;
}): UIElement {
  const input = Input({
    className: options.className,
    id: options.controllerAttachment === undefined ? suffixedId(options.id, "input") : undefined,
    label: options.label,
    value: options.value,
    placeholder: options.placeholder,
    disabled: options.disabled,
    bindings: options.bindings,
    controller: options.controller,
    selectionStart: options.selection?.start,
    selectionEnd: options.selection?.end,
    partStyles:
      options.partStyles?.query === undefined && options.partStyles?.input === undefined
        ? undefined
        : { root: options.partStyles?.query, input: options.partStyles?.input },
    semantics: inputSemantics(options),
    style: mergeLayout(options.style, { width: fraction(1), overflow: "clip" }),
  });
  return options.controllerAttachment === undefined
    ? input
    : retainInputControllerMetadata(input, options.controllerAttachment);
}

function comboboxChildren(options: {
  readonly input: UIElement;
  readonly popover: UIElement;
  readonly error: string | undefined;
  readonly id: UIKey | undefined;
  readonly label: string;
  readonly children: UIChild | undefined;
  readonly partStyles: ComboboxPartStyles | undefined;
}): readonly UIChild[] {
  const children: UIChild[] = [options.input, options.popover];
  if (options.error !== undefined) {
    children.push(
      FailureState({
        id: suffixedId(options.id, "error"),
        className: options.partStyles?.error?.className,
        label: `${options.label} error`,
        message: options.error,
        style: options.partStyles?.error?.style,
      }),
    );
  }
  if (options.children !== undefined) children.push(options.children);
  return children;
}

function inputSemantics(options: {
  readonly label: string;
  readonly value: string;
  readonly disabled: boolean;
  readonly expanded: boolean;
  readonly semantics: ComboboxProps["semantics"];
  readonly error: string | undefined;
}): UISemantics {
  const description = inputDescription(options.semantics, options.error);
  return withRole(
    withValue(
      {
        ...options.semantics,
        ...(description === undefined ? {} : { description }),
        state: {
          ...options.semantics?.state,
          disabled: options.disabled,
          expanded: options.expanded,
        },
      },
      options.value,
    ),
    "textbox",
    options.label,
  );
}

function inputDescription(
  semantics: ComboboxProps["semantics"],
  error: string | undefined,
): string | undefined {
  if (error === undefined) return semantics?.description;
  if (semantics?.description === undefined) return `error: ${error}`;
  return `${semantics.description}; error: ${error}`;
}

function normalizeError(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const normalized = boundedText(value).trim();
  return normalized.length === 0 ? undefined : normalized;
}

function isDisabled(
  disabled: boolean,
  style: ComboboxProps["style"],
  semantics: ComboboxProps["semantics"],
): boolean {
  return disabled || style?.interaction?.disabled === true || semantics?.state?.disabled === true;
}

function renderPopover(options: {
  readonly id: UIKey | undefined;
  readonly anchorId: UIKey | undefined;
  readonly label: string;
  readonly menu: UIElement;
  readonly expanded: boolean;
  readonly closeCommandId: string;
  readonly loading: boolean;
  readonly columns?: number;
  readonly partStyles: ComboboxPartStyles | undefined;
}): UIElement {
  const anchorId = options.anchorId;
  const panel = NativeOverlay(
    cleanProps({
      id: suffixedId(options.id, "panel"),
      layer: "popover",
      label: `${options.label} option panel`,
      children: options.menu,
      className: options.partStyles?.panel?.className,
      style: mergeInteraction(
        mergeLayout(options.partStyles?.panel?.style, {
          direction: "column",
          overflow: "clip",
        }),
        {
          disabled: !options.expanded,
          focusable: false,
        },
      ),
      semantics: {
        name: `${options.label} option panel`,
        relationships: anchorId === undefined ? [] : [anchorId],
        role: "region",
      },
    }),
  );
  const backdrop = closeSurface({
    id: suffixedId(options.id, "close"),
    label: options.label,
    commandId: options.closeCommandId,
    disabled: !options.expanded || options.loading,
    partStyle: options.partStyles?.backdrop,
  });
  return Popover({
    id: suffixedId(options.id, "popover"),
    label: `${options.label} options`,
    description: `choose a value for ${options.label}`,
    open: options.expanded,
    transparent: true,
    dismissible: !options.loading,
    closeCommandId: options.closeCommandId,
    anchorId,
    columns: options.columns,
    role: "listbox",
    layer: "popover",
    partStyles:
      options.partStyles === undefined ||
      (options.partStyles.popover === undefined &&
        options.partStyles.content === undefined &&
        options.partStyles.backdrop === undefined)
        ? undefined
        : {
            root: options.partStyles.popover,
            content: options.partStyles.content,
            backdrop: options.partStyles.backdrop,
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

function selectedItemId(controller: ComboboxController | undefined): UIKey | undefined {
  if (controller === undefined) return undefined;
  if (controller.snapshot.selectedId !== null) return controller.snapshot.selectedId;
  const index = controller.snapshot.selectedIndices[0];
  return index === undefined ? undefined : controller.snapshot.items[index]?.id;
}

function controllerForItems(
  controller: ComboboxController | undefined,
  items: readonly MenuItem[],
): SelectionController | undefined {
  if (controller === undefined) return undefined;
  const snapshot = controller.snapshot;
  const ids = items.map((item) => String(item.id));
  if (
    snapshot.items.length === ids.length &&
    snapshot.items.every((item, index) => item.id === ids[index])
  ) {
    return controller;
  }
  const idSet = new Set(ids);
  const activeId =
    snapshot.activeId !== null && idSet.has(snapshot.activeId) ? snapshot.activeId : null;
  const selectedIds = Object.freeze(snapshot.selectedIds.filter((id) => idSet.has(id)));
  const selectionAnchorId =
    snapshot.selectionAnchorId !== null && idSet.has(snapshot.selectionAnchorId)
      ? snapshot.selectionAnchorId
      : null;
  return new SelectionController({
    items: items.map((item) => ({
      id: String(item.id),
      label: item.label ?? String(item.id),
      ...(item.disabled === undefined ? {} : { disabled: item.disabled }),
    })),
    activeId,
    selectedIds,
    selectionAnchorId,
    selectionMode: snapshot.selectionMode,
    loop: snapshot.loop,
    controlled: snapshot.controlled,
  });
}

function filterItems(items: readonly MenuItem[], query: string): readonly MenuItem[] {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) return items;
  return items.filter((item) => {
    const haystack = `${item.label ?? item.id} ${item.description ?? ""}`.toLowerCase();
    return haystack.includes(normalized);
  });
}

function normalizeItems(items: readonly MenuItem[]): readonly MenuItem[] {
  const seen = new Set<string>();
  const normalized: MenuItem[] = [];
  for (const item of items) {
    const key = String(item.id);
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push({
      ...item,
      label: boundedText(item.label, key),
      ...(item.description === undefined ? {} : { description: boundedText(item.description) }),
    });
  }
  return Object.freeze(normalized);
}

function inlineCompletion(
  items: readonly MenuItem[],
  query: string,
  mode: ComboboxProps["autocomplete"],
): string | undefined {
  if (
    query.length === 0 ||
    mode === undefined ||
    mode === false ||
    mode === "none" ||
    mode === "list"
  ) {
    return undefined;
  }
  const normalizedQuery = query.toLocaleLowerCase();
  const item = items.find(
    (candidate) =>
      candidate.disabled !== true &&
      (candidate.label ?? "").toLocaleLowerCase().startsWith(normalizedQuery),
  );
  const label = item?.label;
  return label !== undefined && label.length > query.length ? label : undefined;
}

function displayValueFor(
  query: string,
  selectedLabel: string | undefined,
  completion: string | undefined,
  expanded: boolean,
  allowsFreeForm: boolean,
): string {
  if (query.length === 0) return selectedLabel ?? "";
  if (!expanded && !allowsFreeForm) return selectedLabel ?? "";
  return completion ?? query;
}

function completionSelection(
  query: string,
  displayValue: string,
): Readonly<{ readonly start: number; readonly end: number }> | undefined {
  if (query.length === 0 || displayValue.length <= query.length) return undefined;
  return { start: query.length, end: displayValue.length };
}

function menuPartStyles(
  partStyles: ComboboxPartStyles | undefined,
):
  | { readonly root: ComboboxPartStyles["content"]; readonly item: ComboboxPartStyles["item"] }
  | undefined {
  if (partStyles?.content === undefined && partStyles?.item === undefined) return undefined;
  return { root: partStyles?.content, item: partStyles?.item };
}

function menuStatePart(
  partStyles: ComboboxPartStyles | undefined,
  itemCount: number,
  loading: boolean,
): UIPartStyle | undefined {
  if (partStyles === undefined) return undefined;
  return loading ? partStyles.loading : itemCount === 0 ? partStyles.empty : undefined;
}

function styleMenuState(menu: UIElement, part: UIPartStyle | undefined): UIElement {
  if (part === undefined || menu.children.length !== 1) return menu;
  const child = menu.children[0];
  if (child === undefined || child.kind !== "text") return menu;
  return createElement(menu.kind, menu.props, [applyPartStyle(child, part)], menu.key);
}

function sameKey(left: UIKey, right: UIKey | undefined): boolean {
  return right !== undefined && String(left) === String(right);
}

function boundedText(value: string | undefined, fallback = ""): string {
  const source = value ?? fallback;
  const normalized = source.replace(/[\r\n]+/gu, " ");
  if (normalized.length <= MAX_COMBOBOX_TEXT_LENGTH) return normalized;
  return Array.from(normalized).slice(0, MAX_COMBOBOX_TEXT_LENGTH).join("");
}

function comboboxInputBindings(
  commandId: string,
  expanded: boolean,
  disabled: boolean,
): readonly UIActionBinding[] {
  return Object.freeze([
    createActionBinding({
      commandId,
      title: expanded ? "close combobox" : "open combobox",
      disabled,
      keyboardRoutes: Object.freeze(
        expanded
          ? [{ keys: ["Escape"] }, { keys: ["ArrowDown"] }, { keys: ["ArrowUp"] }]
          : [{ keys: ["Enter"] }, { keys: [" "] }, { keys: ["ArrowDown"] }, { keys: ["ArrowUp"] }],
      ),
      pointerRoutes: Object.freeze([{ gesture: "activate", button: "primary" }]),
    }),
    ...actionBindings("combobox.clear", "clear combobox", disabled, ["Control+U"]),
  ]);
}

function closeSurface(options: {
  readonly id: UIKey | undefined;
  readonly label: string;
  readonly commandId: string;
  readonly disabled: boolean;
  readonly partStyle: ComboboxPartStyles["backdrop"] | undefined;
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
  const layout = mergeLayout(undefined, {
    direction: "column",
    width: fraction(1),
    height: { kind: "percent", basisPoints: 10_000 },
  });
  return NativeView(
    cleanProps({
      id: options.id,
      className: options.partStyle?.className,
      label: closeLabel,
      stacking: "backdrop",
      children: "",
      style: {
        ...mergeUIStyle(
          mergeInteraction(layout, { disabled: options.disabled, focusable: false }),
          options.partStyle?.style,
        ),
        interaction: {
          ...mergeInteraction(layout, { disabled: options.disabled, focusable: false }).interaction,
          ...options.partStyle?.style?.interaction,
          pointerEvents: "auto",
        },
      },
      semantics: withRole({ state: { disabled: options.disabled } }, "region", closeLabel),
      bindings,
    }),
  );
}
