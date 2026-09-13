import type { CatalogueComponent, UIPartStyles } from "./component-types.ts";
import { View as NativeView, type UIChild, type UICommonProps, type UIElement } from "@sytui/jsx";

import { createActionBinding } from "./actions.ts";
import {
  cells,
  disableBindings,
  fraction,
  mergeInteraction,
  mergeLayout,
  mergeUIStyle,
  withDisabled,
  withRelationships,
  withRole,
} from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";
import { Button, Text } from "./controls.ts";
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "./theme.ts";
import { withResponsiveColumns } from "./responsive.ts";

/** Maximum terminal dimension accepted by a split pane's cell calculations. */
export const MAX_SPLIT_PANE_DIMENSION = 32_768;
/** The default width used when a caller does not provide a source dimension. */
export const DEFAULT_SPLIT_PANE_COLUMNS = 80;
/** The width below which a split pane stacks its panes by default. */
export const DEFAULT_SPLIT_PANE_BREAKPOINT = 40;

const MAX_SPLIT_PANE_LABEL = 4_096;
const DEFAULT_SPLIT_RATIO = 0.5;

export type SplitPaneOrientation = "horizontal" | "vertical";

/** Caller-owned overrides for the split surface and its stable child parts. */
export type SplitPanePartStyles = UIPartStyles<"root" | "primary" | "divider" | "secondary">;

/**
 * A two-pane surface with a semantic, keyboard-focusable divider.
 *
 * `split` and `splitRatio` accept a ratio from zero to one, a percentage from
 * zero to one hundred, or basis points above one hundred.  This keeps the
 * controlled API convenient without allowing an unbounded cell calculation.
 * `splitCells` and `initialSplitCells` provide the equivalent leading-pane
 * size in terminal cells.
 */
export interface SplitPaneProps extends UICommonProps {
  readonly label?: string;
  /** Preferred explicit pane pair. Each pane may contain a child array. */
  readonly panes?: readonly [UIChild, UIChild];
  /** Optional aliases useful when composing a pane without an array literal. */
  readonly primary?: UIChild;
  readonly secondary?: UIChild;
  readonly first?: UIChild;
  readonly second?: UIChild;
  /** Width/height used by the bounded split calculation. */
  readonly columns?: number;
  readonly rows?: number;
  readonly orientation?: SplitPaneOrientation;
  /** Controlled split ratio; see the accepted forms documented above. */
  readonly split?: number;
  readonly splitRatio?: number;
  readonly initialSplit?: number;
  /** Controlled leading-pane size in terminal cells. */
  readonly splitCells?: number;
  /** Initial leading-pane size in terminal cells when no controlled size is set. */
  readonly initialSplitCells?: number;
  readonly partStyles?: SplitPanePartStyles;
  readonly minPaneSize?: number;
  /**
   * Maximum width/height of either pane while the divider is resized. When
   * the available axis is wider than two maxima, both panes use the maximum,
   * stay leading-aligned, and the unused trailing space is intentional. This
   * avoids violating the cap when the requested minimum and available span
   * cannot fill the axis. If this is smaller than `minPaneSize`, the maximum
   * wins and the minimum is relaxed so both panes remain within the cap.
   */
  readonly maxPaneSize?: number;
  /** Collapse one pane while keeping its divider and restore action reachable. */
  readonly collapsed?: "primary" | "secondary";
  readonly gap?: number;
  readonly compact?: boolean;
  readonly compactBreakpoint?: number;
  readonly disabled?: boolean;
  readonly primaryLabel?: string;
  readonly secondaryLabel?: string;
  readonly dividerLabel?: string;
  readonly resizeStep?: number;
  readonly resizeCommandId?: string;
  readonly resizeDecreaseCommandId?: string;
  readonly resizeIncreaseCommandId?: string;
  readonly resizeResetCommandId?: string;
  readonly collapsePrimaryCommandId?: string;
  readonly collapseSecondaryCommandId?: string;
  readonly restoreCommandId?: string;
  readonly focusPreviousCommandId?: string;
  readonly focusNextCommandId?: string;
  readonly dividerBindings?: UICommonProps["bindings"];
}

