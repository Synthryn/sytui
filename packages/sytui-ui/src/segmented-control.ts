import { View as NativeView, type UIElement } from "@sytui/jsx";
import {
  disableBindings,
  mergeInteraction,
  mergeLayout,
  withRole,
  withTabState,
} from "./component-helpers.ts";
import {
  actionBindings,
  activeTabIndex,
  cleanProps,
  collectionActionId,
  collectionItemKeys,
  scopedView,
} from "./component-utils.ts";
import { createActionBinding } from "./actions.ts";
import { Text } from "./controls.ts";
import { mergeUIClassName } from "./theme.ts";
import type {
  CatalogueComponent,
  SegmentedControlItem,
  SegmentedControlProps,
} from "./component-types.ts";

/** A bordered track; the selected segment is a filled, rounded pill inside it. */
const SEGMENTED_CLASS_NAME = "bg-raised border border-border rounded-lg";
const SEGMENT_CLASS_NAME = "px-2 rounded-md fg-muted hover:fg-heading focus:border-focus";
const SELECTED_SEGMENT_CLASS_NAME = `${SEGMENT_CLASS_NAME} bg-selection fg-heading bold`;

/** A bounded, controlled tab-like control for choosing one segment. */
export const SegmentedControl: CatalogueComponent<SegmentedControlProps> = (
  props: SegmentedControlProps,
): UIElement => {
  const {
    children,
    items,
    activeId,
    emptyLabel = "no segments",
    label = "segments",
    orientation = "horizontal",
    bindings,
    ...rest
  } = props;
  const activeIndex = activeTabIndex(items, activeId);
  const active = activeIndex < 0 ? undefined : items[activeIndex];
  const enabledCount = items.reduce((count, item) => count + (item.disabled === true ? 0 : 1), 0);
  const surfaceDisabled = enabledCount === 0 || rest.style?.interaction?.disabled === true;
  const itemKeys = collectionItemKeys(items.map((item) => item.id));
  const segmentChildren = items.map((item, index) => {
    const itemKey = itemKeys[index];
    const disabled = surfaceDisabled || item.disabled === true;
    const selected = !disabled && activeIndex === index;
    return scopedView(
      cleanProps({
        label: item.label,
        className: selected ? SELECTED_SEGMENT_CLASS_NAME : SEGMENT_CLASS_NAME,
        children: Text({ text: item.displayLabel ?? item.label }),
        style: mergeInteraction(
          mergeLayout(undefined, {
            direction: "row",
            overflow: "clip",
            ...(orientation === "vertical" ? { width: { kind: "fraction", weight: 1 } } : {}),
          }),
          { disabled, focusable: !disabled },
        ),
        semantics: withRole(
          withTabState({ name: item.label }, selected, disabled),
          "tab",
          item.label,
        ),
        bindings: [
          ...actionBindings(
            item.commandId ?? "segmented.select",
            `select ${item.label}`,
            disabled,
            ["Enter", " "],
            collectionActionId(rest.id, "segment", itemKey, index),
          ),
          ...rovingBindings(orientation, label, disabled),
        ],
      }),
      rest.id,
      "segment",
      itemKey,
      index,
    );
  });
  // A muted rule between neighbours keeps unselected labels from reading as one word.
  const separated = segmentChildren.flatMap((segment, index) =>
    index === 0
      ? [segment]
      : [
          Text({
            text: orientation === "vertical" ? "─" : "│",
            tone: "muted",
            semantics: { role: "separator", name: `${label} separator` },
          }),
          segment,
        ],
  );
  const visibleChildren =
    separated.length === 0 ? [Text({ text: emptyLabel, tone: "muted" })] : separated;

  return NativeView(
    cleanProps({
      ...rest,
      label,
      className: mergeUIClassName(
        rest.style?.recipe === undefined ? SEGMENTED_CLASS_NAME : undefined,
        rest.className,
      ),
      children: [...visibleChildren, ...(children === undefined ? [] : [children])],
      style: mergeInteraction(
        mergeLayout(rest.style, {
          direction: orientation === "vertical" ? "column" : "row",
          overflow: "scroll",
          flexShrink: rest.style?.layout?.flexShrink ?? 0,
        }),
        { disabled: surfaceDisabled, focusable: false },
      ),
      semantics: withRole(
        {
          ...rest.semantics,
          value: rest.semantics?.value ?? active?.label ?? emptyLabel,
        },
        "tablist",
        label,
      ),
      bindings:
        bindings === undefined ? undefined : surfaceDisabled ? disableBindings(bindings) : bindings,
    }),
  );
};

export type { SegmentedControlItem, SegmentedControlProps };

function rovingBindings(
  orientation: SegmentedControlProps["orientation"],
  label: string,
  disabled: boolean,
): readonly ReturnType<typeof createActionBinding>[] {
  const previousKey = orientation === "vertical" ? "ArrowUp" : "ArrowLeft";
  const nextKey = orientation === "vertical" ? "ArrowDown" : "ArrowRight";
  return Object.freeze([
    createActionBinding({
      commandId: "selection.previous",
      title: `previous ${label}`,
      disabled,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze([previousKey]) }]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      commandId: "selection.next",
      title: `next ${label}`,
      disabled,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze([nextKey]) }]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      commandId: "selection.first",
      title: `first ${label}`,
      disabled,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Home"]) }]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      commandId: "selection.last",
      title: `last ${label}`,
      disabled,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["End"]) }]),
      pointerRoutes: Object.freeze([]),
    }),
  ]);
}
