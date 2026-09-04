import {
  View as NativeView,
  type UIActionBinding,
  type UIChild,
  type UICommonProps,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";

import { createActionBinding } from "./actions.ts";
import {
  disableBindings,
  mergeInteraction,
  mergeLayout,
  mergeUIStyle,
  withRelationships,
  withRole,
} from "./component-helpers.ts";
import {
  actionBindings,
  activeTabIndex,
  applyPartStyle,
  cleanProps,
  collectionActionId,
  scopedView,
  scopedNodeId,
} from "./component-utils.ts";
import { boundedColumns, responsiveMode } from "./catalogue/shell-policy.ts";
import { Text } from "./controls.ts";
import type { CatalogueComponent, UIPartStyles } from "./component-types.ts";
import { withResponsiveColumns } from "./responsive.ts";
import { mergeUIClassName } from "./theme.ts";

const MAX_RADIO_GROUP_LABEL_LENGTH = 4_096;
const MAX_RADIO_GROUP_DESCRIPTION_LENGTH = 16_384;

export type RadioGroupPartStyles = UIPartStyles<"group" | "item" | "indicator" | "label">;

/** A stable option identity and label for a single-choice group. */
export interface RadioGroupItem {
  readonly id: UIKey;
  readonly label: string;
  readonly value?: string;
  readonly description?: string;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly commandId?: string;
}

export interface RadioGroupProps extends UICommonProps {
  readonly label?: string;
  readonly items: readonly RadioGroupItem[];
  readonly selectedId?: UIKey;
  readonly orientation?: "horizontal" | "vertical";
  /** Terminal width used to switch horizontal groups to a reachable column. */
  readonly columns?: number;
  readonly emptyLabel?: string;
  readonly disabled?: boolean;
  /** Loading groups retain their selection while making every route inert. */
  readonly loading?: boolean;
  readonly error?: string;
  /** Adds arrow/Home/End routes to each radio item. */
  readonly navigation?: boolean;
  readonly selectCommandId?: string;
  readonly partStyles?: RadioGroupPartStyles;
}

/**
 * A controlled single-choice group with portable keyboard and pointer routes.
 *
 * The closed semantic vocabulary has no radiogroup role, so the group is a
 * region related to its radio children rather than inventing a new contract.
 */
export const RadioGroup: CatalogueComponent<RadioGroupProps> = (
  props: RadioGroupProps,
): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => RadioGroup(resolvedProps));
  }
  const {
    children,
    items,
    selectedId,
    label: sourceLabel = "radio group",
    orientation = "vertical",
    columns,
    emptyLabel: sourceEmptyLabel = "no options",
    disabled = false,
    loading = false,
    error: sourceError,
    navigation = true,
    selectCommandId = "radio-group.select",
    partStyles,
    bindings,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_RADIO_GROUP_LABEL_LENGTH, "radio group");
  const emptyLabel = boundedText(sourceEmptyLabel, MAX_RADIO_GROUP_LABEL_LENGTH, "no options");
  const error = boundedOptional(sourceError, MAX_RADIO_GROUP_DESCRIPTION_LENGTH);
  const groupStyle = mergeUIStyle(rest.style, partStyles?.group?.style);
  const model = radioGroupModel({
    items,
    selectedId,
    disabled,
    loading,
    columns,
    orientation,
    styleDisabled: radioGroupStyleDisabled(groupStyle, rest.semantics?.state?.disabled, partStyles),
  });
  const itemChildren = renderRadioItems({
    items: model.items,
    activeIndex: model.activeIndex,
    loading,
    disabled: model.disabled,
    navigation,
    orientation: model.orientation,
    selectCommandId,
    groupId: rest.id,
    ownerId: rest.id,
    partStyles,
  });
  const content = groupContent(itemChildren, emptyLabel, error, children);
  const semanticDescription = groupDescription(rest.semantics?.description, loading, error);
  const relationships = model.items
    .map((item, index) => scopedNodeId(rest.id, "radio", item.id, index))
    .filter((id): id is NonNullable<typeof id> => id !== undefined);

  return NativeView(
    cleanProps({
      ...rest,
      children: content,
      label,
      className: mergeUIClassName(rest.className, partStyles?.group?.className),
      style: mergeInteraction(
        mergeLayout(groupStyle, {
          direction: model.orientation === "vertical" ? "column" : "row",
          gap: groupStyle?.layout?.gap ?? 1,
          overflow: groupStyle?.layout?.overflow ?? "clip",
        }),
        { disabled: model.disabled, focusable: false },
      ),
      semantics: withRole(
        withRelationships(
          {
            ...rest.semantics,
            ...(semanticDescription === undefined ? {} : { description: semanticDescription }),
            value: rest.semantics?.value ?? activeValue(model.active, emptyLabel),
            state: { ...rest.semantics?.state, disabled: model.disabled },
          },
          relationships,
        ),
        "region",
        label,
      ),
      bindings: model.disabled ? disableBindings(bindings) : bindings,
    }),
  );
};

