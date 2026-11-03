import { View as NativeView, type UICommonProps, type UIElement, type UIKey } from "@sytui/jsx";
import { fraction, mergeInteraction, mergeLayout, withRole } from "../component-helpers.ts";
import { actionBindings, cleanProps, scopedView } from "../component-utils.ts";
import type { CatalogueComponent } from "../component-types.ts";
import { Text } from "../controls.ts";
import { boundedColumns, responsiveMode } from "../catalogue/shell-policy.ts";
import { withResponsiveColumns } from "../responsive.ts";
import { boundedCount, boundedText, clamp, finiteNumber } from "../catalogue-phase2-shared.ts";
import { MAX_PHASE2_LABEL_LENGTH } from "./shared.ts";

const MAX_PHASE2_PAGES = 256;

export interface PaginationProps extends UICommonProps {
  readonly page: number;
  readonly pageCount: number;
  readonly label?: string;
  readonly columns?: number;
  readonly disabled?: boolean;
  readonly showEdges?: boolean;
  readonly selectCommandId?: string;
  readonly previousCommandId?: string;
  readonly nextCommandId?: string;
  readonly firstCommandId?: string;
  readonly lastCommandId?: string;
}

/** A bounded page navigator with compact narrow-screen labels. */
export const Pagination: CatalogueComponent<PaginationProps> = (
  props: PaginationProps,
): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Pagination(resolvedProps));
  }
  const {
    children,
    page,
    pageCount,
    label: sourceLabel = "pagination",
    columns,
    disabled = false,
    showEdges = true,
    selectCommandId = "pagination.select",
    previousCommandId = "pagination.previous",
    nextCommandId = "pagination.next",
    firstCommandId = "pagination.first",
    lastCommandId = "pagination.last",
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_PHASE2_LABEL_LENGTH, "pagination");
  const safePageCount = boundedCount(pageCount, MAX_PHASE2_PAGES);
  const safePage = clampInt(page, 1, safePageCount);
  const compact = responsiveMode(boundedColumns(columns)) === "narrow";
  const tokens = pageTokens(safePage, safePageCount, compact, showEdges);
  const controls = paginationControls({
    disabled,
    firstCommandId,
    lastCommandId,
    nextCommandId,
    ownerId: rest.id,
    previousCommandId,
    safePage,
    safePageCount,
    selectCommandId,
    showEdges,
    tokens,
  });
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? controls : [...controls, children],
      label,
      style: mergeLayout(rest.style, {
        direction: "row",
        width: rest.style?.layout?.width ?? fraction(1),
        overflow: rest.style?.layout?.overflow ?? "scroll",
        flexShrink: rest.style?.layout?.flexShrink ?? 0,
      }),
      semantics: withRole(
        {
          ...rest.semantics,
          value: rest.semantics?.value ?? `page ${String(safePage)} of ${String(safePageCount)}`,
        },
        "toolbar",
        label,
      ),
    }),
  );
};

interface PaginationControlsOptions {
  readonly disabled: boolean;
  readonly firstCommandId: string;
  readonly lastCommandId: string;
  readonly nextCommandId: string;
  readonly ownerId: UIKey | undefined;
  readonly previousCommandId: string;
  readonly safePage: number;
  readonly safePageCount: number;
  readonly selectCommandId: string;
  readonly showEdges: boolean;
  readonly tokens: readonly (number | "ellipsis")[];
}

function paginationControls(options: PaginationControlsOptions): readonly UIElement[] {
  const controls: UIElement[] = [];
  let index = 0;
  const push = (
    name: string,
    controlLabel: string,
    commandId: string,
    disabled: boolean,
    keys: readonly string[],
    actionId?: UIKey,
    selected = false,
  ): void => {
    controls.push(
      pageControl(
        name,
        controlLabel,
        commandId,
        disabled,
        keys,
        actionId,
        selected,
        options.ownerId,
        index++,
      ),
    );
  };
  if (options.showEdges) {
    push(
      "first",
      "first page",
      options.firstCommandId,
      options.disabled || options.safePage === 1,
      ["Home"],
    );
  }
  push(
    "previous",
    "previous page",
    options.previousCommandId,
    options.disabled || options.safePage === 1,
    ["ArrowLeft", "PageUp"],
  );
  for (const token of options.tokens) {
    if (token === "ellipsis") {
      controls.push(Text({ text: "...", tone: "muted" }));
      continue;
    }
    push(
      `page-${String(token)}`,
      `page ${String(token)}`,
      options.selectCommandId,
      options.disabled,
      ["Enter", " "],
      token,
      token === options.safePage,
    );
  }
  push(
    "next",
    "next page",
    options.nextCommandId,
    options.disabled || options.safePage === options.safePageCount,
    ["ArrowRight", "PageDown"],
  );
  if (options.showEdges) {
    push(
      "last",
      "last page",
      options.lastCommandId,
      options.disabled || options.safePage === options.safePageCount,
      ["End"],
    );
  }
  return controls;
}

interface PageControlOptions {
  readonly actionId?: UIKey;
  readonly selected?: boolean;
}

function pageControl(
  id: string,
  label: string,
  commandId: string,
  disabled: boolean,
  keys: readonly string[],
  actionId?: UIKey,
  selected = false,
  ownerId?: UIKey,
  index = 0,
): UIElement {
  const safeLabel = boundedText(label, MAX_PHASE2_LABEL_LENGTH, "page");
  const options: PageControlOptions = { ...(actionId === undefined ? {} : { actionId }), selected };
  return scopedView(
    cleanProps({
      children: Text({ text: displayPageLabel(safeLabel) }),
      className: selected ? "selected:bg-selection" : undefined,
      style: mergeInteraction(mergeLayout(undefined, { direction: "row", overflow: "clip" }), {
        disabled,
        focusable: !disabled,
      }),
      semantics: withRole(
        {
          state: { disabled, selected: options.selected === true },
        },
        "button",
        safeLabel,
      ),
      bindings: actionBindings(commandId, safeLabel, disabled, keys, options.actionId),
    }),
    ownerId,
    "pagination-control",
    id,
    index,
  );
}

function clampInt(value: number, minimum: number, maximum: number): number {
  return Math.round(clamp(finiteNumber(value), minimum, maximum));
}

function pageTokens(
  page: number,
  pageCount: number,
  compact: boolean,
  showEdges: boolean,
): readonly (number | "ellipsis")[] {
  if ((!compact && pageCount <= 16) || (compact && pageCount <= 5)) {
    return Array.from({ length: pageCount }, (_, index) => index + 1);
  }
  const visible = new Set<number>([page, page - 1, page + 1]);
  if (showEdges) {
    visible.add(1);
    visible.add(pageCount);
  }
  const values: number[] = [];
  for (const candidate of visible) {
    if (candidate < 1 || candidate > pageCount) continue;
    let insertion = values.length;
    for (let index = 0; index < values.length; index += 1) {
      const existing = values[index];
      if (existing !== undefined && candidate < existing) {
        insertion = index;
        break;
      }
    }
    values.splice(insertion, 0, candidate);
  }
  const tokens: (number | "ellipsis")[] = [];
  let previous = 0;
  for (const value of values) {
    if (value - previous > 1) tokens.push("ellipsis");
    tokens.push(value);
    previous = value;
  }
  return tokens;
}

function displayPageLabel(label: string): string {
  if (label === "previous page") return "<";
  if (label === "next page") return ">";
  if (label === "first page") return "<<";
  if (label === "last page") return ">>";
  return label.replace(/^page /u, "");
}
