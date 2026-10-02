import {
  copyElementLifecycleMetadata,
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UIStyle,
} from "@sytui/jsx";
import { createActionBinding } from "../actions.ts";
import { fraction, mergeInteraction, mergeLayout, withRole } from "../component-helpers.ts";
import { actionBindings, cleanProps } from "../component-utils.ts";
import type { CatalogueComponent } from "../component-types.ts";
import { Text } from "../controls.ts";
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "../theme.ts";
import { boundedColumns, responsiveMode } from "../catalogue/shell-policy.ts";
import { withResponsiveColumns } from "../responsive.ts";
import { Popover } from "../overlays.ts";
import {
  attachTooltipTriggerBridge,
  tooltipContentSemantics,
  tooltipTriggerSemantics,
  type TooltipTimingController,
} from "../tooltip.ts";
import { boundedText } from "../catalogue-phase2-shared.ts";
import { MAX_PHASE2_LABEL_LENGTH } from "./shared.ts";

const MAX_PHASE2_VALUE_LENGTH = 4_096;

export interface TooltipProps extends Omit<UICommonProps, "id"> {
  readonly id: UIKey;
  readonly content: string;
  /** Terminal width used to keep the live detail surface reachable. */
  readonly columns?: number;
  readonly label?: string;
  readonly open?: boolean;
  readonly controller?: TooltipTimingController;
  readonly reducedMotion?: boolean;
  readonly openCommandId?: string;
  readonly closeCommandId?: string;
}

/** A focus- and pointer-discoverable tooltip with an optional live surface. */
export const Tooltip: CatalogueComponent<TooltipProps> = (props: TooltipProps): UIElement => {
  if (props.columns === undefined)
    return withResponsiveColumns(props, (resolvedProps) => Tooltip(resolvedProps));
  const {
    children,
    className: sourceClassName,
    content: sourceContent,
    columns,
    label: sourceLabel = "tooltip",
    open = false,
    controller,
    reducedMotion,
    openCommandId = "tooltip.open",
    closeCommandId = "tooltip.close",
    bindings,
    id,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_PHASE2_LABEL_LENGTH, "tooltip");
  const content = boundedText(sourceContent, MAX_PHASE2_VALUE_LENGTH, "tooltip unavailable");
  const narrow = responsiveMode(boundedColumns(columns)) === "narrow";
  const resolvedOpen = controller?.snapshot.open ?? open;
  const contentId = !resolvedOpen || id === undefined ? undefined : `${String(id)}:content`;
  const trigger = attachTooltipTriggerBridge(
    NativeView(
      cleanProps({
        id,
        children: children === undefined ? Text({ text: label }) : children,
        className: mergeUIClassName(UI_THEME_CLASS_NAMES["ui-button"], sourceClassName),
        style: mergeInteraction(
          mergeLayout(undefined, {
            direction: "row",
            overflow: "clip",
            ...(narrow ? { width: { kind: "percent", basisPoints: 10_000 } } : {}),
          }),
          {
            disabled: false,
            focusable: true,
          },
        ),
        semantics: tooltipTriggerSemantics({ label, contentId, open: resolvedOpen }),
        bindings: bindings ?? [
          ...actionBindings(
            resolvedOpen ? closeCommandId : openCommandId,
            `${resolvedOpen ? "close" : "show"} ${label}`,
            false,
            ["Enter", " "],
          ),
          ...(resolvedOpen
            ? [
                createActionBinding({
                  commandId: closeCommandId,
                  title: `close ${label}`,
                  keyboardRoutes: Object.freeze([
                    Object.freeze({ keys: Object.freeze(["Escape"]) }),
                  ]),
                  pointerRoutes: Object.freeze([]),
                }),
              ]
            : []),
        ],
      }),
    ),
    controller,
  );
  const contentSurface = resolvedOpen
    ? NativeView(
        cleanProps({
          ...(contentId === undefined ? {} : { id: contentId }),
          children: Text({ text: content }),
          className: UI_THEME_CLASS_NAMES["ui-menu"],
          label: `${label} details`,
          style: mergeLayout(undefined, {
            direction: "column",
            width: fraction(1),
            overflow: "clip",
          }),
          semantics: tooltipContentSemantics({ label, content, triggerId: id, reducedMotion }),
          bindings: [
            createActionBinding({
              commandId: closeCommandId,
              title: `close ${label}`,
              keyboardRoutes: Object.freeze([Object.freeze({ keys: Object.freeze(["Escape"]) })]),
              pointerRoutes: Object.freeze([
                Object.freeze({ gesture: "context", button: "secondary" }),
              ]),
            }),
          ],
        }),
      )
    : undefined;
  const surface = NativeView(
    cleanProps({
      ...rest,
      children:
        contentSurface === undefined
          ? trigger
          : [
              trigger,
              Popover({
                open: true,
                anchorId: id,
                columns,
                dismissible: false,
                label: `${label} placement`,
                style: { interaction: { focusable: false } },
                children: contentSurface,
              }),
            ],
      label,
      style: tooltipSurfaceLayout(rest.style),
      semantics: withRole(rest.semantics, "region", label),
    }),
  );
  return controller === undefined ? surface : copyElementLifecycleMetadata(trigger, surface);
};

function tooltipSurfaceLayout(style: UIStyle | undefined): UIStyle {
  return mergeLayout(style, {
    direction: "column",
    height: style?.layout?.height ?? { kind: "cells", value: 1 },
    width: style?.layout?.width ?? fraction(1),
    overflow: style?.layout?.overflow ?? "clip",
  });
}
