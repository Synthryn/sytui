import { Breadcrumb } from "../breadcrumb.ts";
import { DataGrid } from "../data-grid.ts";
import { DataGridColumnHeader } from "../data-grid-column-header.ts";
import {
  CATALOGUE_RECIPE_PRECEDENCE,
  component,
  createCatalogueContract,
  definition,
  example,
} from "./registry-support.ts";
import {
  BREADCRUMB_PROPS,
  DATA_GRID_COLUMN_HEADER_PROPS,
  DATA_GRID_PROPS,
} from "./public-props.ts";
import type { CatalogueContract, CatalogueDefinition } from "./registry-types.ts";

/** Definitions whose public props are guarded against their current APIs. */
const DATA_GRID_COLUMN_HEADER_STATES = ["default", "focused", "disabled", "narrow"] as const;
const DATA_GRID_COLUMN_HEADER_EXAMPLE = Object.freeze({
  column: { id: "name", label: "Name", width: "content", resizable: true },
  viewportColumns: 80,
});
const DATA_GRID_COLUMN_HEADER_CONTRACT: CatalogueContract = {
  ...createCatalogueContract(
    "DataGridColumnHeader",
    "data",
    DATA_GRID_COLUMN_HEADER_PROPS,
    DATA_GRID_COLUMN_HEADER_STATES,
  ),
  parts: ["root", "content", "resizeHandle"],
  events: ["focus", "blur", "change"],
  semantics: ["columnheader", "separator"],
  recipePrecedence: CATALOGUE_RECIPE_PRECEDENCE,
};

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
    definition(
      DataGridColumnHeader,
      "DataGridColumnHeader",
      "data",
      "DataGridColumnHeader component.",
      DATA_GRID_COLUMN_HEADER_PROPS,
      DATA_GRID_COLUMN_HEADER_STATES,
      [
        example(
          DataGridColumnHeader,
          "DataGridColumnHeader",
          '<DataGridColumnHeader column={{ id: "name", label: "Name", width: "content", resizable: true }} viewportColumns={80} />',
          DATA_GRID_COLUMN_HEADER_EXAMPLE,
        ),
      ],
      [],
      DATA_GRID_COLUMN_HEADER_CONTRACT,
    ),
  ];
}
