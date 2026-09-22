import { CenteredStage } from "../centered-stage.ts";
import { Alert, ConfirmDialog, Toast } from "../feedback.ts";
import { Form, FormField } from "../forms.ts";
import { Checkbox } from "../checkbox.ts";
import { CodeBlock } from "../code-block.ts";
import { ContextMenu } from "../context-menu.ts";
import { Diff } from "../diff.ts";
import { Inspector } from "./inspector.ts";
import { Chart } from "./chart.ts";
import { CommandPalette } from "./palette.ts";
import { CompactActions } from "../compact-actions.ts";
import { StatusBar } from "./status.ts";
import { Tree } from "./tree.ts";
import { Radio, Switch, Text } from "../controls.ts";
import { Editor, Popover } from "../overlays.ts";
import { EmptyState, FailureState, LoadingState } from "../states.ts";
import { KeyboardLegend } from "../legend.ts";
import { Keymap } from "../keymap.ts";
import { KeyHint } from "../key-hint.ts";
import { List } from "../list.ts";
import { Markdown } from "../markdown.ts";
import { Menu } from "../menu.ts";
import { Progress } from "../progress.ts";
import { Gauge } from "../gauge.ts";
import { PromptCompletion, PromptHistory, PromptTools } from "../prompt-tools.ts";
import { RichText } from "../rich-text.ts";
import { ScrollArea } from "../scroll-area.ts";
import { ScrollBar, ScrollBarCorner } from "../scrollbar.ts";
import { SecretInput } from "../secret-input.ts";
import { SegmentedControl } from "../segmented-control.ts";
import { Select } from "../select.ts";
import { SplitPane } from "../split-pane.ts";
import { ResizableRegion } from "../resizable-region.ts";
import { Stack, Sidebar, Navbar, Focusable } from "../layout.ts";
import { Box, Column, Overlay, Row, Spacer } from "../layout-primitives.ts";
import { Table } from "../table.ts";
import { Tabs } from "../tabs.ts";
import { ThemePicker, ThemePreview } from "../theme-picker.ts";
import { ToastStack } from "../toast-stack.ts";
import { Transcript } from "../transcript.ts";
import { WhichKey } from "../which-key.ts";
import { QRCode } from "../qr-code.ts";
import { AsciiHeading } from "../ascii-heading.ts";
import {
  Accordion,
  Badge,
  Divider,
  Meter,
  Pagination,
  Spinner,
  Tooltip,
} from "../catalogue-phase2.ts";
import {
  component,
  createCatalogueContract,
  definition,
  example,
  withCatalogueStateMetadata,
} from "./registry-support.ts";
import {
  APP_SHELL_DEFINITION,
  BUTTON_DEFINITION,
  COMPOSER_DEFINITION,
  DIALOG_DEFINITION,
  INPUT_DEFINITION,
  PANEL_DEFINITION,
} from "./example-definitions.ts";
import {
  CODE_BLOCK_PROPS,
  CHART_PROPS,
  GAUGE_PROPS,
  MARKDOWN_PROPS,
  PROGRESS_PROPS,
  RICH_TEXT_PROPS,
} from "./rich-content-props.ts";
import { richContentDefinitions } from "./rich-content-definitions.ts";
import {
  COMMAND_PALETTE_PROPS,
  KEY_HINT_PROPS,
  KEYMAP_EXAMPLE,
  KEYMAP_PROPS,
} from "./navigation-props.ts";
import { CHECKBOX_PROPS, SELECT_PROPS, STATUS_BAR_PROPS, TRANSCRIPT_PROPS } from "./s16-props.ts";
import { s16FollowupDefinitions } from "./s16-followup-definitions.ts";
import { gridDefinitions, sliderDefinitions } from "./slider-definitions.ts";
import { surfaceDefinitions } from "./surface-definitions.ts";
import {
  CENTERED_STAGE_PROPS,
  CONTEXT_MENU_PROPS,
  DRAWER_PROPS,
  EDITOR_PROPS,
  METER_PROPS,
  MENU_PROPS,
  PAGINATION_PROPS,
  RADIO_PROPS,
  SECRET_INPUT_PROPS,
  SPINNER_PROPS,
  STATE_HELPER_PROPS,
  SWITCH_PROPS,
  TABS_PROPS,
  QR_CODE_PROPS,
  ASCII_HEADING_PROPS,
} from "./public-props.ts";
import { synchronizedDefinitions } from "./synchronized-definitions.ts";
import { dataDefinitions } from "./definitions-registration-data.ts";
import { agentDefinitions } from "./definitions-registration-agent.ts";
import {
  MEDIA_STATE_DEFINITIONS,
  MEDIA_STATES,
  STATUS_STATE_DEFINITION,
} from "./lifecycle-state-definitions.ts";
import type { CatalogueContract, CatalogueDefinition } from "./registry-types.ts";
import {
  collectionStates,
  contentStates,
  feedbackStates,
  inspection,
  interactiveStates,
  layoutStates,
  MARKDOWN_CONTRACT,
  sampleText,
  theme,
} from "./definitions-model.ts";
import {
  drawerImplementation,
  responsiveShellImplementation,
  sheetImplementation,
} from "./definitions-lookup.ts";

