import type { TableColumn } from "./component-types.ts";

export type TableColumnSizing = "fixed" | "flex" | "content";

export interface TableColumnLayout {
  readonly id: string;
  readonly index: number;
  readonly sizing: TableColumnSizing;
  /** Resolved cell width for fixed/content tracks; flexible tracks are undefined. */
  readonly width: number | undefined;
  /** Deterministic physical width used by sticky region shells. */
  readonly resolvedWidth: number;
  /** Positive relative weight for flexible tracks. */
  readonly flex: number;
  readonly align: "left" | "center" | "right";
  readonly sticky: "left" | "right" | null;
}

export interface TableColumnEntry {
  readonly column: TableColumn;
  readonly sourceIndex: number;
  /** Logical index retained when a controller viewport renders a column slice. */
  readonly selectionIndex?: number;
  readonly layout: TableColumnLayout;
}
