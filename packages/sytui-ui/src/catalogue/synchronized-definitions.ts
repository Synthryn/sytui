import { Breadcrumb } from "../breadcrumb.ts";
import { DataGrid } from "../data-grid.ts";
import { DataGridColumnHeader } from "../data-grid-column-header.ts";
import { createDataGridQueryResource } from "../data-grid-resource.ts";
import {
  CATALOGUE_RECIPE_PRECEDENCE,
  component,
  createCatalogueContract,
  definition,
  example,
  withCatalogueStateMetadata,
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
const DATA_GRID_STATES = ["default", "selected", "empty", "loading", "failure"] as const;
const DATA_GRID_CONTRACT = withCatalogueStateMetadata(
  "DataGrid",
  "data",
  DATA_GRID_PROPS,
  DATA_GRID_STATES,
  ["data-part", "data-state", "data-selected", "data-empty", "data-loading", "data-failure"],
);
const EMPTY_DATA_GRID_PROPS = {
  columns: [{ id: "job", label: "Job" }],
  rows: [],
  label: "jobs",
  emptyLabel: "No jobs found",
  viewportColumns: 20,
};
const LOADING_DATA_GRID_PROPS = {
  columns: [{ id: "job", label: "Job" }],
  label: "jobs",
  loadingLabel: "Loading jobs...",
  queryResource: "created above",
  viewportColumns: 20,
};
const FAILURE_DATA_GRID_PROPS = {
  columns: [{ id: "job", label: "Job" }],
  label: "jobs",
  errorLabel: "Jobs unavailable",
  queryResource: "created above",
  viewportColumns: 20,
};

export function synchronizedDefinitions(
  collectionStates: readonly string[],
): readonly CatalogueDefinition[] {
  return [
    component(
      Breadcrumb,
      "Breadcrumb",
      "navigation",
      BREADCRUMB_PROPS,
      collectionStates,
      { items: [{ id: "home", label: "Home", current: true }] },
      { items: [{ id: "home", label: "Home", current: true }] },
    ),
    definition(
      DataGrid,
      "DataGrid",
      "data",
      "DataGrid component.",
      DATA_GRID_PROPS,
      DATA_GRID_STATES,
      [
        example(
          DataGrid,
          "DataGrid",
          '<DataGrid columns={[{ id: "job", label: "Job" }]} emptyLabel="No jobs found" label="jobs" rows={[]} viewportColumns={20} />',
          EMPTY_DATA_GRID_PROPS,
          EMPTY_DATA_GRID_PROPS,
          undefined,
          "empty",
          "Empty jobs",
        ),
        example(
          DataGrid,
          "DataGrid",
          `import { createDataGridQueryResource } from "sytui/ui";
const queryResource = createDataGridQueryResource({
  reader: async () => ({ rows: [], totalCount: 0, start: 0 }),
});
void queryResource.request();
<DataGrid columns={[{ id: "job", label: "Job" }]} label="jobs" loadingLabel="Loading jobs..." queryResource={queryResource} viewportColumns={20} />`,
          LOADING_DATA_GRID_PROPS,
          LOADING_DATA_GRID_PROPS,
          () => {
            const queryResource = createDataGridQueryResource({
              reader: () => Promise.resolve({ rows: [], totalCount: 0, start: 0 }),
            });
            void queryResource.request();
            return { ...LOADING_DATA_GRID_PROPS, queryResource };
          },
          "loading",
          "Loading jobs",
        ),
        example(
          DataGrid,
          "DataGrid",
          `import { createDataGridQueryResource } from "sytui/ui";
const queryResource = createDataGridQueryResource({
  reader: () => { throw new Error("query unavailable"); },
});
void queryResource.request();
<DataGrid columns={[{ id: "job", label: "Job" }]} errorLabel="Jobs unavailable" label="jobs" queryResource={queryResource} viewportColumns={20} />`,
          FAILURE_DATA_GRID_PROPS,
          FAILURE_DATA_GRID_PROPS,
          () => {
            const queryResource = createDataGridQueryResource({
              reader: () => {
                throw new Error("query unavailable");
              },
            });
            void queryResource.request();
            return { ...FAILURE_DATA_GRID_PROPS, queryResource };
          },
          "failure",
          "Failed jobs",
        ),
      ],
      [],
      DATA_GRID_CONTRACT,
    ),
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
