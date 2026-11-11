import {
  Button,
  AppShell,
  Alert,
  AsciiHeading,
  Box,
  Breadcrumb,
  Chart,
  CHART_SEMANTIC_TRUNCATION_DISCLOSURE,
  MAX_CHART_SEMANTIC_VALUE_LENGTH,
  CenteredStage,
  CommandPalette,
  Column,
  ConfirmDialog,
  Editor,
  Focusable,
  Form,
  FormField,
  GridCell,
  GridItem as GridItemFactory,
  Input,
  Inspector,
  INSPECTOR_SENSITIVE_VALUE_DISCLOSURE,
  MAX_INSPECTOR_DEPTH,
  MAX_INSPECTOR_DESCRIPTION_LENGTH,
  MAX_INSPECTOR_ITEMS,
  MAX_INSPECTOR_LABEL_LENGTH,
  MAX_INSPECTOR_SECTIONS,
  MAX_INSPECTOR_VALUE_LENGTH,
  List,
  Navbar,
  Overlay,
  Panel,
  Card,
  Popover,
  QRCode,
  Radio,
  RadioGroup,
  RichText,
  SecretInput,
  Sidebar,
  Row,
  Spacer,
  Stack,
  StatusBar,
  Switch,
  Table,
  Tabs,
  Text,
  Toast,
  ToastStack,
  Tree,
} from "./components.ts";
import { Checkbox } from "./checkbox.ts";
import { Avatar } from "./avatar.ts";
import { createVirtualizedList, VirtualizedList } from "./virtualized-list.ts";
import { ScrollArea } from "./scroll-area.ts";
import { ScrollBar, ScrollBarCorner } from "./scrollbar.ts";
import { SegmentedControl } from "./segmented-control.ts";
import { Select } from "./select.ts";
import { Diff } from "./diff.ts";
import { Combobox } from "./combobox.ts";
import { ContextMenu } from "./context-menu.ts";
import { Menu } from "./menu.ts";
import { SplitPane } from "./split-pane.ts";
import { ResizableRegion } from "./resizable-region.ts";
import { DataGrid } from "./data-grid.ts";
import { Dialog } from "./dialog.ts";
import { Drawer, Sheet } from "./drawer.ts";
import { Slider } from "./slider.ts";
import { Grid } from "./grid.ts";
import { Image } from "./media.ts";
import { Canvas } from "./canvas.ts";
import { Icon } from "./icon.ts";
import {
  cx,
  MAX_CLASS_NAME_LENGTH,
  MAX_CLASS_NAME_TOKENS,
  type ClassNameValue,
  type ComposedClassName,
} from "@sytui/jsx";
export type { DialogProps } from "./dialog.ts";
export type * from "./data-grid.ts";
export * from "./data-grid-columns.ts";
export {
  applyDataGridState,
  createDataGridState,
  normalizeDataGridState,
  reconcileDataGridState,
} from "./data-grid-state.ts";
export {
  createDataGridDataSource,
  createDataGridSource,
  MAX_DATA_GRID_QUERY_ROWS,
  MAX_DATA_GRID_SOURCE_ROWS,
  queryDataGridSource,
} from "./data-grid-source.ts";
export type {
  DataGridDataSource,
  DataGridDataSourceOptions,
  DataGridAsyncQueryReader,
  DataGridSyncQueryReader,
  DataGridQueryReader,
  DataGridQueryRequest,
  DataGridQueryResult,
  DataGridQueryFilterDescriptor,
  DataGridQuerySortDescriptor,
  DataGridSortDirection,
  DataGridSource,
  DataGridSourceOptions,
} from "./data-grid-source.ts";
export * from "./data-grid-resource.ts";
export {
  collectionActionId,
  collectionActionIdForNode,
  type CollectionActionPhase,
} from "./component-utils.ts";
export type * from "./authoring-types.ts";
export { DocumentEditor, DocumentEditorView } from "./document-editor-view.ts";
export type * from "./document-editor-view.ts";

export {
  MAX_VIRTUAL_LIST_ITEMS,
  MAX_VIRTUAL_LIST_MATERIALIZED_ROWS,
  MAX_VIRTUAL_LIST_OVERSCAN,
  MAX_VIRTUAL_LIST_ROW_HEIGHT,
  VirtualList,
  VirtualListInputError,
} from "@sytui/core";
export {
  createViewportElement,
  mountCustomSurface,
  type ViewportElementFactory,
  type CustomSurfaceHitBinding,
  type CustomSurfaceMountOptions,
} from "@sytui/jsx";
export {
  MAX_BREADCRUMB_ITEMS,
  MAX_BREADCRUMB_LABEL_LENGTH,
  MAX_BREADCRUMB_SEPARATOR_LENGTH,
} from "./breadcrumb.ts";
export type {
  VirtualListDataSource,
  VirtualListInvalidationReason,
  VirtualListOptions,
  VirtualListResult,
  VirtualListRow,
  VirtualListViewport,
  VirtualListWindow,
} from "@sytui/core";

