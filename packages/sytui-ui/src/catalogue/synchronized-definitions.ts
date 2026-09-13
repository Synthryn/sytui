import { Breadcrumb } from "../breadcrumb.ts";
import { DataGrid } from "../data-grid.ts";
import { component } from "./registry-support.ts";
import { BREADCRUMB_PROPS, DATA_GRID_PROPS } from "./public-props.ts";
import type { CatalogueDefinition } from "./registry-types.ts";

/** Definitions whose public props are guarded against their current APIs. */
export function synchronizedDefinitions(
  collectionStates: readonly string[],
): readonly CatalogueDefinition[] {
  return [
    component(Breadcrumb, "Breadcrumb", "navigation", BREADCRUMB_PROPS, collectionStates, {
      items: [{ id: "home", label: "Home", current: true }],
    }),
    component(DataGrid, "DataGrid", "data", DATA_GRID_PROPS, collectionStates, {
      columns: [],
      rows: [],
      viewportColumns: 80,
    }),
  ];
}