/** A bounded two-pane layout that leaves resize state in the caller. */
export const SplitPane: CatalogueComponent<SplitPaneProps> = (props: SplitPaneProps): UIElement =>
  props.columns === undefined
    ? withResponsiveColumns(props, (resolvedProps) => SplitPane(resolvedProps))
    : renderSplitPane(props);

function renderSplitPane(props: SplitPaneProps): UIElement {
  const {
    children,
    className: sourceClassName,
    panes,
    primary,
    secondary,
    first,
    second,
    label: sourceLabel = "split pane",
    columns,
    rows,
    orientation = "horizontal",
    split,
    splitRatio,
    initialSplit,
    splitCells,
    initialSplitCells,
    minPaneSize = 1,
    maxPaneSize,
    collapsed,
    gap = 0,
    compact,
    compactBreakpoint = DEFAULT_SPLIT_PANE_BREAKPOINT,
    disabled = false,
    primaryLabel: sourcePrimaryLabel = "primary pane",
    secondaryLabel: sourceSecondaryLabel = "secondary pane",
    dividerLabel: sourceDividerLabel = "resize divider",
    resizeStep = 1,
    resizeCommandId = "split-pane.resize",
    resizeDecreaseCommandId = "split-pane.resize-decrease",
    resizeIncreaseCommandId = "split-pane.resize-increase",
    resizeResetCommandId = "split-pane.resize-reset",
    collapsePrimaryCommandId = "split-pane.collapse-primary",
    collapseSecondaryCommandId = "split-pane.collapse-secondary",
    restoreCommandId = "split-pane.restore",
    focusPreviousCommandId = "split-pane.focus-previous",
    focusNextCommandId = "split-pane.focus-next",
    dividerBindings,
    partStyles,
    bindings,
    ...rest
  } = props;
  const label = boundedLabel(sourceLabel, "split pane");
  const primaryLabel = boundedLabel(sourcePrimaryLabel, "primary pane");
  const secondaryLabel = boundedLabel(sourceSecondaryLabel, "secondary pane");
  const dividerLabel = boundedLabel(sourceDividerLabel, "resize divider");
  const dimension = sourceDimension(orientation, columns, rows);
  const isCompact = compactLayout(compact, dimension, compactBreakpoint);
  const rootSourceStyle = mergeUIStyle(rest.style, partStyles?.root?.style);
  const unavailable = disabledSurface(disabled, rootSourceStyle?.interaction?.disabled);
  const controlledRatio = firstDefined(splitRatio, split);
  const ratio = normalizedRatio(firstDefined(controlledRatio, initialSplit));
  const primaryCells = resolvePrimaryCells(splitCells, controlledRatio, initialSplitCells);
  const minimum = boundedCell(minPaneSize, 1);
  const maximum = maxPaneSize === undefined ? undefined : boundedCell(maxPaneSize, minimum);
  const spacing = boundedCell(gap, 0);
  const resizeAmount = boundedCell(resizeStep, 1);
  const widths = paneDimensions(
    dimension,
    ratio,
    primaryCells,
    minimum,
    maximum,
    spacing,
    isCompact,
    collapsed,
  );
  const splitChildren = paneChildren({
    panePair: resolvePanes({ panes, primary, secondary, first, second, children }),
    primaryLabel,
    secondaryLabel,
    dividerLabel,
    id: rest.id,
    orientation,
    compact: isCompact,
    disabled: unavailable,
    widths,
    partStyles,
    dividerBindings,
    resizeCommandId,
    resizeDecreaseCommandId,
    resizeIncreaseCommandId,
    resizeResetCommandId,
    collapsePrimaryCommandId,
    collapseSecondaryCommandId,
    restoreCommandId,
    focusPreviousCommandId,
    focusNextCommandId,
    resizeAmount,
    collapsed,
  });

  return NativeView(
    cleanProps({
      ...rest,
      className: mergeUIClassName(
        mergeUIClassName(
          rootSourceStyle?.recipe === undefined ? UI_THEME_CLASS_NAMES["ui-surface"] : undefined,
          sourceClassName,
        ),
        partStyles?.root?.className,
      ),
      label,
      children: splitChildren,
      style: rootStyle(rootSourceStyle, orientation, isCompact, spacing, unavailable),
      semantics: withRole(
        rootSemantics(rest.semantics, rest.id, label, isCompact, widths, unavailable, collapsed),
        "region",
        label,
      ),
      bindings: unavailable ? disableBindings(bindings) : bindings,
    }),
  );
}

