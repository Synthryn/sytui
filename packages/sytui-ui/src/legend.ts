import type { CatalogueComponent } from "./component-types.ts";
import { boundedGraphemePrefix, graphemeMetrics } from "@sytui/controllers";
import { type CommandKeymapInspection, type UnicodeProfileId } from "@sytui/core";
import {
  Text as NativeText,
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UISemantics,
  type UIStyle,
} from "@sytui/jsx";
import { mergeLayout } from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";
import { withResponsiveColumns } from "./responsive.ts";

export const DEFAULT_KEYBOARD_LEGEND_COLUMNS = 80;
export const MAX_KEYBOARD_LEGEND_COLUMNS = 32_768;
export const MAX_KEYBOARD_LEGEND_ITEMS = 512;
export const MAX_KEYBOARD_LEGEND_ROUTES = 16;
export const MAX_KEYBOARD_LEGEND_LABEL_LENGTH = 4_096;
export const MAX_KEYBOARD_LEGEND_KEY_LENGTH = 512;
export const MAX_KEYBOARD_LEGEND_DESCRIPTION_LENGTH = 4_096;

/** The inspectable keymap shape accepted by {@link KeyboardLegend}. */
export type KeyboardLegendInspection = Pick<CommandKeymapInspection, "legend" | "truncated"> &
  Partial<Pick<CommandKeymapInspection, "layers">>;

/** A small, public legend item that does not require exposing command identity. */
export interface KeyboardLegendItem {
  readonly label: string;
  /** Alternative routes for the same action. A route may contain multiple strokes. */
  readonly keys: readonly string[];
  readonly active?: boolean;
  readonly disabled?: boolean;
  readonly description?: string;
  /** Optional layer label used when `showLayers` is enabled. */
  readonly layer?: string;
}

export interface KeyboardLegendProps extends UICommonProps {
  /** Static legend entries. Ignored when `inspection` is supplied. */
  readonly items?: readonly KeyboardLegendItem[];
  /** A keymap snapshot from `inspectKeymap` or a command registry observer. */
  readonly inspection?: KeyboardLegendInspection;
  readonly label?: string;
  /** Terminal width supplied to the native text layout boundary. */
  readonly columns?: number;
  /** Unicode width profile supplied to the native text layout boundary. */
  readonly unicodeProfile?: UnicodeProfileId;
  /** Maximum entries materialized from either input source. */
  readonly maxItems?: number;
  /** Controlled expansion state, normally derived from the focused surface. */
  readonly expanded?: boolean;
  /** Convenience focus signal for callers that do not need separate state. */
  readonly focused?: boolean;
  readonly emptyLabel?: string;
  readonly truncatedLabel?: string;
  /** Render inspectable command layers as accessible headings. */
  readonly showLayers?: boolean;
}

/** Displays bounded keyboard help while preserving keymap state for assistive output. */
export const KeyboardLegend: CatalogueComponent<KeyboardLegendProps> = (
  props: KeyboardLegendProps,
): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => KeyboardLegend(resolvedProps));
  }
  const {
    children,
    items,
    inspection,
    label: sourceLabel = "keyboard shortcuts",
    columns,
    unicodeProfile,
    maxItems,
    expanded,
    focused,
    emptyLabel = "no shortcuts",
    truncatedLabel = "some shortcuts omitted",
    showLayers = false,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_KEYBOARD_LEGEND_LABEL_LENGTH, "keyboard shortcuts");
  const safeColumns = boundedColumns(columns);
  const isExpanded = expanded ?? focused ?? true;
  const source =
    inspection === undefined ? normalizeItems(items ?? []) : itemsFromInspection(inspection);
  const itemLimit = boundedItemLimit(maxItems);
  const visibleItems = source.items.slice(0, itemLimit);
  const truncated = source.truncated || source.items.length > visibleItems.length;
  const entries =
    visibleItems.length === 0
      ? [
          NativeText({
            text: boundedText(emptyLabel, MAX_KEYBOARD_LEGEND_LABEL_LENGTH, "no shortcuts"),
          }),
        ]
      : renderLegendEntries(
          visibleItems,
          source.layerOrder,
          isExpanded,
          safeColumns,
          showLayers,
          unicodeProfile,
        );
  if (truncated) {
    entries.push(
      NativeText({
        text: boundedText(
          truncatedLabel,
          MAX_KEYBOARD_LEGEND_LABEL_LENGTH,
          "some shortcuts omitted",
        ),
        style: { paint: { emphasis: ["dim"] } },
        semantics: {
          role: "status",
          name: "keyboard shortcut limit",
          value: "some shortcuts omitted",
          live: "polite",
        },
      }),
    );
  }
  const value = `${String(visibleItems.length)} shortcuts${truncated ? "; some omitted" : ""}`;
  return NativeView(
    cleanProps({
      ...rest,
      children: children ?? entries,
      label,
      style: legendStyle(rest.style, isExpanded),
      semantics: legendSemantics(rest.semantics, label, isExpanded, value),
    }),
  );
};

