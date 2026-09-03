import type { CatalogueComponent, StatusBarPartStyles } from "../component-types.ts";
import {
  View as NativeView,
  type UIChild,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UISemantics,
} from "@sytui/jsx";
import { cells, mergeLayout, mergeUIStyle } from "../component-helpers.ts";
import { applyPartStyle, cleanProps, scopedNodeId, scopedView } from "../component-utils.ts";
import { Button, Text } from "../controls.ts";
import { mergeUIClassName } from "../theme.ts";

export type CatalogueTone = "default" | "muted" | "accent" | "danger" | "success";

export interface StatusBarItem {
  readonly id: UIKey;
  readonly label: string;
  readonly value?: string | number | bigint;
  readonly description?: string;
  readonly tone?: CatalogueTone;
  readonly commandId?: string;
  readonly disabled?: boolean;
}

export interface StatusBarProps extends UICommonProps {
  readonly items?: readonly StatusBarItem[];
  readonly label?: string;
  readonly separator?: string;
  readonly emptyLabel?: string;
  /** Compact mode retains the value while shortening visual labels. */
  readonly compact?: boolean;
  readonly partStyles?: StatusBarPartStyles;
}

/** A one-line live status surface with optional keyboard/mouse actions. */
export const StatusBar: CatalogueComponent<StatusBarProps> = (props: StatusBarProps): UIElement => {
  const {
    children,
    items = [],
    label = "status",
    separator = " | ",
    emptyLabel = "no status",
    compact = false,
    className: sourceClassName,
    partStyles,
    ...rest
  } = props;
  const rootStyle = mergeUIStyle(rest.style, partStyles?.root?.style);
  const entries =
    items.length === 0 && !hasStatusContent(children)
      ? [Text({ text: emptyLabel, tone: "muted" })]
      : intersperse(
          items.map((item, index) => statusItem(item, compact, rest.id, index, partStyles)),
          Text({ text: separator, tone: "muted" }),
        );
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? entries : [...entries, children],
      label,
      style: mergeLayout(rootStyle, {
        direction: "row",
        height: cells(1),
        gap: rootStyle?.layout?.gap ?? 1,
        overflow: rootStyle?.layout?.overflow ?? "scroll",
      }),
      semantics: statusSemantics(rest.semantics, label, items.length),
      className: mergeUIClassName(sourceClassName, partStyles?.root?.className),
    }),
  );
};

function hasStatusContent(child: UIChild | undefined): boolean {
  if (child === undefined || child === null || typeof child === "boolean") return false;
  if (Array.isArray(child)) return child.some(hasStatusContent);
  if (typeof child === "string") return child.length > 0;
  return true;
}

function statusItem(
  item: StatusBarItem,
  compact: boolean,
  ownerId: UIKey | undefined,
  index: number,
  partStyles: StatusBarPartStyles | undefined,
): UIElement {
  const value = item.value === undefined ? undefined : String(item.value);
  const visual = compact
    ? (value ?? item.label)
    : value === undefined
      ? item.label
      : `${item.label}: ${value}`;
  const text = applyPartStyle(Text({ text: visual, tone: item.tone }), partStyles?.value);
  const itemClassName = partStyles?.item?.className;
  const itemStyle = partStyles?.item?.style;
  if (item.commandId === undefined) {
    return scopedView(
      cleanProps({
        label: item.label,
        children: text,
        ...(itemClassName === undefined ? {} : { className: itemClassName }),
        style: mergeUIStyle(
          mergeLayout(undefined, { direction: "row", overflow: "clip" }),
          itemStyle,
        ),
        semantics: {
          role: "status",
          name: item.label,
          ...(value === undefined ? {} : { value }),
          ...(item.description === undefined ? {} : { description: item.description }),
        },
      }),
      ownerId,
      "status-item",
      item.id,
      index,
    );
  }
  return Button({
    id: scopedNodeId(ownerId, "status-item", item.id, index),
    label: item.label,
    commandId: item.commandId,
    disabled: item.disabled,
    children: text,
    className: itemClassName,
    style: mergeUIStyle(
      mergeLayout(undefined, { padding: 0, height: cells(1), overflow: "clip" }),
      itemStyle,
    ),
    semantics: {
      role: "button",
      name: item.label,
      ...(value === undefined ? {} : { value }),
      ...(item.description === undefined ? {} : { description: item.description }),
    },
  });
}

function statusSemantics(
  source: UISemantics | undefined,
  label: string,
  itemCount: number,
): UISemantics {
  return {
    ...source,
    role: "status",
    name: source?.name ?? label,
    value: source?.value ?? `${String(itemCount)} status items`,
    live: source?.live ?? "polite",
  };
}

function intersperse(items: readonly UIElement[], separator: UIElement): readonly UIElement[] {
  const result: UIElement[] = [];
  items.forEach((item, index) => {
    if (index > 0) result.push(separator);
    result.push(item);
  });
  return result;
}
