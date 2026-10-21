import { assertReactCompatibility } from "./compatibility.ts";
import * as React from "react";

assertReactCompatibility();

export { createRoot, ReactAdapterError } from "./root.ts";
export type {
  ReactAdapterErrorCode,
  ReactAppSource,
  ReactRoot,
  ReactRootListener,
  ReactRootOptions,
  ReactRootSnapshot,
  ReactRootStatus,
} from "./root.ts";
export type { ReactPrimitiveHandle, ReactPrimitiveType } from "./renderer.ts";
export type { JSX } from "./jsx-runtime.ts";
export type { ReactIntrinsicProps } from "./jsx-runtime.ts";
export type { UIActionContext, UIActionHandler } from "@sytui/jsx";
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
  Chart,
  CompactActions,
  Image,
  Inspector,
  LogViewer,
  Media,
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
export const useSyncExternalStore: typeof React.useSyncExternalStore = React.useSyncExternalStore;
