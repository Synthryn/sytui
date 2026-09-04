import {
  formatCommandConflict,
  type CommandContext,
  type CommandKeymapInspection,
  type CommandLegendRoute,
  type CommandRegistry,
  type KeyStroke,
} from "@sytui/core";
import { boundedGraphemePrefix, type TextInputController } from "@sytui/controllers";
import { Input, Text } from "./controls.ts";
import {
  cells,
  fraction,
  mergeInteraction,
  mergeLayout,
  withRelationships,
  withRole,
  withSelection,
} from "./component-helpers.ts";
import { cleanProps, scopedView } from "./component-utils.ts";
import type { CatalogueComponent } from "./component-types.ts";
import { filterCommandPaletteItems, type CommandPaletteItem } from "./catalogue/palette.ts";
import { View as NativeView, type UICommonProps, type UIElement, type UIKey } from "@sytui/jsx";
import { boundedColumns, responsiveMode, suffixedId } from "./catalogue/shell-policy.ts";
import { withResponsiveColumns } from "./responsive.ts";

export const DEFAULT_KEYMAP_COLUMNS = 80;
export const MAX_KEYMAP_COLUMNS = 32_768;
export const MAX_KEYMAP_ITEMS = 512;
export const MAX_KEYMAP_ROUTES = 8;
export const MAX_KEYMAP_CONFLICTS = 8;
export const MAX_KEYMAP_KEYWORDS = 32;
export const MAX_KEYMAP_TEXT_LENGTH = 4_096;
export const MAX_KEYMAP_QUERY_LENGTH = 512;
export const MAX_KEYMAP_RESULTS = 256;

export type KeymapProtocol = "classic" | "enhanced";

/** A caller-owned keymap row for help that is not coupled to command dispatch. */
export interface KeymapItem {
  readonly id: UIKey;
  readonly label: string;
  readonly commandId?: string;
  readonly description?: string;
  readonly group?: string;
  readonly category?: string;
  readonly context?: string;
  readonly keys?: readonly string[];
  readonly keywords?: readonly string[];
  readonly conflicts?: readonly string[];
  readonly active?: boolean;
  readonly disabled?: boolean;
}

/** Bounded inspection data accepted from the command registry. */
export type KeymapInspection = Pick<CommandKeymapInspection, "legend" | "truncated"> &
  Partial<Pick<CommandKeymapInspection, "layers" | "diagnostics">>;

export interface KeymapProps extends UICommonProps {
  /** Snapshot from the registry that owns command execution. */
  readonly inspection?: KeymapInspection;
  /** Convenience source for one immutable registry snapshot. */
  readonly commandRegistry?: CommandRegistry;
  readonly commandContext?: CommandContext;
  /** Caller-owned rows remain visible when an inspection is supplied. */
  readonly items?: readonly KeymapItem[];
  readonly label?: string;
  readonly description?: string;
  readonly query?: string;
  readonly queryController?: TextInputController;
  readonly queryLabel?: string;
  readonly placeholder?: string;
  readonly columns?: number;
  readonly maxItems?: number;
  /** Hide rows unavailable in the supplied command context. */
  readonly activeOnly?: boolean;
  /** Group rows by their category/layer instead of rendering a flat list. */
  readonly showGroups?: boolean;
  readonly showContext?: boolean;
  readonly protocol?: KeymapProtocol;
}

/** Compact metadata that a later KeyHint surface can render without re-reading the registry. */
export interface KeymapKeyHint {
  readonly display: string;
  readonly protocol: KeymapProtocol;
  readonly multiStroke: boolean;
  readonly available: boolean;
}

/** Format one canonical route for a classic or enhanced key protocol. */
export function formatKeyHint(
  route: Pick<CommandLegendRoute, "display" | "sequence" | "multiStroke">,
  protocol: KeymapProtocol = "enhanced",
): string {
  if (protocol === "enhanced") return boundedText(route.display, MAX_KEYMAP_TEXT_LENGTH, "unbound");
  return boundedText(
    route.sequence.map((stroke) => formatClassicStroke(stroke)).join(" "),
    MAX_KEYMAP_TEXT_LENGTH,
    "unbound",
  );
}

/** Project canonical routes into bounded, reusable hint metadata. */
export function createKeymapKeyHints(
  routes: readonly Pick<CommandLegendRoute, "display" | "sequence" | "multiStroke">[],
  protocol: KeymapProtocol = "enhanced",
  available = true,
): readonly KeymapKeyHint[] {
  return Object.freeze(
    routes.slice(0, MAX_KEYMAP_ROUTES).map((route) =>
      Object.freeze({
        display: formatKeyHint(route, protocol),
        protocol,
        multiStroke: route.multiStroke,
        available,
      }),
    ),
  );
}

