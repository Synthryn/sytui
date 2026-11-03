import type { ToastQueueController, ToastQueueItem } from "@sytui/controllers";
import {
  View as NativeView,
  Overlay as NativeOverlay,
  type UIActionBinding,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UIStyle,
} from "@sytui/jsx";
import { createActionBinding } from "./actions.ts";
import {
  cells,
  mergeInteraction,
  mergeLayout,
  mergeUIStyle,
  withRelationships,
  withRole,
} from "./component-helpers.ts";
import {
  applyPartStyle,
  applyPartStyleToChild,
  cleanProps,
  scopedNodeId,
} from "./component-utils.ts";
import { Button, Text } from "./controls.ts";
import { EmptyState } from "./states.ts";
import { toastBody } from "./feedback.ts";
import { boundedColumns, responsiveMode, suffixedId } from "./catalogue/shell-policy.ts";
import { withResponsiveColumns } from "./responsive.ts";
import type { CatalogueComponent, UIPartStyles } from "./component-types.ts";
import { mergeUIClassName } from "./theme.ts";

export const MAX_TOAST_STACK_ITEMS = 64;
const COMPACT_STACK_THRESHOLD = 3;

/** Caller-owned styling for the stack and its generated notification parts. */
export type ToastStackPartStyles = UIPartStyles<"root" | "item" | "toast" | "content" | "dismiss">;

export interface ToastStackProps extends UICommonProps {
  /** Controlled notifications used when no queue controller is supplied. */
  readonly items?: readonly ToastQueueItem[];
  /** Optional headless queue state; callers own expiration and persistence. */
  readonly controller?: ToastQueueController;
  readonly label?: string;
  /** Terminal width used to make each notification action row full width. */
  readonly columns?: number;
  readonly emptyLabel?: string;
  readonly dismissCommandId?: string;
  readonly dismissLabel?: string;
  readonly partStyles?: ToastStackPartStyles;
  readonly reducedMotion?: boolean;
  /** Owner-relative leading placement in cells. */
  readonly placementColumn?: number;
  /** Owner-relative leading placement in cells. */
  readonly placementRow?: number;
  /** Owner-relative trailing placement in cells. */
  readonly placementRight?: number;
  /** Owner-relative trailing placement in cells. */
  readonly placementBottom?: number;
}

/**
 * Renders a bounded notification queue with one action identity per item.
 * Keyboard Escape and secondary-click mirror each notification's dismiss
 * button, so hosts can route all three paths to the same controller command.
 */
export const ToastStack: CatalogueComponent<ToastStackProps> = (
  props: ToastStackProps,
): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => ToastStack(resolvedProps));
  }
  const {
    children,
    items: sourceItems,
    controller,
    label = "notifications",
    columns,
    emptyLabel = "no notifications",
    dismissCommandId = "toast-queue.dismiss",
    dismissLabel = "dismiss",
    partStyles,
    reducedMotion = false,
    bindings,
    id,
    placementColumn,
    placementRow,
    placementRight,
    placementBottom,
    ...rest
  } = props;
  const items = uniqueItems(
    (controller?.snapshot.items ?? sourceItems ?? []).slice(0, MAX_TOAST_STACK_ITEMS),
  );
  const childIds = items
    .map((item, index) => toastId(id, item, index))
    .filter((childId): childId is NonNullable<typeof childId> => childId !== undefined);
  const narrow = responsiveMode(boundedColumns(columns)) === "narrow";
  const compact = items.length >= COMPACT_STACK_THRESHOLD;
  const content =
    items.length === 0
      ? [EmptyState({ label: `${label} status`, message: emptyLabel })]
      : items.map((item, index) =>
          renderToast({
            item,
            id: toastId(id, item, index),
            columns,
            narrow,
            compact,
            dismissCommandId,
            dismissLabel,
            partStyles,
            reducedMotion,
          }),
        );
  const customChildren = applyPartStyleToChild(children, partStyles?.content);
  const surface = cleanProps({
    ...rest,
    ...(id === undefined ? {} : { id }),
    ...toastStackPlacement(narrow, placementColumn, placementRow, placementRight, placementBottom),
    children: customChildren === undefined ? content : [...content, customChildren],
    label,
    className: mergeUIClassName(rest.className, partStyles?.root?.className),
    style: stackStyle(mergeUIStyle(rest.style, partStyles?.root?.style), narrow),
    semantics: withRole(withRelationships(rest.semantics, childIds), "region", label),
    bindings,
  });
  return items.length === 0
    ? NativeView(surface)
    : NativeOverlay({ ...surface, layer: "system" as const });
};