export type { UIChild };

interface PaneDimensions {
  readonly primary: number;
  readonly secondary: number;
  readonly divider: number;
}

function sourceDimension(
  orientation: SplitPaneOrientation,
  columns: number | undefined,
  rows: number | undefined,
): number {
  return boundedDimension(orientation === "horizontal" ? columns : rows);
}

function compactLayout(
  requested: boolean | undefined,
  dimension: number,
  breakpoint: number,
): boolean {
  return requested ?? dimension < boundedDimension(breakpoint);
}

function disabledSurface(requested: boolean, styled: boolean | undefined): boolean {
  return requested || styled === true;
}

function firstDefined(...values: readonly (number | undefined)[]): number | undefined {
  return values.find((value): value is number => value !== undefined);
}

function resolvePrimaryCells(
  controlledCells: number | undefined,
  controlledRatio: number | undefined,
  initialCells: number | undefined,
): number | undefined {
  if (controlledCells !== undefined) return boundedCell(controlledCells, 0);
  if (controlledRatio !== undefined || initialCells === undefined) return undefined;
  return boundedCell(initialCells, 0);
}

function rootStyle(
  source: UICommonProps["style"],
  orientation: SplitPaneOrientation,
  compact: boolean,
  gap: number,
  disabled: boolean,
): UICommonProps["style"] {
  return mergeInteraction(
    mergeLayout(source, {
      direction: compact || orientation === "vertical" ? "column" : "row",
      gap,
      overflow: source?.layout?.overflow ?? "clip",
    }),
    { disabled, focusable: false },
  );
}

function rootSemantics(
  source: UICommonProps["semantics"],
  id: UICommonProps["id"],
  label: string,
  compact: boolean,
  widths: PaneDimensions,
  disabled: boolean,
  collapsed: SplitPaneProps["collapsed"],
): UICommonProps["semantics"] {
  const baseId = String(id ?? "split-pane");
  const relationships = withRelationships(source, [
    `${baseId}:primary`,
    `${baseId}:divider`,
    `${baseId}:secondary`,
  ]).relationships;
  return {
    ...source,
    value:
      source?.value ??
      (compact
        ? "stacked"
        : collapsed === undefined
          ? `${widths.primary}:${widths.secondary}`
          : `${collapsed} collapsed`),
    description: source?.description ?? layoutDescription(compact, collapsed),
    state: { ...source?.state, disabled },
    relationships,
    name: source?.name ?? label,
    role: "region",
  };
}

function layoutDescription(compact: boolean, collapsed: SplitPaneProps["collapsed"]): string {
  if (compact) return "panes stacked for compact terminal width";
  if (collapsed === undefined) return "panes separated by a resizable divider";
  return `${collapsed} pane collapsed; use the divider to restore it`;
}

