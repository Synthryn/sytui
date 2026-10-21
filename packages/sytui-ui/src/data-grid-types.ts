import type { StyleClassName, UIChild, UICommonProps, UIKey, UIStyle } from "@sytui/jsx";
import type { TableController } from "@sytui/controllers";
import type { DataGridSource } from "./data-grid-source.ts";
import type { DataGridQueryResource } from "./data-grid-resource.ts";
import type {
  DataGridFilterInput,
  DataGridFilterRenderer,
  DataGridFilterDescriptor,
  DataGridRowsTransformer,
  DataGridSortDescriptor,
  DataGridSortInput,
  DataGridState,
  DataGridStateInput,
} from "./data-grid-state.ts";

export type DataGridCellValue = string | number | bigint | boolean | null | undefined;

/**
 * A renderer-neutral cell value that can carry presentation without making the row source depend
 * on a terminal renderer.
 */
export interface DataGridRichCell {
  readonly content?: UIChild;
  readonly text?: string;
  readonly value?: DataGridCellValue;
  readonly sortValue?: DataGridCellValue;
  readonly label?: string;
  readonly className?: StyleClassName;
  readonly style?: UIStyle;
  readonly tone?: "default" | "muted" | "accent" | "danger" | "success";
}

/** Cell primitives, rich content and already-authored UI children. */
export type DataGridCell = DataGridCellValue | DataGridRichCell | UIChild;

export type DataGridCellMap = Readonly<Record<string, DataGridCell>>;

export interface DataGridCellContext {
  readonly row: DataGridRow;
  /** Native resolved key; duplicates use rowIndex instead. */
  readonly rowKey?: UIKey | undefined;
  readonly column: DataGridColumn;
  readonly rowIndex: number;
  readonly columnIndex: number;
  readonly value: DataGridCell;
}

/** Optional app-owned renderer for a materialized cell. */
export type DataGridCellRenderer = (value: DataGridCell, context: DataGridCellContext) => UIChild;

export interface DataGridColumn {
  readonly id: string;
  readonly label: string;
  /** Fixed, content-derived, or flexible terminal-cell width for wide layouts. */
  readonly width?: number | "auto" | "content" | "flex";
  /** Visual alignment is retained by the cell seam for host-specific styles. */
  readonly align?: "left" | "center" | "right";
  /** Disable the header sort route for columns that are not orderable. */
  readonly sortable?: boolean;
  /** Column-local rich cell renderer; it runs only for visible rows. */
  readonly renderCell?: DataGridCellRenderer;
}

export interface DataGridRow {
  readonly id: UIKey;
  readonly cells: readonly DataGridCell[] | DataGridCellMap;
  readonly label?: string;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly active?: boolean;
  readonly commandId?: string;
}

interface DataGridSharedProps extends UICommonProps {
  readonly label?: string;
  readonly columns: readonly DataGridColumn[];
  /** Terminal width used to switch the grid to labeled records. */
  readonly viewportColumns?: number;
  /** Case-insensitive bounded text filter applied to row labels and cells. */
  readonly filterQuery?: string;
  /** Optional column IDs searched by `filterQuery`; omitted means every column. */
  readonly filterColumnIds?: readonly string[];
  /** Column ID used for deterministic, controlled row ordering. */
  readonly sortColumnId?: string;
  /** Controlled order; aliases keep keyboard/action integrations ergonomic. */
  readonly sortDirection?: "ascending" | "descending" | "asc" | "desc";
  /** Controlled stable sort descriptor; legacy scalar fields remain supported. */
  readonly sort?: DataGridSortInput;
  /** Controlled stable filter descriptor; legacy scalar fields remain supported. */
  readonly filter?: DataGridFilterInput;
  /** Explicit multi-descriptor aliases for callers that need compound queries. */
  readonly sorts?: readonly DataGridSortDescriptor[];
  readonly filters?: readonly DataGridFilterDescriptor[];
  /** Complete controlled state, retained by stable row and column identities. */
  readonly state?: DataGridState | DataGridStateInput;
  /** Command emitted by sortable headers; resolve its action with `dataGridColumnIdForAction`. */
  readonly sortCommandId?: string;
  /** Render a caller-owned filter control or summary above the table header. */
  readonly renderFilter?: DataGridFilterRenderer;
  /** Static caller-owned filter presentation part. */
  readonly filterContent?: UIChild;
  /** Optional explicit eager transformation; the grid does not reapply state. */
  readonly transformRows?: DataGridRowsTransformer;
  /** Optional grid-wide rich cell renderer; column renderers take precedence. */
  readonly renderCell?: DataGridCellRenderer;
  /** Horizontal scroll offset for fixed-width wide columns. */
  readonly offsetColumn?: number;
  /** Logical source offset used for the next bounded query window. */
  readonly queryOffset?: number;
  /** Alias for callers that use the scroll-area naming for the source offset. */
  readonly sourceOffset?: number;
  /** Alias matching the native scroll-area row offset. */
  readonly offsetRow?: number;
  readonly selectedId?: UIKey;
  /** Focused row identity; selection and focus can be controlled separately. */
  readonly activeId?: UIKey;
  /** Alias for callers that name the focused identity explicitly as a row. */
  readonly activeRowId?: UIKey;
  /** Maximum body rows materialized around the active row. */
  readonly maxMaterializedRows?: number;
  /** Familiar aliases for the materialization bound. */
  readonly maxVisibleRows?: number;
  readonly maxVisibleItems?: number;
  readonly rowCommandId?: string;
  /** Message shown while a query resource is loading. */
  readonly loadingLabel?: string;
  /** Message shown when a query resource fails. */
  readonly errorLabel?: string;
  readonly emptyLabel?: string;
  readonly navigation?: boolean;
  readonly controller?: TableController;
}

/**
 * A grid has at most one row authority. Eager rows, a lazy source, and a
 * retained query resource are separate branches so callers cannot accidentally
 * combine authorities while still allowing an empty grid during loading.
 */
export type DataGridProps = DataGridSharedProps &
  (
    | {
        /** Eager compatibility path for bounded, already materialized rows. */
        readonly rows: readonly DataGridRow[];
        readonly source?: never;
        readonly dataSource?: never;
        readonly queryResource?: never;
      }
    | {
        /** Lazy source path; query and identity work remain outside the renderer. */
        readonly rows?: never;
        readonly source: DataGridSource;
        readonly dataSource?: never;
        readonly queryResource?: never;
      }
    | {
        /** Alias retained for callers that name the source explicitly. */
        readonly rows?: never;
        readonly source?: never;
        readonly dataSource: DataGridSource;
        readonly queryResource?: never;
      }
    | {
        /** Retained asynchronous query state; callers subscribe and re-render. */
        readonly rows?: never;
        readonly source?: never;
        readonly dataSource?: never;
        readonly queryResource: DataGridQueryResource;
      }
    | {
        /** Empty/loading state with no row authority yet. */
        readonly rows?: never;
        readonly source?: never;
        readonly dataSource?: never;
        readonly queryResource?: never;
      }
  );
