import { boundedGraphemePrefix, graphemeMetrics } from "@sytui/controllers";
import {
  View as NativeView,
  type UIChild,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UISemantics,
} from "@sytui/jsx";

import type { CatalogueComponent, StatusBarPartStyles } from "../component-types.ts";
import { cells, fraction, mergeLayout, mergeUIStyle } from "../component-helpers.ts";
import { applyPartStyle, cleanProps, scopedNodeId, scopedView } from "../component-utils.ts";
import { Button, Text } from "../controls.ts";
import { Spacer } from "../layout-primitives.ts";
import { withResponsiveColumns } from "../responsive.ts";
import { boundedColumns, suffixedId } from "./shell-policy.ts";
import { mergeUIClassName } from "../theme.ts";
import { boundedGraphemeText } from "../catalogue-phase2-shared.ts";

export type CatalogueTone = "default" | "muted" | "accent" | "danger" | "success";
export type StatusBarRegion = "left" | "center" | "right";

export interface StatusBarItem {
  readonly id: UIKey;
  readonly label: string;
  readonly value?: string | number | bigint;
  readonly description?: string;
  readonly tone?: CatalogueTone;
  readonly commandId?: string;
  readonly disabled?: boolean;
  /** Assign the item to one of the responsive status regions. */
  readonly region?: StatusBarRegion;
  /** Higher priorities survive narrow-terminal collapse first. */
  readonly priority?: number;
  /** Keep the item visible when lower-priority items are collapsed. */
  readonly required?: boolean;
  /** Set false (or `"never"`) as an alias for `required`. */
  readonly collapse?: boolean | "always" | "never";
}

export interface StatusBarProps extends UICommonProps {
  readonly items?: readonly StatusBarItem[];
  readonly label?: string;
  readonly separator?: string;
  readonly emptyLabel?: string;
  /** Compact mode retains the value while shortening visual labels. */
  readonly compact?: boolean;
  /** Terminal width used for deterministic priority and collapse decisions. */
  readonly columns?: number;
  /** Replace colour-only tone cues with a short ASCII marker. */
  readonly noColor?: boolean;
  /** Optional caller-owned content for each responsive region. */
  readonly left?: UIChild;
  readonly center?: UIChild;
  readonly right?: UIChild;
  readonly partStyles?: StatusBarPartStyles;
}

interface NormalizedStatusItem {
  readonly item: StatusBarItem;
  readonly index: number;
  readonly region: StatusBarRegion;
  readonly text: string;
  readonly width: number;
  readonly required: boolean;
  readonly noColor: boolean;
}

interface StatusSelection {
  readonly items: readonly NormalizedStatusItem[];
  readonly omitted: number;
}

const MAX_STATUS_ITEMS = 512;
const MAX_STATUS_TEXT_LENGTH = 4_096;

/** A one-line live status surface with responsive, optionally actionable items. */
export const StatusBar: CatalogueComponent<StatusBarProps> = (props: StatusBarProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => StatusBar(resolvedProps));
  }
  return renderStatusBar(props);
};

function renderStatusBar(props: StatusBarProps): UIElement {
  const {
    children,
    items = [],
    label = "status",
    separator = " | ",
    emptyLabel = "no status",
    compact = false,
    columns,
    noColor = false,
    left,
    center,
    right,
    className: sourceClassName,
    partStyles,
    ...rest
  } = props;
  const safeColumns = boundedColumns(columns);
  const safeSeparator = boundedStatusText(separator, MAX_STATUS_TEXT_LENGTH, "");
  const normalized = normalizeItems(items, compact, noColor, safeSeparator);
  const selection = selectItems(normalized, safeColumns);
  const sourceStyle = mergeUIStyle(rest.style, partStyles?.root?.style);
  const content = renderStatusContent({
    center,
    children,
    columns: safeColumns,
    emptyLabel,
    id: rest.id,
    items: selection.items,
    label,
    left,
    normalized,
    omitted: selection.omitted,
    partStyles,
    right,
    separator: safeSeparator,
  });
  return NativeView(
    cleanProps({
      ...rest,
      children: content,
      label,
      className: mergeUIClassName(sourceClassName, partStyles?.root?.className),
      style: mergeLayout(sourceStyle, {
        direction: "row",
        width: sourceStyle?.layout?.width ?? fraction(1),
        height: sourceStyle?.layout?.height ?? cells(1),
        gap: sourceStyle?.layout?.gap ?? 0,
        overflow: sourceStyle?.layout?.overflow ?? "clip",
        flexShrink: sourceStyle?.layout?.flexShrink ?? 0,
      }),
      semantics: statusSemantics(rest.semantics, label, normalized.length, selection.omitted),
    }),
  );
}

