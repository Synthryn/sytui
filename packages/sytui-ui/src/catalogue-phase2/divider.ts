import {
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UILayoutStyle,
} from "@sytui/jsx";
import { mergeLayout, withRole } from "../component-helpers.ts";
import { cleanProps } from "../component-utils.ts";
import type { CatalogueComponent } from "../component-types.ts";
import { Text } from "../controls.ts";
import { mergeUIClassName } from "../theme.ts";
import { boundedColumns } from "../catalogue/shell-policy.ts";
import { withResponsiveColumns } from "../responsive.ts";
import { boundedCount, boundedText } from "../catalogue-phase2-shared.ts";
import { MAX_PHASE2_LABEL_LENGTH } from "./shared.ts";

/** A semantic visual rule that is bounded in both orientations. */
export interface DividerProps extends UICommonProps {
  readonly label?: string;
  readonly orientation?: "horizontal" | "vertical";
  /** Length in cells for a vertical rule; horizontal rules use columns. */
  readonly length?: number;
  readonly columns?: number;
}

export const Divider: CatalogueComponent<DividerProps> = (props: DividerProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Divider(resolvedProps));
  }
  const {
    children,
    className: sourceClassName,
    label: sourceLabel = "separator",
    orientation = "horizontal",
    length,
    columns,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_PHASE2_LABEL_LENGTH, "separator");
  const safeLength = boundedCount(
    length ?? (orientation === "horizontal" ? boundedColumns(columns) : 3),
    512,
  );
  const lineChildren =
    orientation === "horizontal"
      ? [Text({ text: "─".repeat(safeLength) })]
      : Array.from({ length: safeLength }, () => Text({ text: "│" }));
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? lineChildren : [...lineChildren, children],
      className: mergeUIClassName(
        rest.style?.recipe === undefined ? "fg-muted" : undefined,
        sourceClassName,
      ),
      label,
      style: mergeLayout(rest.style, dividerLayout(orientation, safeLength)),
      semantics: withRole(
        { ...rest.semantics, value: rest.semantics?.value ?? orientation },
        "separator",
        label,
      ),
    }),
  );
};

function dividerLayout(
  orientation: "horizontal" | "vertical" | undefined,
  length: number,
): UILayoutStyle {
  return orientation === "vertical"
    ? {
        direction: "column",
        width: { kind: "cells", value: 1 },
        height: { kind: "cells", value: length },
        overflow: "clip",
      }
    : {
        direction: "row",
        width: { kind: "percent", basisPoints: 10_000 },
        height: { kind: "cells", value: 1 },
        overflow: "clip",
      };
}