interface SplitPaneChildrenOptions {
  readonly panePair: readonly [UIChild | undefined, UIChild | undefined];
  readonly primaryLabel: string;
  readonly secondaryLabel: string;
  readonly dividerLabel: string;
  readonly id: UICommonProps["id"];
  readonly orientation: SplitPaneOrientation;
  readonly compact: boolean;
  readonly disabled: boolean;
  readonly widths: PaneDimensions;
  readonly partStyles: SplitPanePartStyles | undefined;
  readonly dividerBindings: SplitPaneProps["dividerBindings"];
  readonly resizeCommandId: string;
  readonly resizeDecreaseCommandId: string;
  readonly resizeIncreaseCommandId: string;
  readonly resizeResetCommandId: string;
  readonly collapsePrimaryCommandId: string;
  readonly collapseSecondaryCommandId: string;
  readonly restoreCommandId: string;
  readonly focusPreviousCommandId: string;
  readonly focusNextCommandId: string;
  readonly resizeAmount: number;
  readonly collapsed: SplitPaneProps["collapsed"];
}

function paneChildren(options: SplitPaneChildrenOptions): readonly UIElement[] {
  const baseId = String(options.id ?? "split-pane");
  const primaryPane = pane(
    options.panePair[0],
    options.primaryLabel,
    `${baseId}:primary`,
    options.orientation,
    options.compact,
    options.widths.primary,
    options.disabled,
    options.collapsed === "primary",
    options.partStyles?.primary,
  );
  const secondaryPane = pane(
    options.panePair[1],
    options.secondaryLabel,
    `${baseId}:secondary`,
    options.orientation,
    options.compact,
    options.widths.secondary,
    options.disabled,
    options.collapsed === "secondary",
    options.partStyles?.secondary,
  );
  const divider = dividerSurface({
    label: options.dividerLabel,
    id: `${baseId}:divider`,
    orientation: options.orientation,
    compact: options.compact,
    disabled: options.disabled,
    width: options.widths.divider,
    bindings: options.dividerBindings,
    partStyle: options.partStyles?.divider,
    resizeCommandId: options.resizeCommandId,
    resizeDecreaseCommandId: options.resizeDecreaseCommandId,
    resizeIncreaseCommandId: options.resizeIncreaseCommandId,
    resizeResetCommandId: options.resizeResetCommandId,
    collapsePrimaryCommandId: options.collapsePrimaryCommandId,
    collapseSecondaryCommandId: options.collapseSecondaryCommandId,
    restoreCommandId: options.restoreCommandId,
    focusPreviousCommandId: options.focusPreviousCommandId,
    focusNextCommandId: options.focusNextCommandId,
    resizeAmount: options.resizeAmount,
    collapsed: options.collapsed,
  });
  return [primaryPane, divider, secondaryPane];
}

function paneDimensions(
  dimension: number,
  ratio: number,
  primaryCells: number | undefined,
  minimum: number,
  maximum: number | undefined,
  spacing: number,
  compact: boolean,
  collapsed: SplitPaneProps["collapsed"],
): PaneDimensions {
  if (compact) return { primary: 0, secondary: 0, divider: 1 };
  // Preserve a usable minimum for ordinary fixed-cell layouts, while tiny
  // forced-cell viewports reserve the divider before allocating pane cells.
  const available =
    dimension < 3
      ? Math.max(0, dimension - 1 - spacing * 2)
      : Math.max(2, dimension - 1 - spacing * 2);
  const boundedMinimum = Math.min(minimum, Math.floor(available / 2));
  const paneMinimum = maximum === undefined ? boundedMinimum : Math.min(boundedMinimum, maximum);
  const paneMaximum =
    maximum === undefined ? available - paneMinimum : Math.min(available - paneMinimum, maximum);
  if (collapsed === "primary") {
    return {
      primary: 0,
      secondary: maximum === undefined ? available : Math.min(available, maximum),
      divider: 1,
    };
  }
  if (collapsed === "secondary") {
    return {
      primary: maximum === undefined ? available : Math.min(available, maximum),
      secondary: 0,
      divider: 1,
    };
  }

  // A capped pair may leave deliberate trailing slack. Solving the ratio
  // against the capped pair width keeps both panes within the requested cap
  // while preserving the split whenever the available axis permits it.
  const pairAvailable = maximum === undefined ? available : Math.min(available, maximum * 2);
  const primaryMinimum = Math.max(paneMinimum, pairAvailable - paneMaximum);
  const primaryMaximum = Math.min(paneMaximum, pairAvailable - paneMinimum);
  const requestedPrimary = primaryCells ?? Math.round(pairAvailable * ratio);
  const primary = Math.min(primaryMaximum, Math.max(primaryMinimum, requestedPrimary));
  const secondary = pairAvailable - primary;
  return {
    primary: maximum === undefined ? primary : Math.min(primary, maximum),
    secondary: maximum === undefined ? secondary : Math.min(secondary, maximum),
    divider: 1,
  };
}