function renderStatusContent(options: {
  readonly center: UIChild | undefined;
  readonly children: UIChild | undefined;
  readonly columns: number;
  readonly emptyLabel: string;
  readonly id: UIKey | undefined;
  readonly items: readonly NormalizedStatusItem[];
  readonly label: string;
  readonly left: UIChild | undefined;
  readonly normalized: readonly NormalizedStatusItem[];
  readonly omitted: number;
  readonly partStyles: StatusBarPartStyles | undefined;
  readonly right: UIChild | undefined;
  readonly separator: string;
}): readonly UIChild[] {
  if (!usesRegions(options)) {
    return flatChildren({
      children: options.children,
      emptyLabel: options.emptyLabel,
      id: options.id,
      items: options.items,
      omitted: options.omitted,
      partStyles: options.partStyles,
      separator: options.separator,
    });
  }
  return regionChildren({
    children: options.children,
    center: options.center,
    columns: options.columns,
    emptyLabel: options.emptyLabel,
    id: options.id,
    items: options.items,
    label: options.label,
    left: options.left,
    omitted: options.omitted,
    partStyles: options.partStyles,
    right: options.right,
    separator: options.separator,
  });
}

function usesRegions(options: {
  readonly center: UIChild | undefined;
  readonly left: UIChild | undefined;
  readonly normalized: readonly NormalizedStatusItem[];
  readonly partStyles: StatusBarPartStyles | undefined;
  readonly right: UIChild | undefined;
}): boolean {
  return (
    options.left !== undefined ||
    options.center !== undefined ||
    options.right !== undefined ||
    options.partStyles?.left !== undefined ||
    options.partStyles?.center !== undefined ||
    options.partStyles?.right !== undefined ||
    options.normalized.some((entry) => entry.item.region !== undefined)
  );
}

function normalizeItems(
  items: readonly StatusBarItem[],
  compact: boolean,
  noColor: boolean,
  separator: string,
): readonly NormalizedStatusItem[] {
  const seen = new Set<string>();
  const result: NormalizedStatusItem[] = [];
  for (let index = 0; index < items.length && result.length < MAX_STATUS_ITEMS; index += 1) {
    const item = items[index];
    if (item === undefined) continue;
    const id = String(item.id);
    if (seen.has(id)) continue;
    seen.add(id);
    const label = boundedStatusText(item.label, MAX_STATUS_TEXT_LENGTH, "status");
    const value = item.value === undefined ? undefined : String(item.value);
    const tone = item.tone ?? "default";
    const showMarker = noColor && tone !== "default";
    const marker = showMarker ? `${statusMarker(tone)} ` : "";
    const text = boundedStatusText(
      `${marker}${compact ? (value ?? label) : value === undefined ? label : `${label}: ${value}`}`,
      MAX_STATUS_TEXT_LENGTH,
      label,
    );
    const width = textWidth(text);
    result.push({
      item,
      index,
      region: item.region ?? "left",
      text,
      width: Math.max(1, width + (result.length === 0 ? 0 : textWidth(separator))),
      required: item.required === true || item.collapse === false || item.collapse === "never",
      noColor: showMarker,
    });
  }
  return result;
}