const STATE_HELPER_DATA_ATTRIBUTES = [
  "data-part",
  "data-state",
  "data-loading",
  "data-failure",
] as const;
const EMPTY_STATE_CONTRACT = withCatalogueStateMetadata(
  "EmptyState",
  "feedback",
  STATE_HELPER_PROPS,
  feedbackStates,
  STATE_HELPER_DATA_ATTRIBUTES,
);
const LOADING_STATE_CONTRACT = withCatalogueStateMetadata(
  "LoadingState",
  "feedback",
  STATE_HELPER_PROPS,
  feedbackStates,
  STATE_HELPER_DATA_ATTRIBUTES,
);
const FAILURE_STATE_CONTRACT = withCatalogueStateMetadata(
  "FailureState",
  "feedback",
  STATE_HELPER_PROPS,
  feedbackStates,
  STATE_HELPER_DATA_ATTRIBUTES,
);

const SPACER_PROPS = ["style", "className"] as const;
const SPACER_EXAMPLE = Object.freeze({ className: "grow" });
const SPACER_DEFINITION = definition(
  Spacer,
  "Spacer",
  "layout",
  "Spacer component.",
  SPACER_PROPS,
  ["default"],
  [example(Spacer, "Spacer", '<Spacer className="grow" />', SPACER_EXAMPLE)],
);
const SCROLL_BAR_CORNER_PROPS = ["semantics"] as const;
const SCROLL_BAR_CORNER_STATES = ["default"] as const;
const SCROLL_BAR_CORNER_CONTRACT: CatalogueContract = {
  ...createCatalogueContract(
    "ScrollBarCorner",
    "layout",
    SCROLL_BAR_CORNER_PROPS,
    SCROLL_BAR_CORNER_STATES,
  ),
  semantics: ["separator"],
};