/** A passive, searchable keymap presentation. It never creates command bindings. */
export const Keymap: CatalogueComponent<KeymapProps> = (props: KeymapProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Keymap(resolvedProps));
  }
  const {
    children,
    inspection: sourceInspection,
    commandRegistry,
    commandContext,
    items = [],
    label: sourceLabel = "keymap help",
    description = "keyboard shortcuts and context help",
    query = "",
    queryController,
    queryLabel = "keymap search",
    placeholder = "search shortcuts",
    columns,
    maxItems,
    activeOnly = false,
    showGroups = true,
    showContext = true,
    protocol = "enhanced",
    ...rest
  } = props;
  const inspection = sourceInspection ?? commandRegistry?.inspect(commandContext);
  const truncated = inspection !== undefined && inspectionIsTruncated(inspection);
  const sourceRows = mergeKeymapItems(
    items,
    inspection === undefined ? [] : keymapItemsFromInspection(inspection, protocol),
  );
  const visibleSource = activeOnly
    ? sourceRows.filter((item) => item.active === true && item.disabled !== true)
    : sourceRows;
  const controllerQuery = queryController?.snapshot.value;
  const boundedQuery = boundedText(controllerQuery ?? query, MAX_KEYMAP_QUERY_LENGTH, "");
  const visibleRows = filterKeymapItems(visibleSource, boundedQuery, boundedCount(maxItems));
  const safeColumns = boundedKeymapColumns(columns);
  const mode = responsiveMode(safeColumns);
  const safeLabel = boundedText(sourceLabel, MAX_KEYMAP_TEXT_LENGTH, "keymap help");
  const safeDescription = boundedOptionalText(description, MAX_KEYMAP_TEXT_LENGTH);
  const safeQueryLabel = boundedText(queryLabel, MAX_KEYMAP_TEXT_LENGTH, "keymap search");
  const safePlaceholder = boundedText(placeholder, MAX_KEYMAP_TEXT_LENGTH, "search shortcuts");
  const listLabel = boundedText(
    `${safeLabel} shortcuts`,
    MAX_KEYMAP_TEXT_LENGTH,
    "keymap shortcuts",
  );
  const rows = visibleRows.map((item, index) =>
    keymapRow(item, mode, safeColumns, showContext, index),
  );
  return renderKeymap({
    boundedQuery,
    children,
    controllerQuery,
    description: safeDescription,
    truncated,
    listLabel,
    placeholder: safePlaceholder,
    queryController,
    queryLabel: safeQueryLabel,
    rest,
    rows,
    safeLabel,
    showGroups,
    visibleRows,
  });
};

interface KeymapRenderOptions {
  readonly boundedQuery: string;
  readonly children: KeymapProps["children"];
  readonly controllerQuery: string | undefined;
  readonly description: string | undefined;
  readonly listLabel: string;
  readonly placeholder: string;
  readonly queryController: TextInputController | undefined;
  readonly queryLabel: string;
  readonly rest: UICommonProps;
  readonly rows: readonly UIElement[];
  readonly safeLabel: string;
  readonly showGroups: boolean;
  readonly truncated: boolean;
  readonly visibleRows: readonly KeymapItem[];
}