function selectItems(items: readonly NormalizedStatusItem[], columns: number): StatusSelection {
  if (items.length === 0) return { items, omitted: 0 };
  const required = items.filter((entry) => entry.required);
  const optional = items
    .filter((entry) => !entry.required)
    .toSorted((left, right) => {
      const priority = safePriority(right.item.priority) - safePriority(left.item.priority);
      return priority === 0 ? left.index - right.index : priority;
    });
  const selected = new Set<NormalizedStatusItem>(required);
  let used = required.reduce((sum, entry) => sum + entry.width, 0);
  const capacity = Math.max(1, columns - 2);
  for (const entry of optional) {
    if (selected.size === 0 || used + entry.width <= capacity) {
      selected.add(entry);
      used += entry.width;
    }
  }
  if (selected.size === 0 && optional[0] !== undefined) selected.add(optional[0]);
  return {
    items: items.filter((entry) => selected.has(entry)),
    omitted: items.length - selected.size,
  };
}

function flatChildren(options: {
  readonly children: UIChild | undefined;
  readonly emptyLabel: string;
  readonly id: UIKey | undefined;
  readonly items: readonly NormalizedStatusItem[];
  readonly omitted: number;
  readonly partStyles: StatusBarPartStyles | undefined;
  readonly separator: string;
}): readonly UIChild[] {
  const entries: UIChild[] =
    options.items.length === 0 && !hasStatusContent(options.children)
      ? [Text({ text: options.emptyLabel, tone: "muted" })]
      : intersperse(
          options.items.map((entry) =>
            statusItem(entry, undefined, options.id, options.partStyles),
          ),
          applyPartStyle(
            Text({ text: options.separator, tone: "muted" }),
            options.partStyles?.separator,
          ),
        );
  if (options.omitted > 0) entries.push(overflowText(options.omitted, options.partStyles));
  if (options.children !== undefined) entries.push(options.children);
  return entries;
}

function regionChildren(options: {
  readonly children: UIChild | undefined;
  readonly center: UIChild | undefined;
  readonly columns: number;
  readonly emptyLabel: string;
  readonly id: UIKey | undefined;
  readonly items: readonly NormalizedStatusItem[];
  readonly label: string;
  readonly left: UIChild | undefined;
  readonly omitted: number;
  readonly partStyles: StatusBarPartStyles | undefined;
  readonly right: UIChild | undefined;
  readonly separator: string;
}): readonly UIElement[] {
  const byRegion = new Map<StatusBarRegion, NormalizedStatusItem[]>([
    ["left", []],
    ["center", []],
    ["right", []],
  ]);
  for (const entry of options.items) byRegion.get(entry.region)?.push(entry);
  return (["left", "center", "right"] as const).map((region) => {
    const custom =
      region === "left" ? options.left : region === "center" ? options.center : options.right;
    const extra = region === "left" ? options.children : undefined;
    const regionItems = byRegion.get(region) ?? [];
    const regionContent: UIChild[] = intersperse(
      regionItems.map((entry) =>
        statusItem(
          entry,
          Math.max(1, Math.floor(options.columns / 3)),
          options.id,
          options.partStyles,
        ),
      ),
      applyPartStyle(
        Text({ text: options.separator, tone: "muted" }),
        options.partStyles?.separator,
      ),
    );
    if (
      region === "left" &&
      regionItems.length === 0 &&
      custom === undefined &&
      extra === undefined &&
      options.items.length === 0
    ) {
      regionContent.push(Text({ text: options.emptyLabel, tone: "muted" }));
    }
    if (custom !== undefined) regionContent.push(custom);
    if (extra !== undefined) regionContent.push(extra);
    if (region === "right" && options.omitted > 0) {
      regionContent.push(overflowText(options.omitted, options.partStyles));
    }
    if (region === "center" && regionContent.length > 0) {
      regionContent.unshift(Spacer({ className: "grow" }));
      regionContent.push(Spacer({ className: "grow" }));
    }
    const regionId = suffixedId(options.id, region);
    return applyPartStyle(
      NativeView(
        cleanProps({
          ...(regionId === undefined ? {} : { id: regionId }),
          children: regionContent,
          label: `${options.label} ${region}`,
          style: mergeLayout(undefined, {
            direction: "row",
            width: fraction(1),
            height: cells(1),
            overflow: "clip",
          }),
          semantics: {
            role: "region",
            name: `${options.label} ${region}`,
            value: `${String(regionItems.length)} status items`,
          },
        }),
      ),
      options.partStyles?.[region],
    );
  });
}