function resolvePanes(options: {
  readonly panes: SplitPaneProps["panes"];
  readonly primary: UIChild | undefined;
  readonly secondary: UIChild | undefined;
  readonly first: UIChild | undefined;
  readonly second: UIChild | undefined;
  readonly children: UIChild | undefined;
}): readonly [UIChild | undefined, UIChild | undefined] {
  if (options.panes !== undefined) return options.panes;
  const primary = options.primary ?? options.first;
  const secondary = options.secondary ?? options.second;
  if (primary !== undefined || secondary !== undefined) return [primary, secondary];
  if (Array.isArray(options.children)) {
    return [options.children[0], options.children[1]];
  }
  return [options.children, undefined];
}

function pane(
  content: UIChild | undefined,
  label: string,
  id: string,
  orientation: SplitPaneOrientation,
  compact: boolean,
  width: number,
  disabled: boolean,
  collapsed: boolean,
  partStyle: SplitPanePartStyles["primary"] | undefined,
): UIElement {
  const fallback = content === undefined || content === null || content === false || content === "";
  const unavailable = disabled || collapsed || partStyle?.style?.interaction?.disabled === true;
  return NativeView(
    cleanProps({
      id,
      label,
      className: partStyle?.className,
      children: collapsed
        ? undefined
        : fallback
          ? [Text({ text: `${label} empty`, tone: "muted" })]
          : content,
      style: mergeInteraction(
        mergeLayout(partStyle?.style, {
          direction: "column",
          overflow: "clip",
          ...(collapsed
            ? { width: cells(0), height: cells(0) }
            : compact
              ? { width: fraction(1), height: fraction(1) }
              : orientation === "horizontal"
                ? { width: cells(width), height: fraction(1) }
                : { width: fraction(1), height: cells(width) }),
        }),
        { disabled: unavailable, focusable: false },
      ),
      semantics: withRole(withDisabled(undefined, unavailable), "region", label),
    }),
  );
}