export * from "./theme.ts";
export { cx, MAX_CLASS_NAME_LENGTH, MAX_CLASS_NAME_TOKENS };
export type { ClassNameValue, ComposedClassName };

export { createActionBinding, createActionRegistry, UIActionRegistry } from "./actions.ts";
export { AgentStream } from "./agent-stream.ts";
export type { AgentStreamProps } from "./agent-stream.ts";
export { StructuredToolParts } from "./structured-tool-parts.ts";
export type { StructuredToolPartsProps } from "./structured-tool-parts.ts";
export { ApprovalQueue } from "./approval-queue.ts";
export type { ApprovalQueueProps } from "./approval-queue.ts";
export { QuestionQueue } from "./question-queue.ts";
export type { QuestionQueueProps } from "./question-queue.ts";
export type {
  ActionBindingOptions,
  UIActionContext,
  UIActionDispatch,
  UIActionError,
  UIActionErrorCode,
  UIActionHandler,
  UIActionInput,
  UIActionLinkMetadata,
  UIActionRegistryOptions,
  UIActionResult,
} from "./actions.ts";
export {
  dispatchControllerAction,
  matchingSelectionSnapshot,
  selectionIndexForAction,
  structuredToolPartActionForId,
  toastQueueIndexForAction,
} from "./controllers.ts";
export type { ControllerActionOptions } from "./controllers.ts";
export {
  ControllerSet,
  createControllerSetActionHandler,
  dispatchControllerSetAction,
} from "./controller-actions.ts";
export type {
  ControllerActionMap,
  ControllerSetActionHandler,
  ControllerSetActionMap,
  ControllerSetActionOptions,
  ControllerSetActionOptionsResolver,
} from "./controller-actions.ts";
export {
  AgentStreamController,
  ClipboardCapability,
  createClipboardCapability,
  createSynchronousClipboardAdapter,
  copyDocumentInputToClipboard,
  copyTextInputToClipboard,
  cutDocumentInputToClipboard,
  cutTextInputToClipboard,
  DEFAULT_CLIPBOARD_MAX_BYTES,
  DEFAULT_CLIPBOARD_TIMEOUT_MS,
  MAX_CLIPBOARD_BYTES,
  MAX_CLIPBOARD_TIMEOUT_MS,
  pasteDocumentInputFromClipboard,
  pasteTextInputFromClipboard,
  StructuredToolPartController,
  ApprovalQueueController,
  questionActionForId,
  questionActionId,
  questionCustomInputActionId,
  questionCustomInputCancelActionId,
  questionOptionActionId,
  ComboboxController,
  ContextMenuController,
  DialogController,
  DocumentEditorController,
  DocumentEditorInputController,
  ListController,
  MenuController,
  SelectionController,
  TableController,
  TabsController,
  TranscriptController,
  TranscriptSearchController,
  TextInputController,
  TreeController,
  OutlineController,
  VirtualizationController,
  QuestionQueueController,
  MAX_TREE_DEPTH,
  MAX_TREE_READ_ROWS,
  MAX_OUTLINE_HISTORY,
  MAX_OUTLINE_OWNER_LENGTH,
} from "./controllers.ts";
export type * from "./controllers.ts";