function renderKeymap(options: KeymapRenderOptions): UIElement {
  const renderedRows = options.showGroups
    ? groupedRows(options.rows, options.visibleRows)
    : [...options.rows];
  if (renderedRows.length === 0) renderedRows.push(statusText(options.safeLabel, "no shortcuts"));
  if (options.truncated) {
    renderedRows.push(statusText(options.safeLabel, "some shortcuts omitted"));
  }
  const listId = suffixedId(options.rest.id, "list");
  const queryId = suffixedId(options.rest.id, "query");
  const list = NativeView(
    cleanProps({
      id: listId,
      label: options.listLabel,
      children: renderedRows,
      style: mergeLayout(undefined, { direction: "column", overflow: "clip" }),
      semantics: withRole(
        withRelationships(
          {
            value: `${String(options.visibleRows.length)} shortcuts${options.truncated ? "; some omitted" : ""}`,
          },
          [queryId].filter(isDefined),
        ),
        "list",
        options.listLabel,
      ),
    }),
  );
  return NativeView(
    cleanProps({
      ...options.rest,
      children: [
        Input({
          id: queryId,
          label: options.queryLabel,
          value: options.boundedQuery,
          placeholder: options.placeholder,
          controller:
            options.controllerQuery === undefined ||
            options.controllerQuery === options.boundedQuery
              ? options.queryController
              : undefined,
          semantics: withRole(
            withRelationships({}, [listId].filter(isDefined)),
            "textbox",
            options.queryLabel,
          ),
          style: { layout: { width: { kind: "percent", basisPoints: 10_000 } } },
        }),
        list,
        ...(options.children === undefined ? [] : [options.children]),
      ],
      label: options.safeLabel,
      style: mergeLayout(options.rest.style, {
        direction: "column",
        width: options.rest.style?.layout?.width ?? fraction(1),
        overflow: "clip",
      }),
      semantics: withRole(
        {
          ...options.rest.semantics,
          value: `${String(options.visibleRows.length)} shortcuts`,
          ...(options.description === undefined ? {} : { description: options.description }),
        },
        "region",
        options.safeLabel,
      ),
    }),
  );
}

function isDefined(value: UIKey | undefined): value is UIKey {
  return value !== undefined;
}

function statusText(label: string, value: "no shortcuts" | "some shortcuts omitted"): UIElement {
  return Text({
    text: value,
    tone: "muted",
    semantics: {
      role: "status",
      name: boundedText(`${label} status`, MAX_KEYMAP_TEXT_LENGTH, "keymap status"),
      value,
      live: "polite",
    },
  });
}

function inspectionIsTruncated(inspection: KeymapInspection): boolean {
  if (inspection.truncated) return true;
  if (boundedLengthExceeds(inspection.legend.length, MAX_KEYMAP_ITEMS)) return true;
  if (
    inspection.diagnostics !== undefined &&
    boundedLengthExceeds(inspection.diagnostics.length, MAX_KEYMAP_ITEMS)
  ) {
    return true;
  }
  for (const layer of (inspection.layers ?? []).slice(0, MAX_KEYMAP_ITEMS + 1)) {
    if (
      boundedLengthExceeds(layer.commandIds.length, MAX_KEYMAP_ITEMS) ||
      boundedLengthExceeds(layer.bindings.length, MAX_KEYMAP_ITEMS)
    ) {
      return true;
    }
  }
  return false;
}

function boundedLengthExceeds(value: number, maximum: number): boolean {
  return !Number.isSafeInteger(value) || value > maximum;
}

type SearchItem = CommandPaletteItem & {
  readonly source: KeymapItem;
};

function searchItem(item: KeymapItem): SearchItem {
  const label = boundedText(item.label, MAX_KEYMAP_TEXT_LENGTH, "shortcut");
  const description = boundedOptionalText(item.description, MAX_KEYMAP_TEXT_LENGTH);
  const group = boundedOptionalText(item.group ?? item.category, MAX_KEYMAP_TEXT_LENGTH);
  const context = boundedOptionalText(item.context, MAX_KEYMAP_TEXT_LENGTH);
  const keys = item.keys
    ?.slice(0, MAX_KEYMAP_ROUTES)
    .map((key) => boundedText(key, MAX_KEYMAP_TEXT_LENGTH, "unbound"));
  const conflicts = boundedUniqueTexts(item.conflicts, MAX_KEYMAP_CONFLICTS, "conflicts omitted");
  const keywords = boundedUniqueTexts(
    [
      item.commandId ?? String(item.id),
      ...(group === undefined ? [] : [group]),
      ...(context === undefined ? [] : [context]),
      ...(conflicts ?? []),
      ...(item.keywords ?? []),
    ],
    MAX_KEYMAP_KEYWORDS,
    "keywords omitted",
  );
  return {
    id: item.id,
    label,
    ...(description === undefined ? {} : { description }),
    ...(group === undefined ? {} : { group }),
    keys,
    keywords,
    conflicts,
    selected: item.active,
    disabled: item.disabled,
    commandId: item.commandId,
    source: item,
  };
}

function boundedOptionalText(value: string | undefined, maximum: number): string | undefined {
  if (value === undefined) return undefined;
  const bounded = boundedText(value, maximum, "");
  return bounded.length === 0 ? undefined : bounded;
}

