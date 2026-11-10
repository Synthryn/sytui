import { assertReactCompatibility } from "./compatibility.ts";
import * as React from "react";

assertReactCompatibility();

export { createRoot, ReactAdapterError } from "./root.ts";
export {
  useAction,
  useApp,
  useCapabilities,
  useClipboard,
  useFocusRequest,
  useRenderContext,
} from "./root-context.ts";
export type { AppControls, AppServices } from "./root-context.ts";
export type * from "./app-controls.ts";
export type {
  ReactAdapterErrorCode,
  ReactCommittedFrame,
  ReactRoot,
  ReactRootListener,
  ReactRootOptions,
  ReactRootCommittedObserver,
  ReactRootSnapshot,
  ReactRootStatus,
} from "./root.ts";
export type { ReactPrimitiveHandle, ReactPrimitiveType } from "./renderer.ts";
export { createDirectRoot } from "./direct/reconciler.ts";
export { createBridgeMounter } from "./bridge/mounter.ts";
export { planBridgeOverlays } from "./bridge/overlay.ts";
export type { BridgeOverlay } from "./bridge/overlay.ts";
export type {
  BridgeLower,
  BridgeLowerRequest,
  BridgeLowering,
  BridgeMounterOptions,
} from "./bridge/mounter.ts";
export type { BridgeMountContext, BridgeMountResult, BridgeMounter } from "./bridge/contract.ts";
export { createLegacyUsage } from "./legacy-usage.ts";
export type { DirectRoot, DirectRootOptions, NativeStyleProblem } from "./direct/reconciler.ts";
export type { ComponentTiming } from "./direct/fiber-timings.ts";
export type { DirectStyleEvidence } from "./direct/style-evidence.ts";
export {
  bindInstanceFocus,
  focusHostOf,
  instanceOfHandle,
  latestFocusHost,
  publicInstanceOf,
} from "./direct/public-instance.ts";
export type {
  DirectFocusHost,
  DirectKeyObservation,
  DirectPointerObservation,
  DirectFocusTarget,
  DirectHandle,
  DirectLayoutEvent,
  DirectRect,
  DirectScrollInfo,
} from "./direct/public-instance.ts";
export { UnsupportedClassError, createClassPolicy } from "./direct/classes.ts";
export type {
  ProgramCompileResult,
  ProgramCompiler,
  ProgramIdentity,
  ClassPolicyOptions,
} from "./direct/classes.ts";
export type {
  ClassContext,
  ClassFlush,
  ClassPolicy,
  DirectCommit,
  DirectCommitSource,
  DirectInstance,
  DirectKind,
  InteractionDelta,
  InteractionGraph,
  LegacyUsage,
  LegacyUsageSnapshot,
  NodeAllocator,
  TransactionAllocator,
} from "./direct/contract.ts";
export type { JSX } from "./jsx-runtime.ts";
export type { ReactIntrinsicProps } from "./jsx-runtime.ts";
export type { UIActionContext, UIActionHandler } from "@sytui/jsx";
export {
  DataGrid,
  VirtualizedList,
  type DataGridProps,
  type DataGridCellRenderer,
  type DataGridColumnDefinition,
  type VirtualizedListProps,
} from "./catalogue-virtual.ts";
export {
  Box,
  Breadcrumb,
  Button,
  Checkbox,
  Column,
  Composer,
  DocumentEditor,
  Editor,
  EmptyState,
  FailureState,
  Focusable,
  Form,
  FormField,
  Input,
  LoadingState,
  Panel,
  Card,
  Radio,
  Row,
  SecretInput,
  Sidebar,
  Slider,
  Spacer,
  Spinner,
  Stack,
  StatusState,
  Switch,
  Text,
  ThemePreview,
  type ReactCatalogueComponent,
  type ReactCatalogueProps,
} from "./catalogue.ts";
export {
  AppShell,
  CenteredStage,
  Grid,
  Navbar,
  ResponsiveShell,
  type AppShellProps,
  type GridItem,
  type GridProps,
  type ResponsiveShellProps,
} from "./catalogue-layout.ts";
export {
  AgentStream,
  ApprovalQueue,
  Avatar,
  Canvas,
  Chart,
  CompactActions,
  Icon,
  Image,
  Inspector,
  LogViewer,
  ProcessView,
  PromptCompletion,
  PromptHistory,
  PromptTools,
  QuestionQueue,
  Sparkline,
  StructuredToolParts,
  TerminalSurface,
  ThemePicker,
  Transcript,
  type AvatarProps,
} from "./catalogue-surfaces.ts";
export {
  Alert,
  AsciiHeading,
  Badge,
  CodeBlock,
  Diff,
  Divider,
  Gauge,
  KeyHint,
  KeyboardLegend,
  Markdown,
  Meter,
  Progress,
  QRCode,
  RichText,
  RichTextBlocks,
  StatusBar,
  type BadgeProps,
  type StatusBarProps,
} from "./catalogue-viewport.ts";
export {
  Dialog,
  ConfirmDialog,
  Drawer,
  Sheet,
  Overlay,
  Popover,
  Tooltip,
  Toast,
  ToastStack,
  ScrollArea,
  ScrollBar,
  ScrollBarCorner,
  SplitPane,
  ResizableRegion,
  type DialogProps,
  type DrawerProps,
  type SheetProps,
  type SplitPaneProps,
  type ResizableRegionProps,
} from "./catalogue-overlays-scroll.ts";
export {
  Accordion,
  Combobox,
  CommandPalette,
  ContextMenu,
  DataGridColumnHeader,
  Keymap,
  List,
  Menu,
  Pagination,
  RadioGroup,
  SegmentedControl,
  Select,
  Table,
  Tabs,
  Tree,
  WhichKey,
  type AccordionItem,
  type AccordionProps,
  type CollectionSelectionHandler,
  type ComboboxProps,
  type CommandPaletteProps,
  type ContextMenuProps,
  type ListProps,
  type MenuItem,
  type MenuProps,
  type RadioGroupProps,
  type SegmentedControlProps,
  type SelectItem,
  type SelectProps,
  type TabItem,
  type TableCell,
  type TableProps,
  type TableRichCell,
  type TableRow,
  type TabsProps,
  type TreeItem,
  type TreeProps,
} from "./catalogue-collections.ts";
export * from "./kit/index.ts";
export const useSyncExternalStore: typeof React.useSyncExternalStore = React.useSyncExternalStore;