export {
  AppShell,
  Alert,
  AsciiHeading,
  Avatar,
  Box,
  Breadcrumb,
  Button,
  Checkbox,
  Chart,
  CHART_SEMANTIC_TRUNCATION_DISCLOSURE,
  MAX_CHART_SEMANTIC_VALUE_LENGTH,
  CenteredStage,
  CommandPalette,
  Column,
  Combobox,
  ConfirmDialog,
  ContextMenu,
  DataGrid,
  Dialog,
  Drawer,
  Diff,
  Editor,
  Focusable,
  Form,
  FormField,
  GridCell,
  GridItemFactory as GridItem,
  createVirtualizedList,
  VirtualizedList,
  Input,
  Inspector,
  INSPECTOR_SENSITIVE_VALUE_DISCLOSURE,
  MAX_INSPECTOR_DEPTH,
  MAX_INSPECTOR_DESCRIPTION_LENGTH,
  MAX_INSPECTOR_ITEMS,
  MAX_INSPECTOR_LABEL_LENGTH,
  MAX_INSPECTOR_SECTIONS,
  MAX_INSPECTOR_VALUE_LENGTH,
  List,
  Menu,
  Navbar,
  Overlay,
  Panel,
  Card,
  Popover,
  QRCode,
  Radio,
  RadioGroup,
  RichText,
  Row,
  ResizableRegion,
  Spacer,
  Sidebar,
  ScrollArea,
  ScrollBar,
  ScrollBarCorner,
  SegmentedControl,
  Select,
  SecretInput,
  Sheet,
  SplitPane,
  Stack,
  StatusBar,
  Switch,
  Slider,
  Grid,
  Table,
  Tabs,
  Text,
  Toast,
  ToastStack,
  Tree,
  Image,
  Canvas,
  Icon,
};
export * from "./compact-actions.ts";
export * from "./catalogue/manifest.ts";
export type {
  AppShellProps,
  BreadcrumbItem,
  BreadcrumbProps,
  CatalogueTone,
  ChartPartStyles,
  ChartInteractionPartStyles,
  ChartPoint,
  ChartProps,
  CommandPaletteItem,
  CommandPalettePartStyles,
  CommandPaletteProps,
  ButtonPartStyles,
  ButtonProps,
  ComposerPartStyles,
  BoxProps,
  ColumnProps,
  CenteredStageProps,
  AlertPartStyles,
  AlertProps,
  ConfirmDialogProps,
  ConfirmDialogAction,
  ConfirmDialogSeverity,
  EditorProps,
  DialogPartStyles,
  FeedbackPartStyles,
  FocusableProps,
  FormFieldProps,
  FormFieldPartStyles,
  FormProps,
  InputProps,
  InputPartStyles,
  InspectorItem,
  InspectorProps,
  InspectorSection,
  InspectorSensitiveValuePolicy,
  InspectorValue,
  ListItem,
  ListPartStyles,
  LayoutPartStyles,
  ListProps,
  NavbarProps,
  OverlayProps,
  PanelProps,
  CardProps,
  CardRadius,
  CardElevation,
  ButtonVariant,
  PopoverProps,
  PopoverPartStyles,
  PopoverRole,
  RowProps,
  SpacerProps,
  SidebarProps,
  StackProps,
  StatusBarItem,
  StatusBarRegion,
  StatusBarPartStyles,
  StatusBarProps,
  TabItem,
  TabsPartStyles,
  TableCell,
  TableColumn,
  TableColumnAlign,
  TableColumnSticky,
  TableColumnWidth,
  TablePartStyles,
  TableProps,
  TableRichCell,
  TableRow,
  TabsProps,
  TextProps,
  TreeItem,
  TreePartStyles,
  TreeProps,
  ToastPartStyles,
  ToastProps,
  ToastStackPartStyles,
  ToastStackProps,
  SwitchPartStyles,
  SwitchProps,
  SliderPartStyles,
  SliderProps,
  GridItemSpec,
  GridPlacement,
  GridPartStyles,
  GridProps,
  GridTrack,
  FeedbackTone,
  SecretInputProps,
  SecretInputRevealMode,
  UIPartStyle,
  UIPartStyles,
} from "./components.ts";
export * from "./catalogue-phase2.ts";
export {
  createExtensionScope,
  MAX_EXTENSION_CHILDREN,
  MAX_EXTENSION_ELEMENTS,
  MAX_EXTENSION_DEPTH,
  MAX_EXTENSION_LABEL_LENGTH,
  MAX_EXTENSION_SLOTS,
  MAX_EXTENSION_TEXT_LENGTH,
  MAX_EXTENSION_WIDTH,
} from "./extension-slots.ts";
export type {
  CustomCellRenderer,
  ExtensionRegistrationOptions,
  ExtensionRenderContext,
  ExtensionScope,
  ExtensionScopeOptions,
  ExtensionSlot,
  ExtensionSlotKind,
  ExtensionSlotProps,
  RichRunRenderer,
} from "./extension-slots.ts";
export { MAX_TOAST_STACK_ITEMS } from "./toast-stack.ts";
export type { ToastQueueItem, ToastQueueTone } from "@sytui/controllers";
export type { CheckboxPartStyles, CheckboxProps } from "./checkbox.ts";
export type { AvatarPartStyles, AvatarProps, AvatarShape, AvatarStatus } from "./avatar.ts";
export {
  DEFAULT_ASCII_HEADING_FONT,
  MAX_ASCII_HEADING_TEXT_LENGTH,
  MIN_ASCII_HEADING_COLUMNS,
} from "./ascii-heading.ts";
export type { AsciiHeadingFont, AsciiHeadingProps } from "./ascii-heading.ts";
export {
  DEFAULT_QR_CODE_ERROR_CORRECTION,
  DEFAULT_QR_CODE_FALLBACK,
  DEFAULT_QR_CODE_QUIET_ZONE,
  DEFAULT_QR_CODE_SCALE,
  MAX_QR_CODE_QUIET_ZONE,
  MAX_QR_CODE_SCALE,
  MAX_QR_CODE_SIZE,
  MAX_QR_CODE_VERSION,
  MIN_QR_CODE_SIZE,
  MIN_QR_CODE_QUIET_ZONE,
  encodeQRCode,
  renderQRCodeMatrix,
} from "./qr-code.ts";
export type { QRCodeErrorCorrectionLevel, QRCodeMatrix, QRCodeProps } from "./qr-code.ts";
export * from "./media.ts";
export * from "./canvas.ts";
export * from "./icon.ts";
export type { RadioProps } from "./controls.ts";
export { normalizeSliderValue } from "./slider.ts";
export { MAX_GRID_DIMENSION, MAX_GRID_ITEMS, MAX_GRID_TRACKS } from "./grid.ts";
export type { RadioGroupItem, RadioGroupPartStyles, RadioGroupProps } from "./radio-group.ts";
export * from "./rich-text.ts";
export * from "./rich-text-blocks.ts";
export * from "./rich-text-block-model.ts";
export * from "./catalogue/sparkline.ts";
export * from "./catalogue/chart-model.ts";
export * from "./catalogue/chart-axes.ts";
export * from "./catalogue/chart-renderer.ts";
export * from "./catalogue/chart-interaction.ts";
export {
  chartCanvas,
  type ChartCanvas,
  type ChartCanvasOptions,
} from "./catalogue/chart-canvas.ts";
export {
  commandPaletteItemsFromInspection,
  filterCommandPaletteItems,
  MAX_COMMAND_PALETTE_CONFLICTS,
  MAX_COMMAND_PALETTE_ROUTES,
} from "./catalogue/palette.ts";
export type { CommandPaletteInspection } from "./catalogue/palette.ts";
export type { SegmentedControlItem, SegmentedControlProps } from "./segmented-control.ts";
export type { SelectItem, SelectOption, SelectPartStyles, SelectProps } from "./select.ts";
export * from "./transcript-model.ts";
export type {
  CatalogueComponent,
  ComboboxPartStyles,
  ComboboxProps,
  ContextMenuProps,
  MenuItem,
  MenuPartStyles,
  MenuProps,
} from "./component-types.ts";
export type { TreeItemState } from "./catalogue/tree.ts";
export {
  DEFAULT_DATA_GRID_MATERIALIZED_ROWS,
  MAX_DATA_GRID_COLUMNS,
  MAX_DATA_GRID_MATERIALIZED_ROWS,
} from "./data-grid.ts";
export type * from "./data-grid.ts";
export {
  DEFAULT_DIFF_MAX_LINES,
  MAX_DIFF_LABEL_LENGTH,
  MAX_DIFF_LINE_LENGTH,
  MAX_DIFF_LINES,
  MAX_DIFF_MATERIALIZED,
  MAX_DIFF_INTRA_LINE_GRAPHEMES,
  MAX_DIFF_INTRA_LINE_WORK,
  MAX_DIFF_SPANS_PER_LINE,
  MAX_DIFF_SEMANTIC_PREVIEW_LENGTH,
  MAX_DIFF_SOURCE_LENGTH,
} from "./diff.ts";
export type {
  DiffLine,
  DiffLineInput,
  DiffLineKind,
  DiffProps,
  DiffSource,
  DiffSpan,
  DiffSpanKind,
} from "./diff.ts";
export type {
  VirtualizedListModel,
  VirtualizedListOptions,
  VirtualizedListRenderContext,
  VirtualizedListRenderItem,
} from "./virtualized-list.ts";
export { createScrollBarModel, MAX_SCROLLBAR_TRACK } from "./scroll-area.ts";
export type {
  ScrollBarPointerState,
  ScrollAreaProps,
  ScrollBarGeometry,
  ScrollBarModel,
  ScrollBarOptions,
  ScrollBarVisibility,
} from "./scroll-area.ts";
export { createScrollBarGeometry, createScrollBarPointerState } from "./scroll-area.ts";
export type { ScrollBarOrientation, ScrollBarPartStyles, ScrollBarProps } from "./scrollbar.ts";
export {
  DEFAULT_SPLIT_PANE_BREAKPOINT,
  DEFAULT_SPLIT_PANE_COLUMNS,
  MAX_SPLIT_PANE_DIMENSION,
} from "./split-pane.ts";
export type { SplitPaneOrientation, SplitPanePartStyles, SplitPaneProps } from "./split-pane.ts";
export type {
  ResolvedVirtualizedListSelection,
  VirtualizedListController,
  VirtualizedListKey,
  VirtualizedListPartStyles,
  VirtualizedListSelectionState,
} from "./virtualized-list-selection.ts";
export {
  DEFAULT_RESIZABLE_REGION_COLUMNS,
  DEFAULT_RESIZABLE_REGION_ROWS,
  MAX_RESIZABLE_REGION_DIMENSION,
  MAX_RESIZABLE_REGION_LABEL_LENGTH,
} from "./resizable-region.ts";
export type {
  ResizableRegionAxis,
  ResizableRegionCorner,
  ResizableRegionEdge,
  ResizableRegionOrientation,
  ResizableRegionPartStyles,
  ResizableRegionProps,
} from "./resizable-region.ts";
export { EmptyState, FailureState, LoadingState, StatusState } from "./states.ts";
export type {
  EmptyStateProps,
  FailureStateProps,
  LoadingStateProps,
  StatusStateKind,
  StatusStateProps,
  StatusStatePartStyles,
} from "./states.ts";
export { KeyboardLegend } from "./legend.ts";
export type {
  KeyboardLegendInspection,
  KeyboardLegendItem,
  KeyboardLegendProps,
} from "./legend.ts";
export * from "./code-block.ts";
export {
  Markdown,
  createMarkdownRenderedRowWindow,
  markdownBlockContentRows,
  markdownBlockRowRanges,
  markdownBlockSlices,
  markdownRenderedRowWindow,
  renderMarkdownRowWindow,
} from "./markdown.ts";
export {
  DEFAULT_MARKDOWN_RENDERED_ROWS,
  MAX_MARKDOWN_BLOCKS,
  MAX_MARKDOWN_INLINE_NODES,
  MAX_MARKDOWN_LABEL_LENGTH,
  MAX_MARKDOWN_SOURCE_LENGTH,
  MAX_MARKDOWN_RENDERED_ROWS,
  MARKDOWN_TRUNCATION_MARKER,
} from "./markdown.ts";
export { MarkdownController } from "./markdown.ts";
export type {
  MarkdownBlock,
  MarkdownControllerMetrics,
  MarkdownControllerSnapshot,
  MarkdownRenderedBlockRange,
  MarkdownRenderedBlockSlice,
  MarkdownRenderedRowRange,
  MarkdownRenderedRowWindow,
  MarkdownRenderedRowWindowOptions,
  MarkdownHighlighter,
  MarkdownPartStyles,
  MarkdownProps,
  MarkdownTheme,
  MarkdownThemeSlotName,
  MarkdownThemeSlot,
} from "./markdown.ts";
export { Composer } from "./composer.ts";
export type {
  ComposerProps,
  ComposerStatus,
  ComposerTool,
  ComposerToolState,
  ComposerToolStatus,
} from "./composer.ts";
export { Transcript, TRANSCRIPT_TRUNCATION_MARKER } from "./transcript.ts";
export type {
  TranscriptEntry,
  TranscriptEntryKind,
  TranscriptKey,
  TranscriptProps,
  TranscriptRole,
  TranscriptStatus,
} from "./transcript.ts";
export * from "./log-viewer.ts";
export * from "./log-viewer-model.ts";
export * from "./progress.ts";
export * from "./gauge.ts";
export * from "./prompt-tools.ts";
export * from "./theme-picker.ts";
export * from "./which-key.ts";
export * from "./tooltip.ts";
export * from "./keymap.ts";
export * from "./key-hint.ts";
export * from "./process-view.ts";
export * from "./terminal-surface.ts";
export * from "./terminal-surface-controller.ts";
export * from "./terminal-surface-types.ts";

export type { DrawerProps, SheetMotion, SheetProps, SheetSide } from "./drawer.ts";
export { ResponsiveShell } from "./responsive-shell.ts";
export type {
  ResponsiveColumns,
  ResponsiveMode,
  ResponsiveNarrowMode,
  ResponsiveShellProps,
} from "./responsive-shell.ts";

export { boundedColumns, responsiveMode } from "./catalogue/shell-policy.ts";
export { responsiveConditions, withResponsiveColumns, withResponsiveStyle } from "./responsive.ts";
export type { ResponsiveCondition } from "./responsive.ts";
