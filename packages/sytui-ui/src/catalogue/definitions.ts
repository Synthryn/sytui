import { DocumentEditorController } from "@sytui/controllers";
import type { UIElement } from "@sytui/jsx";

import { AgentStream } from "../agent-stream.ts";
import { ApprovalQueue } from "../approval-queue.ts";
import { Alert, ConfirmDialog, Toast } from "../feedback.ts";
import { Form, FormField } from "../forms.ts";
import { Checkbox } from "../checkbox.ts";
import { CodeBlock } from "../code-block.ts";
import { ContextMenu } from "../context-menu.ts";
import { DataGrid } from "../data-grid.ts";
import { Diff } from "../diff.ts";
import { DocumentEditor } from "../document-editor-view.ts";
import { Composer } from "../composer.ts";
import { Inspector } from "./inspector.ts";
import { AppShell } from "./shell.ts";
import { Chart } from "./chart.ts";
import { CommandPalette } from "./palette.ts";
import { CompactActions } from "../compact-actions.ts";
import { StatusBar } from "./status.ts";
import { Tree } from "./tree.ts";
import { Input, Button, Radio, Switch, Text } from "../controls.ts";
import { Slider } from "../slider.ts";
import { Editor, Popover } from "../overlays.ts";
import { EmptyState, FailureState, LoadingState, StatusState } from "../states.ts";
import { KeyboardLegend } from "../legend.ts";
import { Keymap } from "../keymap.ts";
import { KeyHint } from "../key-hint.ts";
import { List } from "../list.ts";
import { Markdown } from "../markdown.ts";
import { Media, Image, type MediaBounds, type MediaProps } from "../media.ts";
import { Menu } from "../menu.ts";
import { Progress } from "../progress.ts";
import { Gauge } from "../gauge.ts";
import { PromptCompletion, PromptHistory, PromptTools } from "../prompt-tools.ts";
import { QuestionQueue } from "../question-queue.ts";
import { RichText } from "../rich-text.ts";
import { ScrollArea } from "../scroll-area.ts";
import { ScrollBar } from "../scrollbar.ts";
import { SecretInput } from "../secret-input.ts";
import { SegmentedControl } from "../segmented-control.ts";
import { Select } from "../select.ts";
import { SplitPane } from "../split-pane.ts";
import { ResizableRegion } from "../resizable-region.ts";
import { Stack, Sidebar, Navbar, Panel, Focusable } from "../layout.ts";
import { Box, Column, Overlay, Row } from "../layout-primitives.ts";
import { StructuredToolParts } from "../structured-tool-parts.ts";
import { Table } from "../table.ts";
import { Tabs } from "../tabs.ts";
import { ThemePicker, ThemePreview } from "../theme-picker.ts";
import { ToastStack } from "../toast-stack.ts";
import { Transcript } from "../transcript.ts";
import { VirtualizedList, type VirtualizedListOptions } from "../virtualized-list.ts";
import { WhichKey } from "../which-key.ts";
import {
  Accordion,
  Badge,
  Divider,
  Meter,
  Pagination,
  Spinner,
  Tooltip,
} from "../catalogue-phase2.ts";
import { component, deferredComponent } from "./registry-support.ts";
import {
  CODE_BLOCK_PROPS,
  CHART_PROPS,
  GAUGE_PROPS,
  MEDIA_PROPS,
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
import type { CatalogueDefinition } from "./registry-types.ts";

const sampleText = Text({ text: "Example" });
const inspection = Object.freeze({ legend: [], layers: [], truncated: false });
const theme = Object.freeze({
  id: "example",
  mode: "dark" as const,
  colorDepth: "ansi16" as const,
  tokens: Object.freeze({}),
  glyphs: Object.freeze({}),
});
const virtualSource = Object.freeze({
  count: 1,
  getKey: (): string => "one",
  getItem: (): string => "one",
});
function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isVirtualizedListOptions(value: unknown): value is VirtualizedListOptions<string> {
  if (!isRecord(value) || !isRecord(value.source) || !isRecord(value.viewport)) return false;
  return (
    typeof value.source.count === "number" &&
    typeof value.source.getKey === "function" &&
    typeof value.source.getItem === "function" &&
    typeof value.viewport.columns === "number" &&
    typeof value.viewport.rows === "number" &&
    typeof value.renderItem === "function"
  );
}

function isMediaBounds(value: unknown): value is MediaBounds {
  return isRecord(value) && typeof value.columns === "number" && typeof value.rows === "number";
}

function isMediaProps(value: unknown): value is MediaProps {
  return isRecord(value) && typeof value.alt === "string" && isMediaBounds(value.bounds);
}

const virtualizedListImplementation = (props: unknown): UIElement => {
  if (!isVirtualizedListOptions(props)) throw new Error("invalid virtualized list example");
  return VirtualizedList(props);
};
const mediaImplementation = (props: unknown): UIElement => {
  if (!isMediaProps(props)) throw new Error("invalid media example");
  return Media(props);
};
const imageImplementation = (props: unknown): UIElement => {
  if (!isMediaProps(props)) throw new Error("invalid image example");
  return Image(props);
};
const documentEditorExample = (): unknown => ({
  controller: new DocumentEditorController("Example document"),
});

const layoutStates = ["default", "focused", "narrow"];
const contentStates = ["default", "empty", "truncated"];
const interactiveStates = ["default", "focused", "disabled"];
const collectionStates = ["default", "selected", "empty"];
const feedbackStates = ["default", "loading", "failure"];
const composerProps = ["value", "status", "loading", "partStyles"];

export const DEFINITIONS: readonly CatalogueDefinition[] = Object.freeze([
  component(
    AppShell,
    "AppShell",
    "layout",
    ["columns", "rows", "navbar", "sidebar", "children"],
    layoutStates,
    { columns: 80, rows: 24, children: sampleText },
  ),
  component(
    deferredComponent("ResponsiveShell"),
    "ResponsiveShell",
    "layout",
    ["columns", "sidebar", "children", "narrowMode"],
    layoutStates,
    { columns: 80, sidebar: sampleText, children: sampleText },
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
  component(Panel, "Panel", "layout", ["children", "label"], layoutStates, {
    children: sampleText,
  }),
  component(Focusable, "Focusable", "layout", ["children", "role", "disabled"], interactiveStates, {
    children: sampleText,
  }),
  component(Box, "Box", "layout", ["children", "label", "partStyles"], layoutStates, {
    children: sampleText,
  }),
  component(Column, "Column", "layout", ["children", "gap", "partStyles"], layoutStates, {
    children: sampleText,
  }),
  component(Row, "Row", "layout", ["children", "gap", "partStyles"], layoutStates, {
    children: sampleText,
  }),
  component(Overlay, "Overlay", "layout", ["children", "layer"], layoutStates, {
    children: sampleText,
  }),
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
  component(RichText, "RichText", "content", RICH_TEXT_PROPS, contentStates, {
    runs: [{ text: "Example" }],
  }),
  component(Markdown, "Markdown", "content", ["source", "chunks", "streaming"], contentStates, {
    source: "# Example",
  }),
  component(CodeBlock, "CodeBlock", "content", CODE_BLOCK_PROPS, contentStates, {
    code: "const value = 1;",
  }),
  component(Diff, "Diff", "content", ["source", "label", "maxLines"], contentStates, {
    source: "",
  }),
  component(Transcript, "Transcript", "content", TRANSCRIPT_PROPS, contentStates, { entries: [] }),
  ...richContentDefinitions(contentStates),
  component(Inspector, "Inspector", "content", ["items", "sections", "columns"], contentStates, {
    items: [],
    columns: 80,
  }),
  component(Chart, "Chart", "content", CHART_PROPS, contentStates, {
    points: [],
    columns: 80,
  }),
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
  ),
  component(mediaImplementation, "Media", "content", MEDIA_PROPS, contentStates, {
    alt: "Preview",
    bounds: { columns: 4, rows: 2 },
  }),
  component(imageImplementation, "Image", "content", MEDIA_PROPS, contentStates, {
    alt: "Preview",
    bounds: { columns: 4, rows: 2 },
  }),
  component(ThemePreview, "ThemePreview", "content", ["theme", "environment"], contentStates, {
    theme,
  }),
  component(
    Button,
    "Button",
    "forms",
    ["children", "label", "disabled", "partStyles"],
    interactiveStates,
    {
      label: "Run",
      children: sampleText,
    },
  ),
  component(
    Input,
    "Input",
    "forms",
    ["value", "placeholder", "disabled", "partStyles"],
    interactiveStates,
    {
      value: "Example",
    },
  ),
  component(Editor, "Editor", "forms", ["value", "columns", "height"], interactiveStates, {
    value: "Example",
    columns: 80,
  }),
  component(Composer, "Composer", "forms", composerProps, interactiveStates, { columns: 80 }),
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
  ),
  component(Checkbox, "Checkbox", "forms", CHECKBOX_PROPS, interactiveStates, {
    label: "Enabled",
  }),
  component(Radio, "Radio", "forms", ["label", "checked", "disabled"], interactiveStates, {
    label: "Option",
    columns: 80,
  }),
  component(Switch, "Switch", "forms", ["label", "checked", "disabled"], interactiveStates, {
    label: "Enabled",
  }),
  component(
    Slider,
    "Slider",
    "forms",
    [
      "value",
      "defaultValue",
      "min",
      "max",
      "step",
      "label",
      "disabled",
      "loading",
      "error",
      "noColor",
      "columns",
      "width",
      "showValue",
      "commandId",
      "decreaseCommandId",
      "increaseCommandId",
      "minCommandId",
      "maxCommandId",
      "setCommandId",
      "trackCommandId",
      "dragCommandId",
      "partStyles",
    ],
    interactiveStates,
    { value: 50, columns: 80 },
  ),
  component(SecretInput, "SecretInput", "forms", ["label", "value", "reveal"], interactiveStates, {
    label: "Token",
  }),
  component(Select, "Select", "forms", SELECT_PROPS, collectionStates, {
    items: [],
  }),
  ...s16FollowupDefinitions(contentStates, collectionStates),
  component(
    SegmentedControl,
    "SegmentedControl",
    "forms",
    ["items", "activeId", "orientation"],
    collectionStates,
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
    ["items", "activeId", "columns", "controller", "partStyles"],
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
  ),
  component(
    Menu,
    "Menu",
    "navigation",
    ["items", "selectedId", "role", "maxVisibleItems"],
    collectionStates,
    {
      items: [],
    },
  ),
  component(
    ContextMenu,
    "ContextMenu",
    "navigation",
    [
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
    ],
    collectionStates,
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
  component(
    deferredComponent("Dialog"),
    "Dialog",
    "overlays",
    [
      "children",
      "open",
      "modal",
      "dismissible",
      "closeOnEscape",
      "closeOnOutsideClick",
      "title",
      "descriptionContent",
      "close",
      "partStyles",
    ],
    interactiveStates,
    { open: true, columns: 80, children: sampleText },
  ),
  component(
    deferredComponent("Drawer"),
    "Drawer",
    "overlays",
    [
      "children",
      "open",
      "side",
      "size",
      "panelWidth",
      "rows",
      "motion",
      "reducedMotion",
      "remoteSession",
      "partStyles",
    ],
    interactiveStates,
    { open: true, columns: 80, children: sampleText },
  ),
  component(
    deferredComponent("Sheet"),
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
  component(
    StatusState,
    "StatusState",
    "feedback",
    ["kind", "message", "description", "partStyles"],
    feedbackStates,
    { kind: "loading" },
  ),
  component(
    EmptyState,
    "EmptyState",
    "feedback",
    ["message", "label", "partStyles"],
    feedbackStates,
    {
      message: "Nothing here",
    },
  ),
  component(
    LoadingState,
    "LoadingState",
    "feedback",
    ["message", "label", "partStyles"],
    feedbackStates,
    {
      message: "Loading",
    },
  ),
  component(
    FailureState,
    "FailureState",
    "feedback",
    ["message", "description", "partStyles"],
    feedbackStates,
    {
      message: "Unavailable",
    },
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
  component(Spinner, "Spinner", "feedback", ["label", "columns"], feedbackStates, { columns: 80 }),
  component(Meter, "Meter", "feedback", ["value", "max", "columns"], feedbackStates, {
    value: 0.5,
    columns: 80,
  }),
  component(
    Pagination,
    "Pagination",
    "feedback",
    ["page", "pageCount", "columns"],
    collectionStates,
    { page: 1, pageCount: 1, columns: 80 },
  ),
  component(Accordion, "Accordion", "feedback", ["items", "expandedIds"], collectionStates, {
    items: [],
  }),
  component(
    Tooltip,
    "Tooltip",
    "feedback",
    ["content", "label", "open", "controller", "reducedMotion", "children"],
    interactiveStates,
    { id: "tooltip-example", content: "Help", open: true, children: sampleText },
  ),
  component(
    AgentStream,
    "AgentStream",
    "agent",
    ["entries", "status", "followTail"],
    feedbackStates,
    { entries: [] },
  ),
  component(
    StructuredToolParts,
    "StructuredToolParts",
    "agent",
    ["parts", "entries", "followTail"],
    feedbackStates,
    { parts: [] },
  ),
  component(
    ApprovalQueue,
    "ApprovalQueue",
    "agent",
    ["requests", "maxVisible", "emptyLabel"],
    feedbackStates,
    { requests: [] },
  ),
  component(
    QuestionQueue,
    "QuestionQueue",
    "agent",
    ["pending", "history", "columns"],
    feedbackStates,
    { pending: [], history: [], columns: 80 },
  ),
  component(
    DataGrid,
    "DataGrid",
    "data",
    ["columns", "rows", "viewportColumns"],
    collectionStates,
    { columns: [], rows: [], viewportColumns: 80 },
  ),
  component(
    virtualizedListImplementation,
    "VirtualizedList",
    "data",
    [
      "source",
      "viewport",
      "renderItem",
      "selection",
      "selectionController",
      "activeId",
      "focusedId",
      "selectedIds",
      "selectionAnchorId",
      "partStyles",
    ],
    collectionStates,
    {
      source: virtualSource,
      viewport: { columns: 80, rows: 8 },
      renderItem: (value: string): string => value,
    },
    { source: "virtual source", viewport: { columns: 80, rows: 8 } },
  ),
  component(
    DocumentEditor,
    "DocumentEditor",
    "data",
    ["controller", "viewport", "selection"],
    interactiveStates,
    {},
    { controller: "DocumentEditorController" },
    ["DocumentEditorView"],
    documentEditorExample,
  ),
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
  ),
  component(WhichKey, "WhichKey", "agent", ["inspection", "prefix", "columns"], collectionStates, {
    inspection,
    columns: 80,
  }),
]);