export const DEFINITIONS: readonly CatalogueDefinition[] = Object.freeze([
  APP_SHELL_DEFINITION,
  component(CenteredStage, "CenteredStage", "layout", CENTERED_STAGE_PROPS, layoutStates, {
    children: sampleText,
  }),
  component(
    responsiveShellImplementation,
    "ResponsiveShell",
    "layout",
    ["columns", "sidebar", "children", "narrowMode"],
    layoutStates,
    { columns: 80, sidebar: sampleText, children: sampleText },
    { columns: 80, sidebar: structuredClone(sampleText), children: structuredClone(sampleText) },
  ),
  component(
    Stack,
    "Stack",
    "layout",
    ["children", "direction", "gap", "partStyles"],
    layoutStates,
    {
      children: sampleText,
      direction: "column",
    },
  ),
  component(Sidebar, "Sidebar", "layout", ["children", "width", "expanded"], layoutStates, {
    children: sampleText,
  }),
  component(Navbar, "Navbar", "layout", ["children", "columns", "label"], layoutStates, {
    columns: 80,
    children: sampleText,
  }),
  PANEL_DEFINITION,
  component(Focusable, "Focusable", "layout", ["children", "role", "disabled"], interactiveStates, {
    children: sampleText,
  }),
  component(Box, "Box", "layout", ["children", "label", "partStyles"], layoutStates, {
    children: sampleText,
  }),
  SPACER_DEFINITION,
  component(Column, "Column", "layout", ["children", "gap", "partStyles"], layoutStates, {
    children: sampleText,
  }),
  component(Row, "Row", "layout", ["children", "gap", "partStyles"], layoutStates, {
    children: sampleText,
  }),
  component(Overlay, "Overlay", "layout", ["children", "layer"], layoutStates, {
    children: sampleText,
  }),
  ...gridDefinitions(layoutStates),
  component(
    ScrollArea,
    "ScrollArea",
    "layout",
    ["children", "offsetRow", "offsetColumn"],
    layoutStates,
    { children: sampleText },
  ),
  component(
    ScrollBar,
    "ScrollBar",
    "layout",
    [
      "label",
      "model",
      "scrollbar",
      "controller",
      "contentSize",
      "viewportSize",
      "offset",
      "trackSize",
      "columns",
      "rows",
      "orientation",
      "visibility",
      "disabled",
      "scrollCommandId",
      "trackCommandId",
      "dragCommandId",
      "showCorner",
      "partStyles",
    ],
    ["default", "focused", "dragging", "disabled"],
    {
      contentSize: 100,
      viewportSize: 10,
      trackSize: 10,
      visibility: "always",
    },
  ),
  component(
    ScrollBarCorner,
    "ScrollBarCorner",
    "layout",
    SCROLL_BAR_CORNER_PROPS,
    SCROLL_BAR_CORNER_STATES,
    {},
    {},
    [],
    undefined,
    SCROLL_BAR_CORNER_CONTRACT,
  ),
  component(
    SplitPane,
    "SplitPane",
    "layout",
    ["panes", "orientation", "split", "splitCells", "initialSplitCells", "partStyles"],
    layoutStates,
    {
      columns: 80,
      panes: [sampleText, sampleText],
    },
  ),
  component(
    ResizableRegion,
    "ResizableRegion",
    "layout",
    [
      "children",
      "axis",
      "edge",
      "size",
      "sizeCells",
      "width",
      "height",
      "minSize",
      "maxSize",
      "minWidth",
      "maxWidth",
      "minHeight",
      "maxHeight",
      "partStyles",
    ],
    layoutStates,
    { columns: 80, children: sampleText },
  ),
  component(Text, "Text", "content", ["text", "tone", "style"], contentStates, { text: "Example" }),
  component(
    RichText,
    "RichText",
    "content",
    RICH_TEXT_PROPS,
    contentStates,
    {
      runs: [{ text: "Example" }],
    },
    { runs: [{ text: "Example" }] },
  ),
  component(
    Markdown,
    "Markdown",
    "content",
    MARKDOWN_PROPS,
    contentStates,
    { source: "# Example" },
    {},
    [],
    undefined,
    MARKDOWN_CONTRACT,
  ),
  component(
    CodeBlock,
    "CodeBlock",
    "content",
    CODE_BLOCK_PROPS,
    contentStates,
    {
      code: "const value = 1;",
    },
    { code: "const value = 1;" },
  ),
  component(Diff, "Diff", "content", ["source", "label", "maxLines"], contentStates, {
    source: "",
  }),
  component(Transcript, "Transcript", "content", TRANSCRIPT_PROPS, contentStates, { entries: [] }),
  ...richContentDefinitions(contentStates),
  ...surfaceDefinitions(contentStates),
  component(Inspector, "Inspector", "content", ["items", "sections", "columns"], contentStates, {
    items: [],
    columns: 80,
  }),
  component(Chart, "Chart", "content", CHART_PROPS, contentStates, {
    points: [],
    columns: 80,
  }),
  component(
    QRCode,
    "QRCode",
    "content",
    QR_CODE_PROPS,
    contentStates,
    {
      content: "https://sytui.dev",
      columns: 80,
    },
    {
      content: "https://sytui.dev",
      columns: 80,
    },
  ),
  component(
    AsciiHeading,
    "AsciiHeading",
    "content",
    ASCII_HEADING_PROPS,
    contentStates,
    { text: "SyTUI", columns: 80 },
    { text: "SyTUI", columns: 80 },
  ),
  component(
    KeyboardLegend,
    "KeyboardLegend",
    "content",
    ["items", "inspection", "columns"],
    contentStates,
    { inspection, columns: 80 },
  ),
  component(
    CompactActions,
    "CompactActions",
    "navigation",
    ["items", "columns", "rows", "expanded", "open"],
    layoutStates,
    {
      columns: 80,
      rows: 8,
      items: [{ id: "build", label: "Build", commandId: "project.build", keys: ["b"] }],
    },
    {
      columns: 80,
      rows: 8,
      items: [{ id: "build", label: "Build", commandId: "project.build", keys: ["b"] }],
    },
  ),
  component(
    ThemePreview,
    "ThemePreview",
    "content",
    ["theme", "environment"],
    contentStates,
    {
      theme,
    },
    { theme },
  ),
  ...MEDIA_STATE_DEFINITIONS,
  BUTTON_DEFINITION,
  INPUT_DEFINITION,
  component(Editor, "Editor", "forms", EDITOR_PROPS, interactiveStates, {
    value: "Example",
    columns: 80,
  }),
  COMPOSER_DEFINITION,
  component(Form, "Form", "forms", ["children", "label"], interactiveStates, {
    children: sampleText,
  }),
  component(
    FormField,
    "FormField",
    "forms",
    [
      "children",
      "label",
      "description",
      "help",
      "required",
      "error",
      "warning",
      "success",
      "pending",
      "invalid",
      "disabled",
      "partStyles",
    ],
    interactiveStates,
    { label: "Name", children: sampleText },
    { label: "Name", children: structuredClone(sampleText) },
  ),
  component(Checkbox, "Checkbox", "forms", CHECKBOX_PROPS, interactiveStates, {
    label: "Enabled",
  }),
  component(Radio, "Radio", "forms", RADIO_PROPS, interactiveStates, {
    label: "Option",
    columns: 80,
  }),
  component(Switch, "Switch", "forms", SWITCH_PROPS, interactiveStates, {
    label: "Enabled",
  }),
  ...sliderDefinitions(interactiveStates),
  component(SecretInput, "SecretInput", "forms", SECRET_INPUT_PROPS, interactiveStates, {
    label: "Token",
  }),
  component(
    Select,
    "Select",
    "forms",
    SELECT_PROPS,
    collectionStates,
    {
      items: [],
    },
    { items: [] },
  ),
  ...s16FollowupDefinitions(MEDIA_STATES, collectionStates),
  component(
    SegmentedControl,
    "SegmentedControl",
    "forms",
    ["items", "activeId", "orientation"],
    collectionStates,
    { items: [] },
    { items: [] },
  ),
  component(
    List,
    "List",
    "navigation",
    ["items", "selectedId", "navigation", "partStyles"],
    collectionStates,
    {
      items: [],
    },
    { items: [] },
  ),
  component(
    Table,
    "Table",
    "navigation",
    [
      "columns",
      "rows",
      "viewportColumns",
      "viewportRows",
      "offsetColumn",
      "offsetRow",
      "stickyHeader",
      "stickyColumns",
      "fixedColumns",
      "resizeCommandId",
      "resizeStep",
      "selectedId",
      "loading",
      "loadingLabel",
      "partStyles",
    ],
    collectionStates,
    {
      columns: [],
      rows: [],
      viewportColumns: 80,
      viewportRows: 24,
    },
    {
      columns: [],
      rows: [],
      viewportColumns: 80,
      viewportRows: 24,
    },
  ),
  component(
    Tabs,
    "Tabs",
    "navigation",
    TABS_PROPS,
    collectionStates,
    {
      items: [],
      columns: 80,
    },
    {
      items: [],
      columns: 80,
    },
  ),
  component(
    Tree,
    "Tree",
    "navigation",
    ["items", "selectedId", "selectedIds", "maxVisibleItems", "controller", "partStyles"],
    collectionStates,
    { items: [] },
    { items: [] },
  ),
  component(
    Menu,
    "Menu",
    "navigation",
    MENU_PROPS,
    collectionStates,
    {
      items: [],
    },
    { items: [] },
  ),
  component(
    ContextMenu,
    "ContextMenu",
    "navigation",
    CONTEXT_MENU_PROPS,
    collectionStates,
    {
      items: [],
    },
    { items: [] },
  ),
  component(
    CommandPalette,
    "CommandPalette",
    "navigation",
    COMMAND_PALETTE_PROPS,
    collectionStates,
    { items: [], open: true, columns: 80 },
  ),
  component(Keymap, "Keymap", "navigation", KEYMAP_PROPS, collectionStates, KEYMAP_EXAMPLE),
  component(KeyHint, "KeyHint", "navigation", KEY_HINT_PROPS, contentStates, {
    label: "Save",
    columns: 80,
  }),
  DIALOG_DEFINITION,
  component(drawerImplementation, "Drawer", "overlays", DRAWER_PROPS, interactiveStates, {
    open: true,
    columns: 80,
    children: sampleText,
  }),
  component(
    sheetImplementation,
    "Sheet",
    "overlays",
    [
      "children",
      "open",
      "side",
      "size",
      "rows",
      "motion",
      "reducedMotion",
      "remoteSession",
      "partStyles",
    ],
    interactiveStates,
    { open: true, columns: 80, rows: 24, children: sampleText },
  ),
  component(
    Popover,
    "Popover",
    "overlays",
    ["children", "open", "role", "partStyles"],
    interactiveStates,
    {
      open: true,
      children: sampleText,
    },
  ),
  component(Alert, "Alert", "feedback", ["message", "tone", "label"], feedbackStates, {
    message: "Ready",
  }),
  component(
    ConfirmDialog,
    "ConfirmDialog",
    "feedback",
    ["message", "open", "severity"],
    feedbackStates,
    { message: "Continue?", open: true },
  ),
  component(
    Toast,
    "Toast",
    "feedback",
    ["message", "tone", "label", "open", "dismissible", "reducedMotion", "partStyles"],
    feedbackStates,
    { message: "Saved", columns: 80 },
  ),
  component(
    ToastStack,
    "ToastStack",
    "feedback",
    ["items", "columns", "emptyLabel", "reducedMotion", "partStyles"],
    feedbackStates,
    { items: [], columns: 80 },
  ),
  component(Progress, "Progress", "feedback", PROGRESS_PROPS, feedbackStates, {
    value: 50,
    columns: 80,
  }),
  component(Gauge, "Gauge", "feedback", GAUGE_PROPS, feedbackStates, { value: 50, columns: 80 }),
  component(StatusBar, "StatusBar", "feedback", STATUS_BAR_PROPS, feedbackStates, {
    items: [],
  }),
  STATUS_STATE_DEFINITION,
  component(
    EmptyState,
    "EmptyState",
    "feedback",
    STATE_HELPER_PROPS,
    feedbackStates,
    { message: "Nothing here" },
    { message: "Nothing here" },
    [],
    undefined,
    EMPTY_STATE_CONTRACT,
  ),
  component(
    LoadingState,
    "LoadingState",
    "feedback",
    STATE_HELPER_PROPS,
    feedbackStates,
    { message: "Loading" },
    { message: "Loading" },
    [],
    undefined,
    LOADING_STATE_CONTRACT,
  ),
  component(
    FailureState,
    "FailureState",
    "feedback",
    STATE_HELPER_PROPS,
    feedbackStates,
    { message: "Unavailable" },
    { message: "Unavailable" },
    [],
    undefined,
    FAILURE_STATE_CONTRACT,
  ),
  component(
    Badge,
    "Badge",
    "feedback",
    [
      "children",
      "label",
      "count",
      "maxCount",
      "tone",
      "status",
      "variant",
      "removable",
      "disabled",
      "focusable",
      "noColor",
      "partStyles",
    ],
    feedbackStates,
    { label: "New", columns: 80 },
  ),
  component(Divider, "Divider", "feedback", ["orientation", "length", "columns"], feedbackStates, {
    columns: 80,
  }),
  component(Spinner, "Spinner", "feedback", SPINNER_PROPS, feedbackStates, { label: "Loading" }),
  component(
    Meter,
    "Meter",
    "feedback",
    METER_PROPS,
    feedbackStates,
    {
      value: 0.5,
      columns: 80,
    },
    { value: 0.5, columns: 80 },
  ),
  component(
    Pagination,
    "Pagination",
    "feedback",
    PAGINATION_PROPS,
    collectionStates,
    {
      page: 1,
      pageCount: 1,
      columns: 80,
    },
    { page: 1, pageCount: 1, columns: 80 },
  ),
  component(
    Accordion,
    "Accordion",
    "feedback",
    ["items", "expandedIds"],
    collectionStates,
    {
      items: [],
    },
    { items: [] },
  ),
  component(
    Tooltip,
    "Tooltip",
    "feedback",
    ["content", "label", "open", "controller", "reducedMotion", "children"],
    interactiveStates,
    { id: "tooltip-example", content: "Help", open: true, children: sampleText },
    { id: "tooltip-example", content: "Help", open: true, children: structuredClone(sampleText) },
  ),
  ...agentDefinitions,
  ...synchronizedDefinitions(collectionStates),
  ...dataDefinitions(),
  component(
    PromptCompletion,
    "PromptCompletion",
    "agent",
    ["items", "open", "columns"],
    collectionStates,
    { items: [], columns: 80 },
  ),
  component(
    PromptHistory,
    "PromptHistory",
    "agent",
    ["entries", "open", "columns"],
    collectionStates,
    { entries: [], columns: 80 },
  ),
  component(PromptTools, "PromptTools", "agent", ["completion", "history"], feedbackStates, {}),
  component(
    ThemePicker,
    "ThemePicker",
    "content",
    ["themes", "selectedId", "columns"],
    collectionStates,
    { themes: [], columns: 80 },
    { themes: [], columns: 80 },
  ),
  component(
    WhichKey,
    "WhichKey",
    "agent",
    ["inspection", "prefix", "columns"],
    collectionStates,
    {
      inspection,
      columns: 80,
    },
    { inspection, columns: 80 },
  ),
]);
