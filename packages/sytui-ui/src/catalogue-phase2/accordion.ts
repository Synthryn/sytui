import { View as NativeView, type UICommonProps, type UIElement, type UIKey } from "@sytui/jsx";
import { createActionBinding } from "../actions.ts";
import {
  fraction,
  mergeInteraction,
  mergeLayout,
  withDisabled,
  withExpanded,
  withRelationships,
  withRole,
} from "../component-helpers.ts";
import { actionBindings, cleanProps, scopedNodeId } from "../component-utils.ts";
import type { CatalogueComponent } from "../component-types.ts";
import { Text } from "../controls.ts";
import { boundedCount, boundedText } from "../catalogue-phase2-shared.ts";
import { MAX_PHASE2_LABEL_LENGTH } from "./shared.ts";

export const MAX_ACCORDION_ITEMS = 256;

export interface AccordionItem {
  readonly id: UIKey;
  readonly label: string;
  readonly content: UIElement;
  readonly expanded?: boolean;
  readonly disabled?: boolean;
  readonly commandId?: string;
}

export interface AccordionProps extends UICommonProps {
  readonly items: readonly AccordionItem[];
  readonly label?: string;
  readonly expandedIds?: readonly UIKey[];
  readonly maxItems?: number;
  readonly multiple?: boolean;
}

/** A disclosure collection with stable header/panel relationships. */
export const Accordion: CatalogueComponent<AccordionProps> = (props: AccordionProps): UIElement => {
  const {
    children,
    items,
    label: sourceLabel = "accordion",
    expandedIds,
    maxItems,
    multiple = true,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_PHASE2_LABEL_LENGTH, "accordion");
  const rootDisabled = rest.style?.interaction?.disabled === true;
  const itemLimit =
    maxItems === undefined ? MAX_ACCORDION_ITEMS : boundedCount(maxItems, MAX_ACCORDION_ITEMS);
  const admittedItems = items.slice(0, itemLimit);
  const expandedKeys =
    expandedIds === undefined
      ? undefined
      : new Set<string>(
          expandedIds.slice(0, MAX_ACCORDION_ITEMS).map((candidate) => String(candidate)),
        );
  let firstExpanded = false;
  const rows: UIElement[] = admittedItems.map((item, index) => {
    const itemLabel = boundedText(item.label, MAX_PHASE2_LABEL_LENGTH, "section");
    const requested =
      expandedKeys === undefined ? item.expanded === true : expandedKeys.has(String(item.id));
    const expanded = requested && (multiple || !firstExpanded);
    if (expanded) firstExpanded = true;
    const disabled = rootDisabled || item.disabled === true;
    const headerId = scopedNodeId(rest.id, "accordion-header", item.id, index);
    const panelId =
      headerId === undefined
        ? undefined
        : scopedNodeId(headerId, "accordion-panel", item.id, index);
    const headerBindings = accordionBindings(
      item.commandId ?? "accordion.toggle",
      itemLabel,
      disabled,
    );
    const header = NativeView(
      cleanProps({
        ...(headerId === undefined ? {} : { id: headerId }),
        children: [Text({ text: expanded ? "[-]" : "[+]" }), Text({ text: itemLabel })],
        className: expanded ? "selected:bg-selection" : undefined,
        style: mergeInteraction(mergeLayout(undefined, { direction: "row", overflow: "clip" }), {
          disabled,
          focusable: !disabled,
        }),
        semantics: withRole(
          withRelationships(
            withExpanded(withDisabled({ name: itemLabel }, disabled), expanded),
            expanded && panelId !== undefined ? [panelId] : [],
          ),
          "button",
          itemLabel,
        ),
        bindings: headerBindings,
      }),
    );
    const panel = expanded
      ? NativeView(
          cleanProps({
            ...(panelId === undefined ? {} : { id: panelId }),
            children: item.content,
            style: mergeLayout(undefined, {
              direction: "column",
              width: fraction(1),
              overflow: "clip",
            }),
            semantics: withRole(
              withRelationships(
                { name: `${itemLabel} content` },
                headerId === undefined ? [] : [headerId],
              ),
              "region",
              `${itemLabel} content`,
            ),
          }),
        )
      : undefined;
    return NativeView(
      cleanProps({
        children: panel === undefined ? header : [header, panel],
        style: mergeLayout(undefined, { direction: "column", overflow: "clip" }),
      }),
    );
  });
  if (rows.length === 0) rows.push(Text({ text: "no sections", tone: "muted" }));
  if (items.length > admittedItems.length) {
    rows.push(Text({ text: "some sections omitted", tone: "muted" }));
  }
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? rows : [...rows, children],
      label,
      style: mergeLayout(rest.style, {
        direction: "column",
        width: rest.style?.layout?.width ?? fraction(1),
        overflow: rest.style?.layout?.overflow ?? "clip",
      }),
      semantics: withRole(rest.semantics, "region", label),
    }),
  );
};

function accordionBindings(commandId: string, label: string, disabled: boolean) {
  return Object.freeze([
    ...actionBindings(commandId, `toggle ${label}`, disabled, ["Enter", " "]),
    createActionBinding({
      commandId: "selection.previous",
      title: `previous section`,
      disabled,
      keyboardRoutes: Object.freeze([
        Object.freeze({ keys: Object.freeze(["ArrowUp"]) }),
        Object.freeze({ keys: Object.freeze(["k"]) }),
      ]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      commandId: "selection.next",
      title: `next section`,
      disabled,
      keyboardRoutes: Object.freeze([
        Object.freeze({ keys: Object.freeze(["ArrowDown"]) }),
        Object.freeze({ keys: Object.freeze(["j"]) }),
      ]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      commandId: "selection.first",
      title: "first section",
      disabled,
      keyboardRoutes: Object.freeze([Object.freeze({ keys: Object.freeze(["Home"]) })]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      commandId: "selection.last",
      title: "last section",
      disabled,
      keyboardRoutes: Object.freeze([Object.freeze({ keys: Object.freeze(["End"]) })]),
      pointerRoutes: Object.freeze([]),
    }),
  ]);
}