interface NormalizedLegendSource {
  readonly items: readonly KeyboardLegendItem[];
  readonly truncated: boolean;
  readonly layerOrder: readonly string[];
}

function itemsFromInspection(inspection: KeyboardLegendInspection): NormalizedLegendSource {
  const items: KeyboardLegendItem[] = [];
  const legend = inspection.legend;
  for (let index = 0; index < legend.length && index < MAX_KEYBOARD_LEGEND_ITEMS; index += 1) {
    const entry = legend[index];
    if (entry === undefined) continue;
    const keys = entry.routes
      .slice(0, MAX_KEYBOARD_LEGEND_ROUTES)
      .map((route) => boundedText(route.display, MAX_KEYBOARD_LEGEND_KEY_LENGTH, "unbound"));
    if (keys.length === 0) continue;
    items.push({
      label: entry.label,
      keys,
      active: entry.active,
      disabled: entry.disabled,
      layer: boundedText(entry.layer, MAX_KEYBOARD_LEGEND_LABEL_LENGTH, "default"),
    });
  }
  return {
    items,
    truncated: inspection.truncated || legend.length > MAX_KEYBOARD_LEGEND_ITEMS,
    layerOrder: inspection.layers?.map((layer) => layer.id) ?? [],
  };
}

function normalizeItems(items: readonly KeyboardLegendItem[]): NormalizedLegendSource {
  const normalized: KeyboardLegendItem[] = [];
  for (let index = 0; index < items.length && index < MAX_KEYBOARD_LEGEND_ITEMS; index += 1) {
    const item = items[index];
    if (item === undefined) continue;
    normalized.push({
      label: boundedText(item.label, MAX_KEYBOARD_LEGEND_LABEL_LENGTH, "shortcut"),
      keys: item.keys
        .slice(0, MAX_KEYBOARD_LEGEND_ROUTES)
        .map((key) => boundedText(key, MAX_KEYBOARD_LEGEND_KEY_LENGTH, "unbound")),
      ...(item.active === undefined ? {} : { active: item.active }),
      ...(item.disabled === undefined ? {} : { disabled: item.disabled }),
      ...(item.description === undefined
        ? {}
        : {
            description: boundedText(
              item.description,
              MAX_KEYBOARD_LEGEND_DESCRIPTION_LENGTH,
              "shortcut",
            ),
          }),
      ...(item.layer === undefined
        ? {}
        : { layer: boundedText(item.layer, MAX_KEYBOARD_LEGEND_LABEL_LENGTH, "default") }),
    });
  }
  return { items: normalized, truncated: items.length > MAX_KEYBOARD_LEGEND_ITEMS, layerOrder: [] };
}

function renderLegendEntries(
  items: readonly KeyboardLegendItem[],
  layerOrder: readonly string[],
  expanded: boolean,
  columns: number,
  showLayers: boolean,
  profile: UnicodeProfileId | undefined,
): UIElement[] {
  if (!showLayers) return items.map((item) => legendItem(item, expanded, columns, profile));
  const grouped = new Map<string, KeyboardLegendItem[]>();
  for (const item of items) {
    const layer = item.layer ?? "default";
    const group = grouped.get(layer);
    if (group === undefined) grouped.set(layer, [item]);
    else group.push(item);
  }
  const order: string[] = [];
  for (const layer of layerOrder) {
    if (grouped.has(layer)) order.push(layer);
  }
  for (const layer of grouped.keys()) {
    if (!order.includes(layer)) order.push(layer);
  }
  const entries: UIElement[] = [];
  for (const layer of order) {
    const group = grouped.get(layer);
    if (group === undefined) continue;
    entries.push(layerHeading(layer, group.length, columns, profile));
    entries.push(...group.map((item) => legendItem(item, expanded, columns, profile)));
  }
  return entries;
}

