import type { UICommonProps } from "@sytui/jsx";
import type { BreadcrumbProps } from "../breadcrumb.ts";
import type {
  CenteredStageProps,
  ContextMenuProps,
  EditorProps,
  InputProps,
  MenuProps,
  TabsProps,
} from "../component-types.ts";
import type { RadioProps, SwitchProps } from "../controls.ts";
import type { DataGridProps } from "../data-grid.ts";
import type { LogViewerProps } from "../log-viewer.ts";
import type { LOG_VIEWER_PROPS } from "./rich-content-props.ts";
import type { DataGridColumnHeaderProps } from "../data-grid-column-header.ts";
import type { MeterProps, PaginationProps, SpinnerProps } from "../catalogue-phase2.ts";
import type { SecretInputProps } from "../secret-input.ts";
import type { QRCodeProps } from "../qr-code.ts";
import type { AsciiHeadingProps } from "../ascii-heading.ts";
import type {
  EmptyStateProps,
  FailureStateProps,
  LoadingStateProps,
  StatusStateProps,
} from "../states.ts";

export const BREADCRUMB_PROPS = ["items", "label", "currentId", "separator", "children"] as const;

export const CENTERED_STAGE_PROPS = ["children", "label", "maxWidth"] as const;

export const INPUT_PROPS = [
  "value",
  "placeholder",
  "multiline",
  "cursor",
  "selectionStart",
  "selectionEnd",
  "selection",
  "label",
  "disabled",
  "readOnly",
  "error",
  "invalid",
  "controller",
  "partStyles",
] as const;

export const EDITOR_PROPS = [
  "label",
  "value",
  "placeholder",
  "disabled",
  "height",
  "columns",
  "saveCommandId",
  "cancelCommandId",
  "loading",
  "status",
  "statusMessage",
  "error",
  "controller",
  "cursor",
  "selectionStart",
  "selectionEnd",
  "selection",
] as const;

export const RADIO_PROPS = [
  "label",
  "checked",
  "selected",
  "disabled",
  "loading",
  "error",
  "columns",
  "unicodeProfile",
  "commandId",
  "value",
] as const;

export const SWITCH_PROPS = [
  "label",
  "checked",
  "defaultChecked",
  "disabled",
  "loading",
  "error",
  "noColor",
  "forceCell",
  "reducedMotion",
  "columns",
  "unicodeProfile",
  "commandId",
  "partStyles",
] as const;

export const SECRET_INPUT_PROPS = [
  "label",
  "value",
  "placeholder",
  "disabled",
  "error",
  "controller",
  "revealed",
  "revealMode",
  "revealCommandId",
  "allowCopy",
  "allowCut",
  "copyCommandId",
  "cutCommandId",
  "maxLength",
  "mask",
  "columns",
  "unicodeProfile",
  "cursor",
  "selectionStart",
  "selectionEnd",
  "selection",
] as const;

export const TABS_PROPS = [
  "label",
  "items",
  "activeId",
  "columns",
  "emptyLabel",
  "controller",
  "partStyles",
] as const;

export const MENU_PROPS = [
  "label",
  "columns",
  "items",
  "selectedId",
  "emptyLabel",
  "loading",
  "navigation",
  "maxVisibleItems",
  "controller",
  "selectCommandId",
  "closeCommandId",
  "dismissible",
  "submenuCommandId",
  "submenuCloseCommandId",
  "typeahead",
  "submenuDelay",
  "submenuCloseDelay",
  "partStyles",
  "role",
] as const;

export const CONTEXT_MENU_PROPS = [
  "columns",
  "label",
  "items",
  "selectedId",
  "open",
  "emptyLabel",
  "loading",
  "anchorId",
  "controller",
  "openCommandId",
  "closeCommandId",
  "selectCommandId",
] as const;

export const DRAWER_PROPS = [
  "children",
  "label",
  "open",
  "columns",
  "invokerId",
  "side",
  "size",
  "panelWidth",
  "rows",
  "motion",
  "reducedMotion",
  "remoteSession",
  "partStyles",
] as const;

export const SPINNER_PROPS = ["label", "active", "frame", "frames"] as const;
export const METER_PROPS = [
  "value",
  "min",
  "max",
  "label",
  "columns",
  "width",
  "unit",
  "showValue",
] as const;
export const PAGINATION_PROPS = [
  "page",
  "pageCount",
  "label",
  "columns",
  "disabled",
  "showEdges",
  "selectCommandId",
  "previousCommandId",
  "nextCommandId",
  "firstCommandId",
  "lastCommandId",
] as const;

export const STATUS_STATE_PROPS = [
  "kind",
  "label",
  "message",
  "description",
  "partStyles",
] as const;
export const STATE_HELPER_PROPS = ["label", "message", "description", "partStyles"] as const;