function boundedUniqueTexts(
  values: readonly string[] | undefined,
  maximum: number,
  marker: string,
): readonly string[] | undefined {
  if (values === undefined) return undefined;
  const output: string[] = [];
  const seen = new Set<string>();
  const length = Number.isSafeInteger(values.length) ? values.length : maximum + 1;
  const count = Math.min(Math.max(0, length), maximum);
  for (let index = 0; index < count; index += 1) {
    const value = values[index];
    if (value === undefined) continue;
    const bounded = boundedOptionalText(value, MAX_KEYMAP_TEXT_LENGTH);
    if (bounded === undefined || seen.has(bounded)) continue;
    seen.add(bounded);
    output.push(bounded);
  }
  if (length > maximum) output.push(marker);
  return Object.freeze(output);
}

/** Filter bounded keymap rows while retaining their caller-owned identities. */
export function filterKeymapItems(
  items: readonly KeymapItem[],
  query: string,
  maxResults = MAX_KEYMAP_RESULTS,
): readonly KeymapItem[] {
  const candidates = items.slice(0, MAX_KEYMAP_ITEMS).map((item) => searchItem(item));
  const sources = new Map<CommandPaletteItem, KeymapItem>();
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    const source = items[index];
    if (candidate !== undefined && source !== undefined) sources.set(candidate, source);
  }
  return filterCommandPaletteItems(candidates, query, Math.min(MAX_KEYMAP_RESULTS, maxResults))
    .map((item) => sources.get(item))
    .filter((item): item is KeymapItem => item !== undefined);
}

export function keymapItemsFromInspection(
  inspection: KeymapInspection,
  protocol: KeymapProtocol,
): readonly KeymapItem[] {
  const conflicts = conflictsByCommand(inspection.diagnostics ?? []);
  const layerByCommand = new Map<string, { readonly id: string; readonly active: boolean }>();
  for (const layer of (inspection.layers ?? []).slice(0, MAX_KEYMAP_ITEMS)) {
    for (const commandId of layer.commandIds.slice(0, MAX_KEYMAP_ITEMS)) {
      if (!layerByCommand.has(commandId)) layerByCommand.set(commandId, layer);
    }
  }
  const items: KeymapItem[] = [];
  for (const entry of inspection.legend.slice(0, MAX_KEYMAP_ITEMS)) {
    const layer = layerByCommand.get(entry.commandId);
    const hints = createKeymapKeyHints(entry.routes, protocol, entry.active !== false);
    const keys = hints.map((hint) => hint.display);
    const entryConflicts = conflicts.get(entry.commandId);
    const active = entry.active;
    const context =
      active === true
        ? "active in current context"
        : active === false
          ? "unavailable in current context"
          : "context not evaluated";
    items.push({
      id: entry.commandId,
      commandId: entry.commandId,
      label: boundedText(entry.label, MAX_KEYMAP_TEXT_LENGTH, "command"),
      group: boundedText(entry.layer || layer?.id || "default", MAX_KEYMAP_TEXT_LENGTH, "default"),
      keys,
      active,
      disabled: entry.disabled || active === false,
      context,
      ...(entryConflicts === undefined ? {} : { conflicts: entryConflicts }),
      keywords: boundedUniqueTexts(
        [entry.commandId, entry.layer, context, ...keys],
        MAX_KEYMAP_KEYWORDS,
        "keywords omitted",
      ),
    });
  }
  return Object.freeze(items);
}

function conflictsByCommand(
  diagnostics: readonly Parameters<typeof formatCommandConflict>[0][],
): ReadonlyMap<string, readonly string[]> {
  const output = new Map<string, string[]>();
  for (const diagnostic of diagnostics.slice(0, MAX_KEYMAP_ITEMS)) {
    const summary = boundedText(
      formatCommandConflict(diagnostic),
      MAX_KEYMAP_TEXT_LENGTH,
      "conflict",
    );
    for (const commandId of [diagnostic.winner, diagnostic.loser]) {
      const current = output.get(commandId);
      if (current === undefined) {
        output.set(commandId, [summary]);
        continue;
      }
      if (current.includes(summary) || current.includes("conflicts omitted")) continue;
      if (current.length < MAX_KEYMAP_CONFLICTS) current.push(summary);
      else current.push("conflicts omitted");
    }
  }
  return output;
}

