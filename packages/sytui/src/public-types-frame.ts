import type { AccessibilitySnapshot, CellFrame } from "./spec/index.ts";
import type { SytuiStyleAttribute } from "./public-types-style.ts";

export type SytuiUint64String = string;
export interface SytuiAccessibilityNode {
  readonly id: SytuiUint64String;
  readonly parentId: SytuiUint64String | null;
  readonly role:
    | "application"
    | "alert"
    | "button"
    | "checkbox"
    | "chart"
    | "cell"
    | "columnheader"
    | "combobox"
    | "dialog"
    | "document"
    | "form"
    | "grid"
    | "heading"
    | "link"
    | "listbox"
    | "list"
    | "listitem"
    | "log"
    | "menu"
    | "menuitem"
    | "option"
    | "progressbar"
    | "radio"
    | "region"
    | "row"
    | "separator"
    | "status"
    | "switch"
    | "tab"
    | "tablist"
    | "tabpanel"
    | "textbox"
    | "toolbar"
    | "tree"
    | "treeitem"
    | "slider"
    | "spinbutton"
    | "group"
    | "radiogroup"
    | "tooltip"
    | "meter"
    | "searchbox"
    | "gridcell"
    | "menuitemcheckbox"
    | "menuitemradio"
    | "alertdialog"
    | "navigation";
  readonly name: string;
  readonly description: string | null;
  readonly value: string | null;
  readonly state: Readonly<{
    /** `"mixed"` is an indeterminate checkbox. */
    readonly checked: boolean | "mixed" | null;
    readonly disabled: boolean;
    readonly expanded: boolean | null;
    /** Native id of the node that holds virtual focus (`aria-activedescendant`). */
    readonly activeDescendant?: SytuiUint64String;
    /** `true` or the `aria-current` token; absent when not current. */
    readonly current?: true | "date" | "location" | "page" | "step" | "time";
    /** Published only when true. */
    readonly invalid?: boolean;
    readonly level?: number;
    /** Published only when true. */
    readonly modal?: boolean;
    /** Published only when true. */
    readonly multiselectable?: boolean;
    readonly orientation?: "horizontal" | "vertical";
    readonly posInSet?: number;
    /** Toggle-button state; published only on a toggle. */
    readonly pressed?: boolean | "mixed" | null;
    /** Published only when true. */
    readonly readOnly?: boolean;
    /** Published only when true. */
    readonly required?: boolean;
    readonly selected: boolean;
    readonly setSize?: number;
    readonly sort?: "ascending" | "descending" | "other";
  }>;
  readonly relationships: readonly SytuiUint64String[];
  readonly actions: readonly ("activate" | "decrement" | "focus" | "increment" | "set-value")[];
  readonly textRange: Readonly<{ readonly start: number; readonly end: number }> | null;
  readonly bounds: Readonly<{
    readonly column: number;
    readonly row: number;
    readonly width: number;
    readonly height: number;
    readonly coordinateSpace: "surface-cells";
  }> | null;
  readonly redacted: boolean;
}
export interface SytuiAccessibilitySnapshot {
  readonly spec: Readonly<{
    readonly contractId: "accessibility";
    readonly revision: AccessibilitySnapshot["spec"]["revision"];
  }>;
  readonly sessionGeneration: SytuiUint64String;
  readonly revision: SytuiUint64String;
  readonly focusedNodeId: SytuiUint64String | null;
  readonly nodes: readonly SytuiAccessibilityNode[];
  readonly textualProjection: readonly Readonly<{
    readonly nodeId: SytuiUint64String;
    readonly order: number;
    readonly text: string;
  }>[];
  readonly liveUpdates: readonly Readonly<{
    readonly nodeId: SytuiUint64String;
    readonly politeness: "assertive" | "polite";
    readonly text: string;
  }>[];
  readonly fullResync: boolean;
}
export interface SytuiCellStyleRecord {
  readonly id: SytuiUint64String;
  readonly foreground: string;
  readonly background: string;
  readonly attributes: readonly SytuiStyleAttribute[];
}
export interface SytuiCellLinkRecord {
  readonly id: SytuiUint64String;
  readonly uri: string;
}
export interface SytuiOwnerSpan {
  readonly id: SytuiUint64String;
  readonly row: number;
  readonly startColumn: number;
  readonly width: number;
  readonly text: string;
  readonly styleId: SytuiUint64String;
  readonly linkId: SytuiUint64String | null;
  readonly semanticOwner: SytuiUint64String;
  readonly hitOwner: SytuiUint64String | null;
  readonly sourceStart: number | null;
  readonly sourceEnd: number | null;
}
export type SytuiFrameCell =
  | Readonly<{
      readonly kind: "empty";
      readonly styleId: SytuiUint64String;
      readonly linkId: SytuiUint64String | null;
    }>
  | Readonly<{ readonly kind: "head"; readonly spanId: SytuiUint64String }>
  | Readonly<{
      readonly kind: "continuation";
      readonly spanId: SytuiUint64String;
      readonly headOffset: number;
    }>;
export interface SytuiCellFrame {
  readonly spec: Readonly<{
    readonly contractId: "CellFrame";
    readonly revision: CellFrame["spec"]["revision"];
  }>;
  readonly frameId: SytuiUint64String;
  readonly sceneRevision: SytuiUint64String;
  readonly columns: number;
  readonly rows: number;
  readonly unicodeProfileHash: SytuiUint64String;
  readonly themeProfileHash: SytuiUint64String;
  readonly cursor: Readonly<{
    readonly column: number;
    readonly row: number;
    readonly visible: boolean;
    readonly shape: "bar" | "block" | "underline";
  }> | null;
  readonly styles: readonly SytuiCellStyleRecord[];
  readonly links: readonly SytuiCellLinkRecord[];
  readonly spans: readonly SytuiOwnerSpan[];
  readonly cells: readonly SytuiFrameCell[];
  readonly frameHash: SytuiUint64String;
}