function toastStackPlacement(
  narrow: boolean,
  placementColumn: number | undefined,
  placementRow: number | undefined,
  placementRight: number | undefined,
  placementBottom: number | undefined,
): Readonly<Record<string, number>> {
  const placement: Record<string, number> = {};
  if (narrow) {
    if (placementColumn !== undefined) placement.placementColumn = placementColumn;
    if (placementRow !== undefined) placement.placementRow = placementRow;
    if (placementRight !== undefined) placement.placementRight = placementRight;
    if (placementBottom !== undefined) placement.placementBottom = placementBottom;
    return placement;
  }
  if (placementColumn === undefined && placementRight === undefined) {
    placement.placementRight = 1;
  } else {
    if (placementColumn !== undefined) placement.placementColumn = placementColumn;
    if (placementRight !== undefined) placement.placementRight = placementRight;
  }
  if (placementRow === undefined && placementBottom === undefined) {
    placement.placementRow = 1;
  } else {
    if (placementRow !== undefined) placement.placementRow = placementRow;
    if (placementBottom !== undefined) placement.placementBottom = placementBottom;
  }
  return placement;
}

function renderToast(options: {
  readonly item: ToastQueueItem;
  readonly id: UIKey | undefined;
  readonly columns: number | undefined;
  readonly narrow: boolean;
  readonly compact: boolean;
  readonly dismissCommandId: string;
  readonly dismissLabel: string;
  readonly partStyles: ToastStackPartStyles | undefined;
  readonly reducedMotion: boolean;
}): UIElement {
  const {
    item,
    id,
    columns,
    narrow,
    compact,
    dismissCommandId,
    dismissLabel,
    partStyles,
    reducedMotion,
  } = options;
  const dismissible = item.dismissible !== false;
  const unavailable = item.loading === true;
  const binding = dismissible
    ? toastDismissBinding(item, dismissCommandId, dismissLabel)
    : undefined;
  const dismissButton = dismissible
    ? Button({
        id: suffixedId(id, "dismiss"),
        label: dismissLabel,
        commandId: dismissCommandId,
        disabled: unavailable,
        bindings: binding,
        style: narrow
          ? compact
            ? { layout: { padding: 0, overflow: "clip" } }
            : {
                layout: {
                  width: { kind: "percent", basisPoints: 10_000 },
                  overflow: "clip",
                },
              }
          : undefined,
        children: Text({ text: dismissLabel }),
      })
    : undefined;
  const styledDismissButton =
    dismissButton === undefined ? undefined : applyPartStyle(dismissButton, partStyles?.dismiss);
  return toastBody({
    id,
    label: item.title ?? item.id,
    title: item.title,
    message: item.message,
    description: item.description,
    tone: item.tone,
    loading: item.loading,
    columns,
    ...(compact
      ? {
          style: {
            layout: {
              direction: narrow ? ("column" as const) : ("row" as const),
              gap: narrow ? 0 : 1,
              height: cells(narrow && item.loading === true ? 5 : narrow ? 4 : 5),
              padding: 1,
              paddingTop: 1,
              paddingRight: 1,
              paddingBottom: 1,
              paddingLeft: 1,
              overflow: "clip" as const,
            },
          },
        }
      : {}),
    open: true,
    dismissible: false,
    closeCommandId: dismissCommandId,
    reducedMotion,
    partStyles: {
      root: partStyles?.item ?? partStyles?.toast,
    },
    children: styledDismissButton,
  });
}

function stackStyle(style: UIStyle | undefined, narrow: boolean): UIStyle {
  const layout = mergeLayout(style, {
    direction: "column",
    gap: style?.layout?.gap ?? 1,
    overflow: style?.layout?.overflow ?? "clip",
    ...(narrow ? { width: { kind: "percent", basisPoints: 10_000 } } : {}),
  });
  return {
    ...mergeInteraction(layout, {
      disabled: style?.interaction?.disabled === true,
      focusable: false,
    }),
    interaction: {
      ...style?.interaction,
      disabled: style?.interaction?.disabled === true,
      focusable: false,
      pointerEvents: "none",
    },
  };
}

function toastDismissBinding(
  item: ToastQueueItem,
  commandId: string,
  dismissLabel: string,
): readonly UIActionBinding[] {
  return Object.freeze([
    createActionBinding({
      actionId: item.id,
      commandId,
      title: `${dismissLabel} ${item.title ?? item.id}`,
      keyboardRoutes: Object.freeze([
        Object.freeze({ keys: Object.freeze(["Enter"]) }),
        Object.freeze({ keys: Object.freeze([" "]) }),
        Object.freeze({ keys: Object.freeze(["Escape"]) }),
      ]),
      pointerRoutes: Object.freeze([
        Object.freeze({ gesture: "activate" as const, button: "primary" as const }),
        Object.freeze({ gesture: "context" as const, button: "secondary" as const }),
      ]),
    }),
  ]);
}

function toastId(
  rootId: UIKey | undefined,
  item: ToastQueueItem,
  index: number,
): UIKey | undefined {
  return scopedNodeId(rootId, "toast", item.id, index);
}

function uniqueItems(items: readonly ToastQueueItem[]): readonly ToastQueueItem[] {
  const seen = new Set<string>();
  const unique: ToastQueueItem[] = [];
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    unique.push(item);
  }
  return unique;
}