export const DATA_GRID_COLUMN_HEADER_PROPS = [
  "column",
  "viewportColumns",
  "compact",
  "disabled",
  "focusable",
  "resizeCommandId",
  "resizeStep",
  "label",
] as const;

export const DATA_GRID_PROPS = [
  "columns",
  "rows",
  "source",
  "dataSource",
  "queryResource",
  "viewportColumns",
  "label",
  "filterQuery",
  "filterColumnIds",
  "sortColumnId",
  "sortDirection",
  "sort",
  "filter",
  "sorts",
  "filters",
  "state",
  "sortCommandId",
  "renderFilter",
  "filterContent",
  "transformRows",
  "renderCell",
  "offsetColumn",
  "queryOffset",
  "sourceOffset",
  "offsetRow",
  "selectedId",
  "activeId",
  "activeRowId",
  "maxMaterializedRows",
  "maxVisibleRows",
  "maxVisibleItems",
  "rowCommandId",
  "loadingLabel",
  "errorLabel",
  "emptyLabel",
  "navigation",
  "controller",
  "columnModel",
  "columnState",
  "initialColumnState",
  "columnResizeCommandId",
  "columnResizeStep",
] as const;

export const QR_CODE_PROPS = [
  "content",
  "errorCorrectionLevel",
  "quietZone",
  "scale",
  "columns",
  "fallbackContent",
  "label",
] as const;

export const ASCII_HEADING_PROPS = ["text", "label", "font", "columns", "noColor"] as const;

type KeysOfUnion<Value> = Value extends unknown ? keyof Value : never;
// Native input props inherit the optional responsive transport; it is not a catalogue key.
type ComponentPropKeys<Props> = Exclude<KeysOfUnion<Props>, keyof UICommonProps | "responsive">;
type HasDuplicates<Names extends readonly unknown[], Seen = never> = Names extends readonly [
  infer Head,
  ...infer Tail,
]
  ? Head extends Seen
    ? true
    : HasDuplicates<Tail, Seen | Head>
  : false;
type ExactComponentProps<
  Props,
  Names extends readonly string[],
  Allowed extends PropertyKey = never,
> = [Exclude<ComponentPropKeys<Props>, Names[number]>] extends [never]
  ? [Exclude<Names[number], ComponentPropKeys<Props> | Allowed>] extends [never]
    ? HasDuplicates<Names> extends false
      ? true
      : false
    : false
  : false;

type PublicPropAssertions = [
  ExactComponentProps<BreadcrumbProps, typeof BREADCRUMB_PROPS, "children">,
  ExactComponentProps<CenteredStageProps, typeof CENTERED_STAGE_PROPS, "children">,
  ExactComponentProps<InputProps, typeof INPUT_PROPS>,
  ExactComponentProps<EditorProps, typeof EDITOR_PROPS>,
  ExactComponentProps<RadioProps, typeof RADIO_PROPS>,
  ExactComponentProps<SwitchProps, typeof SWITCH_PROPS>,
  ExactComponentProps<SecretInputProps, typeof SECRET_INPUT_PROPS>,
  ExactComponentProps<TabsProps, typeof TABS_PROPS>,
  ExactComponentProps<MenuProps, typeof MENU_PROPS>,
  ExactComponentProps<ContextMenuProps, typeof CONTEXT_MENU_PROPS>,
  ExactComponentProps<SpinnerProps, typeof SPINNER_PROPS>,
  ExactComponentProps<MeterProps, typeof METER_PROPS>,
  ExactComponentProps<PaginationProps, typeof PAGINATION_PROPS>,
  ExactComponentProps<StatusStateProps, typeof STATUS_STATE_PROPS>,
  ExactComponentProps<EmptyStateProps, typeof STATE_HELPER_PROPS>,
  ExactComponentProps<LoadingStateProps, typeof STATE_HELPER_PROPS>,
  ExactComponentProps<FailureStateProps, typeof STATE_HELPER_PROPS>,
  ExactComponentProps<DataGridProps, typeof DATA_GRID_PROPS>,
  ExactComponentProps<DataGridColumnHeaderProps, typeof DATA_GRID_COLUMN_HEADER_PROPS>,
  ExactComponentProps<LogViewerProps, typeof LOG_VIEWER_PROPS>,
  ExactComponentProps<QRCodeProps, typeof QR_CODE_PROPS>,
  ExactComponentProps<AsciiHeadingProps, typeof ASCII_HEADING_PROPS>,
];
type AssertTrue<Value extends true> = Value;
export type PublicPropAssertionsAreExact = AssertTrue<PublicPropAssertions[number]>;