function layerHeading(
  layer: string,
  count: number,
  columns: number,
  profile: UnicodeProfileId | undefined,
): UIElement {
  const label = boundedText(layer, MAX_KEYBOARD_LEGEND_LABEL_LENGTH, "default");
  const text = nativeText(`${label} (${String(count)})`, columns, profile);
  return NativeText({
    text,
    style: { paint: { emphasis: ["bold"] } },
    semantics: {
      role: "heading",
      name: label,
      value: `${String(count)} shortcuts`,
    },
  });
}

function legendItem(
  item: KeyboardLegendItem,
  expanded: boolean,
  columns: number,
  profile: UnicodeProfileId | undefined,
): UIElement {
  const keys = item.keys.length === 0 ? "unbound" : item.keys.join(" / ");
  const label = boundedText(item.label, MAX_KEYBOARD_LEGEND_LABEL_LENGTH, "shortcut");
  const visual = nativeText(expanded ? `${keys}  ${label}` : `${keys} ${label}`, columns, profile);
  const disabled = item.disabled === true;
  const active = item.active === true;
  const state = {
    ...(item.disabled === undefined ? {} : { disabled }),
    ...(item.active === undefined ? {} : { selected: active }),
  };
  const semantics: UISemantics = {
    role: "listitem",
    name: label,
    value: boundedText(keys, MAX_KEYBOARD_LEGEND_KEY_LENGTH, "unbound"),
    ...(item.description === undefined ? {} : { description: item.description }),
    ...(Object.keys(state).length === 0 ? {} : { state }),
  };
  const paint = active
    ? { foreground: "accent", emphasis: ["bold"] as const }
    : disabled
      ? { foreground: "muted", emphasis: ["dim"] as const }
      : undefined;
  const style: UIStyle = {
    layout: {
      direction: "row",
      width: { kind: "percent", basisPoints: 10_000 },
      overflow: "clip",
    },
    interaction: { disabled, focusable: false },
    ...(paint === undefined ? {} : { paint }),
  };
  return NativeView(
    cleanProps({
      children: NativeText({ text: visual }),
      label,
      style,
      semantics,
    }),
  );
}

function legendStyle(style: UIStyle | undefined, expanded: boolean): UIStyle {
  return mergeLayout(style, {
    direction: expanded ? "column" : "row",
    width: style?.layout?.width ?? { kind: "percent", basisPoints: 10_000 },
    overflow: style?.layout?.overflow ?? (expanded ? "clip" : "scroll"),
  });
}

function legendSemantics(
  source: UISemantics | undefined,
  label: string,
  expanded: boolean,
  value: string,
): UISemantics {
  return {
    ...source,
    role: "list",
    name: source?.name ?? label,
    value: source?.value ?? value,
    state: { ...source?.state, expanded },
  };
}

function boundedColumns(value: number | undefined): number {
  if (value === undefined) return DEFAULT_KEYBOARD_LEGEND_COLUMNS;
  if (!Number.isSafeInteger(value)) return 1;
  return Math.max(1, Math.min(MAX_KEYBOARD_LEGEND_COLUMNS, value));
}

function boundedItemLimit(value: number | undefined): number {
  if (value === undefined) return MAX_KEYBOARD_LEGEND_ITEMS;
  if (!Number.isSafeInteger(value)) return 1;
  return Math.max(1, Math.min(MAX_KEYBOARD_LEGEND_ITEMS, value));
}

function boundedText(value: string, maximum: number, fallback: string): string {
  const normalized = value.replace(/[\r\n]+/gu, " ").trim();
  if (normalized.length === 0) return fallback;
  if (normalized.length <= maximum) return normalized;
  return boundedGraphemePrefix(normalized, maximum);
}