function statusItem(
  entry: NormalizedStatusItem,
  maximumWidth: number | undefined,
  ownerId: UIKey | undefined,
  partStyles: StatusBarPartStyles | undefined,
): UIElement {
  const item = entry.item;
  const value = item.value === undefined ? undefined : String(item.value);
  const visual =
    maximumWidth === undefined ? entry.text : boundedGraphemePrefix(entry.text, maximumWidth);
  const text = applyPartStyle(
    Text({ text: visual, tone: entry.noColor ? "default" : item.tone }),
    partStyles?.value,
  );
  const itemStyle = mergeUIStyle(
    mergeLayout(undefined, {
      direction: "row",
      width: cells(Math.max(1, textWidth(visual))),
      height: cells(1),
      padding: 0,
      overflow: "clip",
    }),
    partStyles?.item?.style,
  );
  const itemClassName = partStyles?.item?.className;
  if (item.commandId === undefined) {
    return scopedView(
      cleanProps({
        label: item.label,
        children: text,
        ...(itemClassName === undefined ? {} : { className: itemClassName }),
        style: itemStyle,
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
      entry.index,
    );
  }
  return Button({
    id: scopedNodeId(ownerId, "status-item", item.id, entry.index),
    label: item.label,
    commandId: item.commandId,
    disabled: item.disabled,
    children: text,
    className: itemClassName,
    style: itemStyle,
    semantics: {
      role: "button",
      name: item.label,
      ...(value === undefined ? {} : { value }),
      ...(item.description === undefined ? {} : { description: item.description }),
    },
  });
}

function overflowText(omitted: number, partStyles: StatusBarPartStyles | undefined): UIElement {
  return applyPartStyle(
    Text({
      text: `+${String(omitted)}`,
      tone: "muted",
      semantics: {
        role: "status",
        name: "collapsed status items",
        value: `${String(omitted)} status items collapsed`,
      },
    }),
    partStyles?.overflow,
  );
}

function hasStatusContent(child: UIChild | undefined): boolean {
  if (child === undefined || child === null || typeof child === "boolean") return false;
  if (Array.isArray(child)) return child.some(hasStatusContent);
  if (typeof child === "string") return child.length > 0;
  return true;
}

function statusSemantics(
  source: UISemantics | undefined,
  label: string,
  itemCount: number,
  omitted: number,
): UISemantics {
  return {
    ...source,
    role: "status",
    name: source?.name ?? label,
    value:
      source?.value ??
      `${String(itemCount)} status items${omitted === 0 ? "" : `; ${String(omitted)} collapsed`}`,
    live: source?.live ?? "polite",
  };
}

function intersperse(items: readonly UIElement[], separator: UIElement): UIElement[] {
  const result: UIElement[] = [];
  items.forEach((item, index) => {
    if (index > 0) result.push(separator);
    result.push(item);
  });
  return result;
}

function statusMarker(tone: Exclude<CatalogueTone, "default">): string {
  switch (tone) {
    case "accent":
      return "[i]";
    case "danger":
      return "[x]";
    case "success":
      return "[+]";
    case "muted":
      return "[-]";
  }
}

function safePriority(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) ? value : 0;
}

function textWidth(value: string): number {
  return Math.max(
    1,
    graphemeMetrics(value).widths.reduce((sum, width) => sum + width, 0),
  );
}

function boundedStatusText(value: string, maximum: number, fallback: string): string {
  const source = value.length > 0 ? value : fallback;
  return boundedGraphemeText(source, maximum, fallback);
}