function dividerSurface(options: {
  readonly label: string;
  readonly id: string;
  readonly orientation: SplitPaneOrientation;
  readonly compact: boolean;
  readonly disabled: boolean;
  readonly width: number;
  readonly bindings: SplitPaneProps["dividerBindings"];
  readonly partStyle: SplitPanePartStyles["divider"] | undefined;
  readonly resizeCommandId: string;
  readonly resizeDecreaseCommandId: string;
  readonly resizeIncreaseCommandId: string;
  readonly resizeResetCommandId: string;
  readonly collapsePrimaryCommandId: string;
  readonly collapseSecondaryCommandId: string;
  readonly restoreCommandId: string;
  readonly focusPreviousCommandId: string;
  readonly focusNextCommandId: string;
  readonly resizeAmount: number;
  readonly collapsed: SplitPaneProps["collapsed"];
}): UIElement {
  const unavailable =
    options.disabled || options.compact || options.partStyle?.style?.interaction?.disabled === true;
  const generated = dividerActions(options, unavailable);
  const actionBindings =
    options.bindings === undefined
      ? generated
      : unavailable
        ? disableBindings(options.bindings)
        : options.bindings;
  const glyph = options.compact
    ? Text({ text: "-", tone: "muted" })
    : options.orientation === "horizontal"
      ? Text({ text: "│", tone: "muted" })
      : Text({ text: "─", tone: "muted" });
  const affordances =
    options.bindings === undefined
      ? splitPointerAffordances(options, unavailable)
      : Object.freeze([]);
  return NativeView(
    cleanProps({
      id: options.id,
      label: options.label,
      className: options.partStyle?.className,
      children: affordances.length === 0 ? glyph : [glyph, ...affordances],
      style: mergeInteraction(
        mergeLayout(options.partStyle?.style, {
          direction: options.orientation === "horizontal" ? "column" : "row",
          overflow: "clip",
          ...(options.compact
            ? { width: fraction(1), height: cells(options.width) }
            : options.orientation === "horizontal"
              ? { width: cells(options.width), height: fraction(1) }
              : { width: fraction(1), height: cells(options.width) }),
        }),
        { disabled: unavailable, focusable: !unavailable },
      ),
      semantics: withRole(
        {
          name: options.label,
          description: options.compact
            ? "resize unavailable while panes are stacked"
            : options.collapsed === undefined
              ? "use arrow keys or pointer drag to resize panes"
              : `restore ${options.collapsed} pane or resize panes`,
          value: options.compact
            ? "stacked"
            : options.collapsed === undefined
              ? "resizable"
              : `${options.collapsed} collapsed`,
          state: { disabled: unavailable },
        },
        "separator",
        options.label,
      ),
      bindings: actionBindings,
    }),
  );
}

function splitPointerAffordances(
  options: {
    readonly label: string;
    readonly compact: boolean;
    readonly resizeDecreaseCommandId: string;
    readonly resizeIncreaseCommandId: string;
    readonly resizeResetCommandId: string;
    readonly collapsePrimaryCommandId: string;
    readonly collapseSecondaryCommandId: string;
    readonly restoreCommandId: string;
    readonly focusPreviousCommandId: string;
    readonly focusNextCommandId: string;
    readonly collapsed: SplitPaneProps["collapsed"];
  },
  disabled: boolean,
): readonly UIElement[] {
  if (options.compact) return Object.freeze([]);
  const actions = [
    [options.resizeDecreaseCommandId, `decrease ${options.label}`, "-", disabled],
    [options.resizeIncreaseCommandId, `increase ${options.label}`, "+", disabled],
    [options.resizeResetCommandId, `reset ${options.label}`, "0", disabled],
    [options.focusPreviousCommandId, "focus previous pane", "<", disabled],
    [options.focusNextCommandId, "focus next pane", ">", disabled],
    [
      options.collapsePrimaryCommandId,
      "collapse primary pane",
      "P",
      disabled || options.collapsed === "primary",
    ],
    [
      options.collapseSecondaryCommandId,
      "collapse secondary pane",
      "S",
      disabled || options.collapsed === "secondary",
    ],
    [
      options.restoreCommandId,
      "restore collapsed pane",
      "R",
      disabled || options.collapsed === undefined,
    ],
  ] as const;
  return Object.freeze(
    actions.map(([commandId, label, glyph, actionDisabled]) =>
      pointerButton(commandId, label, glyph, actionDisabled),
    ),
  );
}

function pointerButton(
  commandId: string,
  label: string,
  glyph: string,
  disabled: boolean,
): UIElement {
  return Button({
    label,
    commandId,
    disabled,
    style: {
      layout: {
        direction: "row",
        width: cells(1),
        height: cells(1),
        padding: 0,
        overflow: "clip",
      },
      interaction: { focusable: false },
    },
    bindings: [
      createActionBinding({
        commandId,
        title: label,
        disabled,
        keyboardRoutes: Object.freeze([]),
        pointerRoutes: Object.freeze([{ gesture: "activate", button: "primary" }]),
      }),
    ],
    children: Text({ text: glyph, tone: "muted", selectable: false }),
  });
}