function nativeText(value: string, columns: number, profile: UnicodeProfileId | undefined): string {
  const limit = boundedColumns(columns);
  if (value.length === 0 || measureText(value, profile) <= limit) return value;
  const paragraphs = value.split(/\r\n|\r|\n/u);
  const lines: string[] = [];
  for (const paragraph of paragraphs) {
    const words = paragraph.split(" ");
    let line = "";
    let lineWidth = 0;
    for (const word of words) {
      if (word.length === 0) continue;
      const chunks = wrapWord(word, limit, profile);
      if (chunks.length > 1) {
        if (line.length > 0) lines.push(line);
        lines.push(...chunks.slice(0, -1));
        line = chunks.at(-1) ?? "";
        lineWidth = measureText(line, profile);
        continue;
      }
      const first = chunks[0] ?? "";
      const wordWidth = measureText(first, profile);
      if (line.length > 0 && lineWidth + 1 + wordWidth > limit) {
        lines.push(line);
        line = "";
        lineWidth = 0;
      }
      line = line.length === 0 ? first : `${line} ${first}`;
      lineWidth += line.length === first.length ? wordWidth : wordWidth + 1;
    }
    lines.push(line);
  }
  return lines.join("\n");
}

function measureText(value: string, profile: UnicodeProfileId | undefined): number {
  const metrics = graphemeMetrics(value);
  let total = 0;
  for (let index = 0; index < metrics.widths.length; index += 1) {
    total += clusterCellWidth(value, metrics, index, profile);
  }
  return total;
}

function wrapWord(
  value: string,
  columns: number,
  profile: UnicodeProfileId | undefined,
): readonly string[] {
  const chunks: string[] = [];
  let chunk = "";
  let width = 0;
  const metrics = graphemeMetrics(value);
  for (let index = 0; index < metrics.widths.length; index += 1) {
    const clusterWidth = clusterCellWidth(value, metrics, index, profile);
    const start = metrics.boundaries[index] ?? 0;
    const end = metrics.boundaries[index + 1] ?? value.length;
    const cluster = value.slice(start, end);
    if (clusterWidth > columns) {
      if (chunk.length > 0) chunks.push(chunk);
      chunks.push("�");
      chunk = "";
      width = 0;
      continue;
    }
    if (width > 0 && width + clusterWidth > columns) {
      chunks.push(chunk);
      chunk = "";
      width = 0;
    }
    chunk += cluster;
    width += clusterWidth;
  }
  if (chunk.length > 0) chunks.push(chunk);
  return chunks.length === 0 ? [""] : chunks;
}

function clusterCellWidth(
  value: string,
  metrics: ReturnType<typeof graphemeMetrics>,
  index: number,
  profile: UnicodeProfileId | undefined,
): number {
  const width = metrics.widths[index] ?? 1;
  if (profile !== "sytui-unicode-17-cjk-wide-v1" || width !== 1) return width;
  const start = metrics.boundaries[index] ?? 0;
  const end = metrics.boundaries[index + 1] ?? value.length;
  return hasCjkWideAmbiguousCodePoint(value.slice(start, end)) ? 2 : width;
}