function radioGroupStyleDisabled(
  groupStyle: UICommonProps["style"],
  semanticDisabled: boolean | undefined,
  partStyles: RadioGroupPartStyles | undefined,
): boolean {
  return (
    groupStyle?.interaction?.disabled === true ||
    semanticDisabled === true ||
    partStyles?.item?.style?.interaction?.disabled === true
  );
}

interface RadioGroupModel {
  readonly items: readonly RadioGroupItem[];
  readonly activeIndex: number;
  readonly active: RadioGroupItem | undefined;
  readonly disabled: boolean;
  readonly orientation: "horizontal" | "vertical";
}

function radioGroupModel(options: {
  readonly items: readonly RadioGroupItem[];
  readonly selectedId: UIKey | undefined;
  readonly disabled: boolean;
  readonly loading: boolean;
  readonly columns: number | undefined;
  readonly orientation: "horizontal" | "vertical";
  readonly styleDisabled: boolean;
}): RadioGroupModel {
  const activeIndex = activeTabIndex(options.items, options.selectedId);
  const enabledCount = options.items.reduce(
    (count, item) => count + (item.disabled === true ? 0 : 1),
    0,
  );
  const disabled =
    options.disabled || options.loading || enabledCount === 0 || options.styleDisabled;
  return {
    items: options.items,
    activeIndex,
    active: activeIndex < 0 ? undefined : options.items[activeIndex],
    disabled,
    orientation:
      responsiveMode(boundedColumns(options.columns)) === "narrow"
        ? "vertical"
        : options.orientation,
  };
}

function renderRadioItems(options: {
  readonly items: readonly RadioGroupItem[];
  readonly activeIndex: number;
  readonly loading: boolean;
  readonly disabled: boolean;
  readonly navigation: boolean;
  readonly orientation: "horizontal" | "vertical";
  readonly selectCommandId: string;
  readonly groupId: UIKey | undefined;
  readonly ownerId: UIKey | undefined;
  readonly partStyles: RadioGroupPartStyles | undefined;
}): UIElement[] {
  return options.items.map((item, index) => {
    const itemDisabled = options.disabled || item.disabled === true;
    const itemLabel = boundedText(item.label, MAX_RADIO_GROUP_LABEL_LENGTH, "option");
    const itemDescription = boundedOptional(item.description, MAX_RADIO_GROUP_DESCRIPTION_LENGTH);
    const selected = item.disabled !== true && options.activeIndex === index;
    const focused = selected && !options.disabled;
    const value = boundedOptional(item.value, MAX_RADIO_GROUP_LABEL_LENGTH);
    const activation = actionBindings(
      item.commandId ?? options.selectCommandId,
      `select ${itemLabel}`,
      itemDisabled,
      ["Enter", " "],
      options.groupId === undefined
        ? undefined
        : collectionActionId(options.groupId, "radio", item.id, index),
    );
    const bindings = [
      ...activation,
      ...(options.navigation && (focused || options.activeIndex === index || options.disabled)
        ? radioNavigationBindings(itemLabel, itemDisabled, options.orientation)
        : []),
    ];
    const itemStyle = mergeUIStyle(
      mergeLayout(undefined, {
        direction: "row",
        width: { kind: "fraction", weight: 1 },
        gap: 1,
        overflow: "clip",
      }),
      options.partStyles?.item?.style,
    );
    const indicator = applyPartStyle(
      Text({ text: radioMarker(selected, options.loading) }),
      options.partStyles?.indicator,
    );
    const labelElement = applyPartStyle(Text({ text: itemLabel }), options.partStyles?.label);
    return scopedView(
      cleanProps({
        label: itemLabel,
        children: [indicator, labelElement],
        className: options.partStyles?.item?.className,
        style: mergeInteraction(itemStyle, { disabled: itemDisabled, focusable: focused }),
        semantics: withRole(
          {
            ...(value === undefined ? {} : { value }),
            ...(itemDescription === undefined ? {} : { description: itemDescription }),
            ...(options.groupId === undefined ? {} : { relationships: [options.groupId] }),
            state: { checked: selected, selected, disabled: itemDisabled },
          },
          "radio",
          itemLabel,
        ),
        bindings,
      }),
      options.ownerId,
      "radio",
      item.id,
      index,
    );
  });
}

