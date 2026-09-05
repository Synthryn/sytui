import {
  ScrollArea as NativeScrollArea,
  View as NativeView,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";

import { cells, mergeLayout, withRelationships, withRole } from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";
import { suffixedId } from "./catalogue/shell-policy.ts";
import { boundedDataGridOffset } from "./data-grid-helpers.ts";
import type { DataGridColumnLayout, DataGridColumnRegions } from "./data-grid-columns.ts";

export function hasPinnedColumns(regions: DataGridColumnRegions): boolean {
  return regions.left.length > 0 || regions.right.length > 0;
}

export function dataGridRegionChildren(
  cellsForColumns: readonly UIElement[],
  columns: readonly DataGridColumnLayout[],
  regions: DataGridColumnRegions,
  ownerId?: UIKey,
  label = "data grid",
  offsetColumn?: number,
): readonly UIElement[] {
  const visible = columns.filter((column) => column.visible);
  const cellsById = new Map(
    visible.map((column, index) => [column.id, cellsForColumns[index]] as const),
  );
  const region = (
    side: "left" | "scroll" | "right",
    layouts: readonly DataGridColumnLayout[],
  ): UIElement | undefined => {
    const children = layouts
      .map((column) => cellsById.get(column.id))
      .filter((child): child is UIElement => child !== undefined);
    if (children.length === 0) return undefined;
    const width = layouts.reduce((sum, column) => sum + column.resolvedWidth, 0);
    const regionId = suffixedId(ownerId, `${side}-columns`);
    const content = NativeView(
      cleanProps({
        ...(regionId === undefined ? {} : { id: regionId }),
        children,
        label: `${label} ${side} columns`,
        style: mergeLayout(undefined, {
          direction: "row",
          width: cells(Math.max(1, width)),
          height: cells(1),
          overflow: "clip",
        }),
        semantics: withRole(
          withRelationships(
            undefined,
            children
              .map((child) => child.props.id)
              .filter(
                (id): id is UIKey =>
                  typeof id === "string" || typeof id === "number" || typeof id === "bigint",
              ),
          ),
          "region",
          `${label} ${side} columns`,
        ),
      }),
    );
    if (side !== "scroll" || offsetColumn === undefined) return content;
    const viewportWidth = Math.max(
      1,
      regions.viewportWidth - regions.leftWidth - regions.rightWidth,
    );
    return NativeScrollArea(
      cleanProps({
        children: content,
        label: `${label} scroll columns viewport`,
        offsetColumn: boundedDataGridOffset(offsetColumn),
        style: mergeLayout(undefined, {
          direction: "row",
          width: cells(viewportWidth),
          height: cells(1),
          overflow: "scroll",
        }),
      }),
    );
  };
  return [
    region("left", regions.left),
    region("scroll", regions.scroll),
    region("right", regions.right),
  ].filter((child): child is UIElement => child !== undefined);
}