function mergeKeymapItems(
  callerItems: readonly KeymapItem[],
  inspectedItems: readonly KeymapItem[],
): readonly KeymapItem[] {
  const merged = callerItems.slice(0, MAX_KEYMAP_ITEMS).map(normalizeKeymapItem);
  const indexById = new Map<string, number>();
  for (let index = 0; index < merged.length; index += 1) {
    const item = merged[index];
    if (item !== undefined && !indexById.has(String(item.commandId ?? item.id))) {
      indexById.set(String(item.commandId ?? item.id), index);
    }
  }
  for (const inspected of inspectedItems) {
    const key = String(inspected.commandId ?? inspected.id);
    const index = indexById.get(key);
    if (index === undefined) {
      if (merged.length >= MAX_KEYMAP_ITEMS) break;
      indexById.set(key, merged.length);
      merged.push(normalizeKeymapItem(inspected));
      continue;
    }
    const current = merged[index];
    if (current === undefined) continue;
    merged[index] = {
      ...inspected,
      ...current,
      description: current.description ?? inspected.description,
      group: current.group ?? current.category ?? inspected.group,
      category: current.category ?? inspected.category,
      context: current.context ?? inspected.context,
      keys: current.keys ?? inspected.keys,
      conflicts: mergeKeymapStrings(
        current.conflicts,
        inspected.conflicts,
        MAX_KEYMAP_CONFLICTS,
        "conflicts omitted",
      ),
      keywords: mergeKeymapStrings(
        current.keywords,
        inspected.keywords,
        MAX_KEYMAP_KEYWORDS,
        "keywords omitted",
      ),
      active: current.active ?? inspected.active,
      disabled: current.disabled === true || inspected.disabled === true,
      commandId: current.commandId ?? inspected.commandId,
    };
  }
  return merged;
}

function normalizeKeymapItem(item: KeymapItem): KeymapItem {
  const description = boundedOptionalText(item.description, MAX_KEYMAP_TEXT_LENGTH);
  const group = boundedOptionalText(item.group, MAX_KEYMAP_TEXT_LENGTH);
  const category = boundedOptionalText(item.category, MAX_KEYMAP_TEXT_LENGTH);
  const context = boundedOptionalText(item.context, MAX_KEYMAP_TEXT_LENGTH);
  const keys = item.keys
    ?.slice(0, MAX_KEYMAP_ROUTES)
    .map((key) => boundedText(key, MAX_KEYMAP_TEXT_LENGTH, "unbound"));
  const conflicts = boundedUniqueTexts(item.conflicts, MAX_KEYMAP_CONFLICTS, "conflicts omitted");
  const keywords = boundedUniqueTexts(item.keywords, MAX_KEYMAP_KEYWORDS, "keywords omitted");
  return {
    id: item.id,
    label: boundedText(item.label, MAX_KEYMAP_TEXT_LENGTH, "shortcut"),
    ...(item.commandId === undefined ? {} : { commandId: item.commandId }),
    ...(description === undefined ? {} : { description }),
    ...(group === undefined ? {} : { group }),
    ...(category === undefined ? {} : { category }),
    ...(context === undefined ? {} : { context }),
    ...(keys === undefined ? {} : { keys }),
    ...(keywords === undefined ? {} : { keywords }),
    ...(conflicts === undefined ? {} : { conflicts }),
    ...(item.active === undefined ? {} : { active: item.active }),
    ...(item.disabled === undefined ? {} : { disabled: item.disabled }),
  };
}

function mergeKeymapStrings(
  first: readonly string[] | undefined,
  second: readonly string[] | undefined,
  maximum: number,
  marker: string,
): readonly string[] | undefined {
  if (first === undefined) return second;
  if (second === undefined) return first;
  return boundedUniqueTexts([...first, ...second], maximum, marker);
}