function radioMarker(selected: boolean, loading: boolean): string {
  if (loading) return "(~)";
  return selected ? "(*)" : "( )";
}

function radioNavigationBindings(
  label: string,
  disabled: boolean,
  orientation: "horizontal" | "vertical",
): readonly UIActionBinding[] {
  const previousKey = orientation === "vertical" ? "ArrowUp" : "ArrowLeft";
  const nextKey = orientation === "vertical" ? "ArrowDown" : "ArrowRight";
  return Object.freeze([
    navigationBinding("selection.previous", `previous ${label}`, previousKey, { disabled }),
    navigationBinding("selection.next", `next ${label}`, nextKey, { disabled }),
    navigationBinding("selection.first", `first ${label}`, "Home", { disabled }),
    navigationBinding("selection.last", `last ${label}`, "End", { disabled }),
  ]);
}

function groupContent(
  itemChildren: readonly UIElement[],
  emptyLabel: string,
  error: string | undefined,
  children: UIChild | undefined,
): UIChild[] {
  const content: UIChild[] = [...itemChildren];
  if (itemChildren.length === 0) content.push(Text({ text: emptyLabel, tone: "muted" }));
  if (error !== undefined) content.push(Text({ text: error, tone: "danger" }));
  if (children !== undefined) content.push(children);
  return content;
}

function navigationBinding(
  commandId: string,
  title: string,
  key: string,
  options: { readonly disabled: boolean },
): UIActionBinding {
  return createActionBinding({
    commandId,
    title,
    disabled: options.disabled,
    keyboardRoutes: [{ keys: [key] }],
    pointerRoutes: [],
  });
}

function activeValue(item: RadioGroupItem | undefined, fallback: string): string {
  return item === undefined
    ? fallback
    : boundedText(item.value ?? item.label, MAX_RADIO_GROUP_LABEL_LENGTH, fallback);
}

function groupDescription(
  source: string | undefined,
  loading: boolean,
  error: string | undefined,
): string | undefined {
  const parts = [
    source === undefined ? undefined : boundedOptional(source, MAX_RADIO_GROUP_DESCRIPTION_LENGTH),
    loading ? "loading" : undefined,
    error === undefined ? undefined : `error: ${error}`,
  ].filter((part): part is string => part !== undefined && part.length > 0);
  return parts.length === 0 ? undefined : parts.join("; ");
}

function boundedOptional(value: string | undefined, maximum: number): string | undefined {
  if (value === undefined) return undefined;
  const bounded = boundedText(value, maximum, "");
  return bounded.length === 0 ? undefined : bounded;
}

function boundedText(value: string, maximum: number, fallback: string): string {
  const normalized = value.replace(/[\r\n]+/gu, " ").trim();
  if (normalized.length === 0) return fallback;
  return Array.from(normalized).slice(0, maximum).join("");
}