function dividerActions(
  options: {
    readonly label: string;
    readonly orientation: SplitPaneOrientation;
    readonly compact: boolean;
    readonly resizeCommandId: string;
    readonly resizeDecreaseCommandId: string;
    readonly resizeIncreaseCommandId: string;
    readonly resizeResetCommandId: string;
    readonly collapsePrimaryCommandId: string;
    readonly collapseSecondaryCommandId: string;
    readonly restoreCommandId: string;
    readonly focusPreviousCommandId: string;
    readonly focusNextCommandId: string;
    readonly resizeAmount: number;
    readonly collapsed: SplitPaneProps["collapsed"];
  },
  disabled: boolean,
): readonly ReturnType<typeof createActionBinding>[] {
  const previousKey = options.orientation === "horizontal" ? "ArrowLeft" : "ArrowUp";
  const nextKey = options.orientation === "horizontal" ? "ArrowRight" : "ArrowDown";
  const step = String(options.resizeAmount);
  return Object.freeze([
    createActionBinding({
      commandId: options.resizeDecreaseCommandId,
      title: `decrease ${options.label} by ${step}`,
      disabled,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze([previousKey]) }]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      commandId: options.resizeIncreaseCommandId,
      title: `increase ${options.label} by ${step}`,
      disabled,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze([nextKey]) }]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      commandId: options.resizeResetCommandId,
      title: `reset ${options.label}`,
      disabled,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Home"]) }]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      commandId: options.resizeCommandId,
      title: `drag ${options.label}`,
      disabled,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Enter"]) }]),
      pointerRoutes: Object.freeze([{ gesture: "drag", button: "primary" }]),
    }),
    createActionBinding({
      commandId: options.focusPreviousCommandId,
      title: `focus previous pane`,
      disabled,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Shift+Tab"]) }]),
      pointerRoutes: Object.freeze([{ gesture: "activate", button: "secondary" }]),
    }),
    createActionBinding({
      commandId: options.focusNextCommandId,
      title: `focus next pane`,
      disabled,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Tab"]) }]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      commandId: options.collapsePrimaryCommandId,
      title: "collapse primary pane",
      disabled: disabled || options.collapsed === "primary",
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Control+ArrowLeft"]) }]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      commandId: options.collapseSecondaryCommandId,
      title: "collapse secondary pane",
      disabled: disabled || options.collapsed === "secondary",
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Control+ArrowRight"]) }]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      commandId: options.restoreCommandId,
      title: "restore collapsed pane",
      disabled: disabled || options.collapsed === undefined,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Control+0"]) }]),
      pointerRoutes: Object.freeze([]),
    }),
  ]);
}

function boundedDimension(value: number | undefined): number {
  const source = value === undefined ? DEFAULT_SPLIT_PANE_COLUMNS : value;
  if (!Number.isSafeInteger(source)) return DEFAULT_SPLIT_PANE_COLUMNS;
  return Math.min(MAX_SPLIT_PANE_DIMENSION, Math.max(1, source));
}

function boundedCell(value: number, fallback: number): number {
  if (!Number.isSafeInteger(value)) return fallback;
  return Math.min(MAX_SPLIT_PANE_DIMENSION, Math.max(0, value));
}

function normalizedRatio(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_SPLIT_RATIO;
  const ratio = value <= 1 ? value : value <= 100 ? value / 100 : value / 10_000;
  return Math.min(1, Math.max(0, ratio));
}

function boundedLabel(value: string, fallback: string): string {
  const normalized = value.replace(/[\r\n]+/gu, " ").trim();
  if (normalized.length === 0) return fallback;
  return Array.from(normalized).slice(0, MAX_SPLIT_PANE_LABEL).join("");
}