function keymapRow(
  item: KeymapItem,
  mode: "wide" | "narrow",
  columns: number,
  showContext: boolean,
  index: number,
): UIElement {
  const label = boundedText(item.label, MAX_KEYMAP_TEXT_LENGTH, "shortcut");
  const keys = item.keys
    ?.slice(0, MAX_KEYMAP_ROUTES)
    .map((key) => boundedText(key, MAX_KEYMAP_TEXT_LENGTH, "unbound"));
  const available =
    keys !== undefined && keys.length > 0 && item.active !== false && item.disabled !== true;
  const hint = boundedText(
    keys === undefined || keys.length === 0 ? "unavailable" : keys.join(" / "),
    MAX_KEYMAP_TEXT_LENGTH,
    "unavailable",
  );
  const context = boundedText(
    item.context ?? (available ? "available" : "unavailable in current context"),
    MAX_KEYMAP_TEXT_LENGTH,
    "context not evaluated",
  );
  const conflictSource = item.conflicts?.slice(0, MAX_KEYMAP_CONFLICTS + 1).join("; ");
  const conflictText =
    conflictSource === undefined || conflictSource.length === 0
      ? undefined
      : boundedText(conflictSource, MAX_KEYMAP_TEXT_LENGTH, "conflict");
  const metadata = [showContext || !available ? context : undefined, conflictText].filter(
    (value): value is string => value !== undefined && value.length > 0,
  );
  const metadataText = boundedText(metadata.join(" · "), MAX_KEYMAP_TEXT_LENGTH, "");
  const value = boundedText(
    metadataText.length === 0 ? hint : `${hint} · ${metadataText}`,
    MAX_KEYMAP_TEXT_LENGTH,
    "unavailable",
  );
  const keyText = Text({
    text: hint,
    tone: available ? "accent" : "muted",
    style: { layout: { overflow: "clip" } },
  });
  const labelText = Text({
    text: label,
    style: {
      layout: {
        ...(mode === "wide" ? { width: cells(labelColumns(columns)) } : {}),
        overflow: "clip",
      },
    },
  });
  const children =
    mode === "wide"
      ? [labelText, keyText]
      : [
          labelText,
          keyText,
          ...(metadataText.length > 0 ? [Text({ text: metadataText, tone: "muted" })] : []),
        ];
  return scopedView(
    cleanProps({
      label,
      children,
      style: mergeInteraction(
        mergeLayout(undefined, { direction: mode === "wide" ? "row" : "column", overflow: "clip" }),
        { disabled: !available, focusable: false },
      ),
      semantics: withRole(
        withSelection(
          {
            value: boundedText(value, MAX_KEYMAP_TEXT_LENGTH, "unavailable"),
            ...(metadataText.length > 0 ? { description: metadataText } : {}),
          },
          item.active === true,
          !available,
        ),
        "listitem",
        label,
      ),
    }),
    undefined,
    "keymap-row",
    item.commandId ?? item.id,
    index,
  );
}

function groupedRows(rows: readonly UIElement[], items: readonly KeymapItem[]): UIElement[] {
  const groups = new Map<string, UIElement[]>();
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    const item = items[index];
    if (row === undefined || item === undefined) continue;
    const group = boundedText(
      item.group ?? item.category ?? "default",
      MAX_KEYMAP_TEXT_LENGTH,
      "default",
    );
    const current = groups.get(group);
    if (current === undefined) groups.set(group, [row]);
    else current.push(row);
  }
  const output: UIElement[] = [];
  for (const [group, groupRows] of groups) {
    output.push(
      NativeView(
        cleanProps({
          label: group,
          children: [
            Text({
              text: boundedText(
                `${group} (${String(groupRows.length)})`,
                MAX_KEYMAP_TEXT_LENGTH,
                group,
              ),
              tone: "accent",
            }),
            ...groupRows,
          ],
          style: mergeLayout(undefined, { direction: "column", overflow: "clip" }),
          semantics: withRole({ value: `${String(groupRows.length)} shortcuts` }, "region", group),
        }),
      ),
    );
  }
  return output;
}

function formatClassicStroke(stroke: KeyStroke): string {
  const key = stroke.key.length === 1 ? stroke.key.toUpperCase() : boundedText(stroke.key, 64, "?");
  const modifiers = stroke.modifiers ?? [];
  if (modifiers.includes("control") && key.length === 1 && modifiers.length === 1) return `^${key}`;
  if (modifiers.includes("alt") && key.length === 1 && modifiers.length === 1) return `M-${key}`;
  const labels = modifiers.map((modifier) =>
    modifier === "control"
      ? "Ctrl"
      : modifier === "alt"
        ? "Alt"
        : modifier === "shift"
          ? "Shift"
          : "Meta",
  );
  return [...labels, key].join("+");
}

function boundedKeymapColumns(value: number): number {
  if (!Number.isSafeInteger(value)) return 1;
  return Math.max(1, Math.min(MAX_KEYMAP_COLUMNS, boundedColumns(value)));
}

function boundedCount(value: number | undefined): number {
  if (value === undefined || !Number.isSafeInteger(value)) return MAX_KEYMAP_ITEMS;
  return Math.max(1, Math.min(MAX_KEYMAP_ITEMS, value));
}

function labelColumns(columns: number): number {
  return Math.max(8, Math.min(32, Math.floor(columns * 0.4)));
}

function boundedText(value: string, maximum: number, fallback: string): string {
  const normalized = value.replace(/[\r\n]+/gu, " ").trim();
  return normalized.length === 0 ? fallback : boundedGraphemePrefix(normalized, maximum);
}
