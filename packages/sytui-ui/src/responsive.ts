import { createViewportElement, type UIElement, type UIStyle, type UIViewport } from "@sytui/jsx";
import {
  boundedColumns,
  boundedRows,
  compactShell,
  DEFAULT_COLUMNS,
  DEFAULT_ROWS,
  responsiveMode,
} from "./catalogue/shell-policy.ts";

/** Props whose layout policy depends on the live terminal width. */
export interface ResponsiveColumnsProps {
  readonly columns?: number;
  readonly style?: UIStyle;
}

/** Named style conditions derived from the measured terminal viewport. */
export type ResponsiveCondition = "narrow" | "wide" | "compact";

/**
 * Resolve the shared conditions used by responsive style variants.
 *
 * Conditions are returned in a stable order and are bounded to the three
 * names owned by the UI package. Caller-authored conditions are merged by
 * `withResponsiveStyle` without allowing duplicates.
 */
export function responsiveConditions(viewport: UIViewport): readonly ResponsiveCondition[] {
  const columns = boundedColumns(viewport.columns);
  const rows = boundedRows(viewport.rows);
  const mode = responsiveMode(columns);
  return Object.freeze([mode, ...(compactShell(columns, rows) ? (["compact"] as const) : [])]);
}

/** Add live viewport conditions while preserving caller-authored style data. */
export function withResponsiveStyle(style: UIStyle | undefined, viewport: UIViewport): UIStyle {
  const conditions: string[] = [];
  for (const condition of style?.conditions ?? []) {
    if (!conditions.includes(condition)) conditions.push(condition);
  }
  for (const condition of responsiveConditions(viewport)) {
    if (!conditions.includes(condition)) conditions.push(condition);
  }
  return Object.freeze({
    ...style,
    conditions: Object.freeze(conditions),
  });
}

/**
 * Defer a width-sensitive component until the renderer supplies its viewport.
 *
 * Components are commonly composed before a host knows its terminal size.
 * Keeping this seam at the element boundary means nested catalogue children
 * inherit the same live width as their AppShell instead of silently choosing
 * the authoring fallback width.
 */
export function withResponsiveColumns<Props extends ResponsiveColumnsProps>(
  props: Props,
  render: (resolved: Props & { readonly columns: number }) => UIElement,
): UIElement {
  if (props.columns !== undefined) {
    return render(responsiveProps(props, props.columns));
  }
  const fallback = render(responsiveProps(props, DEFAULT_COLUMNS));
  return createViewportElement(
    ({ viewport }) => render(responsiveProps(props, viewport.columns, viewport.rows)),
    undefined,
    fallback.key,
    fallback,
  );
}

function responsiveProps<Props extends ResponsiveColumnsProps>(
  props: Props,
  columns: number,
  rows = DEFAULT_ROWS,
): Props & { readonly columns: number } {
  return {
    ...props,
    columns,
    style: withResponsiveStyle(props.style, { columns, rows }),
  };
}
