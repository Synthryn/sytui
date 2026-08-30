import type { ToastQueueController, ToastQueueItem } from "@sytui/controllers";
import {
  View as NativeView,
  Overlay as NativeOverlay,
  type UIActionBinding,
  type UICommonProps,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";
import { createActionBinding } from "./actions.ts";
import {
  cells,
  mergeInteraction,
  mergeLayout,
  withRelationships,
  withRole,
} from "./component-helpers.ts";
import { cleanProps, scopedNodeId } from "./component-utils.ts";
import { Button, Text } from "./controls.ts";
import { EmptyState } from "./states.ts";
import { toastBody } from "./feedback.ts";
import { boundedColumns, responsiveMode, suffixedId } from "./catalogue/shell-policy.ts";
import { withResponsiveColumns } from "./responsive.ts";
import type { CatalogueComponent } from "./component-types.ts";

export const MAX_TOAST_STACK_ITEMS = 64;
const COMPACT_STACK_THRESHOLD = 3;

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
    bindings,
    id,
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
          }),
        );
  const surface = cleanProps({
    ...rest,
    ...(id === undefined ? {} : { id }),
    children: children === undefined ? content : [...content, children],
    label,
    style: {
      ...mergeInteraction(
        mergeLayout(rest.style, {
          direction: "column",
          gap: rest.style?.layout?.gap ?? 1,
          overflow: rest.style?.layout?.overflow ?? "clip",
          ...(narrow ? { width: { kind: "percent", basisPoints: 10_000 } } : {}),
        }),
        { disabled: rest.style?.interaction?.disabled === true, focusable: false },
      ),
      interaction: {
        ...rest.style?.interaction,
        disabled: rest.style?.interaction?.disabled === true,
        focusable: false,
        pointerEvents: "none",
      },
    },
    semantics: withRole(withRelationships(rest.semantics, childIds), "region", label),
    bindings,
  });
  return items.length === 0
    ? NativeView(surface)
    : NativeOverlay({ ...surface, layer: "system" as const });
};

function renderToast(options: {
  readonly item: ToastQueueItem;
  readonly id: UIKey | undefined;
  readonly columns: number | undefined;
  readonly narrow: boolean;
  readonly compact: boolean;
  readonly dismissCommandId: string;
  readonly dismissLabel: string;
}): UIElement {
  const { item, id, columns, narrow, compact, dismissCommandId, dismissLabel } = options;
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
              overflow: "clip" as const,
            },
          },
        }
      : {}),
    open: true,
    dismissible: false,
    closeCommandId: dismissCommandId,
    children: dismissButton,
  });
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