// Keep local wrapping consistent with the native CJK-wide profile.
const CJK_WIDE_AMBIGUOUS_RANGES = [
  [0xa1, 0xa1],
  [0xa4, 0xa4],
  [0xa7, 0xa7],
  [0xae, 0xae],
  [0xb0, 0xb3],
  [0xb6, 0xb7],
  [0xb9, 0xb9],
  [0xbc, 0xbf],
  [0xd7, 0xd7],
  [0xf7, 0xf7],
  [0x387, 0x387],
  [0x2010, 0x2010],
  [0x2013, 0x2016],
  [0x2018, 0x2019],
  [0x201c, 0x201d],
  [0x2020, 0x2022],
  [0x2024, 0x2027],
  [0x2030, 0x2030],
  [0x2032, 0x2033],
  [0x2035, 0x2035],
  [0x203b, 0x203b],
  [0x203e, 0x203e],
  [0x2074, 0x2074],
  [0x2081, 0x2084],
  [0x20ac, 0x20ac],
  [0x2103, 0x2103],
  [0x2105, 0x2105],
  [0x2109, 0x2109],
  [0x2116, 0x2116],
  [0x2121, 0x2122],
  [0x2150, 0x215e],
  [0x2160, 0x216b],
  [0x2170, 0x2179],
  [0x2189, 0x2189],
  [0x2190, 0x219b],
  [0x21ae, 0x21ae],
  [0x21b8, 0x21b9],
  [0x21ce, 0x21cf],
  [0x21d2, 0x21d2],
  [0x21d4, 0x21d4],
  [0x21e7, 0x21e7],
  [0x2200, 0x2200],
  [0x2202, 0x2204],
  [0x2207, 0x2209],
  [0x220b, 0x220c],
  [0x220f, 0x220f],
  [0x2211, 0x2211],
  [0x2215, 0x2215],
  [0x221a, 0x221a],
  [0x221d, 0x2220],
  [0x2223, 0x222c],
  [0x222e, 0x222e],
  [0x2234, 0x2237],
  [0x223c, 0x223d],
  [0x2241, 0x2241],
  [0x2248, 0x2249],
  [0x224c, 0x224c],
  [0x2252, 0x2252],
  [0x2260, 0x2262],
  [0x2264, 0x2267],
  [0x226a, 0x226b],
  [0x226e, 0x2271],
  [0x2282, 0x2289],
  [0x2295, 0x2295],
  [0x2299, 0x2299],
  [0x22a5, 0x22a5],
  [0x22bf, 0x22bf],
  [0x2312, 0x2312],
  [0x2460, 0x254b],
  [0x2550, 0x2574],
  [0x2580, 0x258f],
  [0x2592, 0x2595],
  [0x25a0, 0x25a1],
  [0x25a3, 0x25a9],
  [0x25b2, 0x25b3],
  [0x25b6, 0x25b7],
  [0x25bc, 0x25bd],
  [0x25c0, 0x25c1],
  [0x25c6, 0x25c8],
  [0x25cb, 0x25cb],
  [0x25ce, 0x25d1],
  [0x25e2, 0x25e5],
  [0x25ef, 0x25ef],
  [0x2605, 0x2606],
  [0x2609, 0x2609],
  [0x260e, 0x260f],
  [0x2616, 0x2617],
  [0x261c, 0x261c],
  [0x261e, 0x261e],
  [0x2640, 0x2640],
  [0x2642, 0x2642],
  [0x2660, 0x2661],
  [0x2663, 0x2665],
  [0x2667, 0x266a],
  [0x266c, 0x266d],
  [0x266f, 0x266f],
  [0x269e, 0x269f],
  [0x26bf, 0x26bf],
  [0x26c6, 0x26cd],
  [0x26cf, 0x26d3],
  [0x26d5, 0x26e1],
  [0x26e3, 0x26e3],
  [0x26e8, 0x26e9],
  [0x26eb, 0x26f1],
  [0x26f4, 0x26f4],
  [0x26f6, 0x26f9],
  [0x26fb, 0x26fc],
  [0x26fe, 0x26ff],
  [0x273d, 0x273d],
  [0x2776, 0x2793],
  [0x2b56, 0x2b59],
  [0x3248, 0x324f],
  [0xe000, 0xf8ff],
  [0xfffd, 0xfffd],
  [0x1f100, 0x1f10c],
  [0x1f110, 0x1f12d],
  [0x1f130, 0x1f169],
  [0x1f170, 0x1f18d],
  [0x1f18f, 0x1f190],
  [0x1f19b, 0x1f1ac],
  [0xf0000, 0xffffd],
  [0x100000, 0x10fffd],
] as const satisfies readonly (readonly [number, number])[];

function hasCjkWideAmbiguousCodePoint(value: string): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    let lower: number = 0;
    let upper: number = CJK_WIDE_AMBIGUOUS_RANGES.length;
    while (lower < upper) {
      const middle = lower + Math.floor((upper - lower) / 2);
      const range = CJK_WIDE_AMBIGUOUS_RANGES[middle];
      if (range === undefined || codePoint < range[0]) upper = middle;
      else if (codePoint > range[1]) lower = middle + 1;
      else return true;
    }
  }
  return false;
}
