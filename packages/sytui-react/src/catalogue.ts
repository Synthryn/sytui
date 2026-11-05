import * as React from "react";
import type { Key, ReactElement, ReactNode } from "react";
import * as Native from "@sytui/ui";
import type { UIActionHandler, UICommonProps, UIElement } from "@sytui/jsx";
import { catalogueText } from "./catalogue-text.ts";

/** Native declarations remain the only source of component prop shapes. */
export type ReactCatalogueProps<Props extends object> = Props extends unknown
  ? Omit<Props, "children"> & {
      readonly children?: "children" extends keyof Props ? ReactNode : never;
      readonly key?: Key;
      readonly onAction?: UIActionHandler;
    }
  : never;

type PropKeys<Props> = Props extends unknown ? keyof Props : never;

export type ReactCatalogueComponent<Props extends object> = <
  Input extends ReactCatalogueProps<Props> & {
    readonly [Name in Exclude<keyof Input, PropKeys<ReactCatalogueProps<Props>>>]: never;
  },
>(
  props: Input,
) => ReactElement;

/** Erase only the registry transport type; public bindings retain native props. */
export function nativeBinding<Props extends object>(
  factory: (props: Props) => UIElement,
): (props: UICommonProps & Partial<Props>) => UIElement {
  return (props) => factory(props as Props);
}

export const catalogueBindings = {
  Alert: nativeBinding<Native.AlertProps>(Native.Alert),
  AsciiHeading: nativeBinding<Native.AsciiHeadingProps>(Native.AsciiHeading),
  Badge: nativeBinding<Native.BadgeProps>(Native.Badge),
  CodeBlock: nativeBinding<Native.CodeBlockProps>(Native.CodeBlock),
  Diff: nativeBinding<Native.DiffProps>(Native.Diff),
  Divider: nativeBinding<Native.DividerProps>(Native.Divider),
  Gauge: nativeBinding<Native.GaugeProps>(Native.Gauge),
  KeyHint: nativeBinding<Native.KeyHintProps>(Native.KeyHint),
  KeyboardLegend: nativeBinding<Native.KeyboardLegendProps>(Native.KeyboardLegend),
  Markdown: nativeBinding<Native.MarkdownProps>(Native.Markdown),
  Meter: nativeBinding<Native.MeterProps>(Native.Meter),
  Progress: nativeBinding<Native.ProgressProps>(Native.Progress),
  QRCode: nativeBinding<Native.QRCodeProps>(Native.QRCode),
  RichText: nativeBinding<Native.RichTextProps>(Native.RichText),
  RichTextBlocks: nativeBinding<Native.RichTextBlocksProps>(Native.RichTextBlocks),
  StatusBar: nativeBinding<Native.StatusBarProps>(Native.StatusBar),
  AppShell: Native.AppShell,
  Box: Native.Box,
  Breadcrumb: nativeBinding<Native.BreadcrumbProps>(Native.Breadcrumb),
  Button: Native.Button,
  Checkbox: nativeBinding<Native.CheckboxProps>(Native.Checkbox),
  CenteredStage: Native.CenteredStage,
  Column: Native.Column,
  Composer: nativeBinding<Native.ComposerProps>(Native.Composer),
  DocumentEditor: nativeBinding<Native.DocumentEditorViewProps>(Native.DocumentEditor),
  Editor: nativeBinding<Native.EditorProps>(Native.Editor),
  EmptyState: Native.EmptyState,
  FailureState: Native.FailureState,
  Focusable: Native.Focusable,
  Form: nativeBinding<Native.FormProps>(Native.Form),
  FormField: nativeBinding<Native.FormFieldProps>(Native.FormField),
  Input: nativeBinding<Native.InputProps>(Native.Input),
  LoadingState: Native.LoadingState,
  Grid: Native.Grid,
  Navbar: Native.Navbar,
  Panel: Native.Panel,
  Card: Native.Card,
  Radio: nativeBinding<Native.RadioProps>(Native.Radio),
  Row: Native.Row,
  SecretInput: nativeBinding<Native.SecretInputProps>(Native.SecretInput),
  ResponsiveShell: nativeBinding<Native.ResponsiveShellProps>(Native.ResponsiveShell),
  Sidebar: Native.Sidebar,
  Slider: nativeBinding<Native.SliderProps>(Native.Slider),
  Spacer: ({ children: _children, ...props }: UICommonProps): UIElement => Native.Spacer(props),
  Spinner: Native.Spinner,
  Stack: Native.Stack,
  StatusState: nativeBinding<Native.StatusStateProps>(Native.StatusState),
  Switch: nativeBinding<Native.SwitchProps>(Native.Switch),
  Text: catalogueText,
  ThemePreview: nativeBinding<Native.ThemePreviewProps>(Native.ThemePreview),
  AgentStream: nativeBinding<Native.AgentStreamProps>(Native.AgentStream),
  ApprovalQueue: nativeBinding<Native.ApprovalQueueProps>(Native.ApprovalQueue),
  Avatar: nativeBinding<Native.AvatarProps>(Native.Avatar),
  Canvas: nativeBinding<Native.CanvasProps>(Native.Canvas),
  Chart: nativeBinding<Native.ChartProps>(Native.Chart),
  CompactActions: nativeBinding<Native.CompactActionsProps>(Native.CompactActions),
  Icon: nativeBinding<Native.IconProps>(Native.Icon),
  Image: nativeBinding<Native.ImageProps>(Native.Image),
  Inspector: nativeBinding<Native.InspectorProps>(Native.Inspector),
  LogViewer: nativeBinding<Native.LogViewerProps>(Native.LogViewer),
  ProcessView: nativeBinding<Native.ProcessViewProps>(Native.ProcessView),
  PromptCompletion: nativeBinding<Native.PromptCompletionProps>(Native.PromptCompletion),
  PromptHistory: nativeBinding<Native.PromptHistoryProps>(Native.PromptHistory),
  PromptTools: nativeBinding<Native.PromptToolsProps>(Native.PromptTools),
  QuestionQueue: nativeBinding<Native.QuestionQueueProps>(Native.QuestionQueue),
  Sparkline: nativeBinding<Native.SparklineProps>(Native.Sparkline),
  StructuredToolParts: nativeBinding<Native.StructuredToolPartsProps>(Native.StructuredToolParts),
  TerminalSurface: nativeBinding<Native.TerminalSurfaceProps>(Native.TerminalSurface),
  ThemePicker: nativeBinding<Native.ThemePickerProps>(Native.ThemePicker),
  Transcript: nativeBinding<Native.TranscriptProps>(Native.Transcript),
  Dialog: nativeBinding<Native.DialogProps>(Native.Dialog),
  ConfirmDialog: nativeBinding<Native.ConfirmDialogProps>(Native.ConfirmDialog),
  Drawer: nativeBinding<Native.DrawerProps>(Native.Drawer),
  Sheet: nativeBinding<Native.SheetProps>(Native.Sheet),
  Overlay: Native.Overlay,
  Popover: nativeBinding<Native.PopoverProps>(Native.Popover),
  Tooltip: nativeBinding<Native.TooltipProps>(Native.Tooltip),
  Toast: nativeBinding<Native.ToastProps>(Native.Toast),
  ToastStack: nativeBinding<Native.ToastStackProps>(Native.ToastStack),
  ScrollArea: nativeBinding<Native.ScrollAreaProps>(Native.ScrollArea),
  ScrollBar: nativeBinding<Native.ScrollBarProps>(Native.ScrollBar),
  ScrollBarCorner: Native.ScrollBarCorner,
  SplitPane: nativeBinding<Native.SplitPaneProps>(Native.SplitPane),
  ResizableRegion: nativeBinding<Native.ResizableRegionProps>(Native.ResizableRegion),
  Accordion: nativeBinding<Native.AccordionProps>(Native.Accordion),
  Combobox: nativeBinding<Native.ComboboxProps>(Native.Combobox),
  CommandPalette: nativeBinding<Native.CommandPaletteProps>(Native.CommandPalette),
  ContextMenu: nativeBinding<Native.ContextMenuProps>(Native.ContextMenu),
  DataGridColumnHeader: nativeBinding<Native.DataGridColumnHeaderProps>(
    Native.DataGridColumnHeader,
  ),
  Keymap: nativeBinding<Native.KeymapProps>(Native.Keymap),
  List: nativeBinding<Native.ListProps>(Native.List),
  Menu: nativeBinding<Native.MenuProps>(Native.Menu),
  Pagination: nativeBinding<Native.PaginationProps>(Native.Pagination),
  RadioGroup: nativeBinding<Native.RadioGroupProps>(Native.RadioGroup),
  SegmentedControl: nativeBinding<Native.SegmentedControlProps>(Native.SegmentedControl),
  Select: nativeBinding<Native.SelectProps>(Native.Select),
  Table: nativeBinding<Native.TableProps>(Native.Table),
  Tabs: nativeBinding<Native.TabsProps>(Native.Tabs),
  Tree: nativeBinding<Native.TreeProps>(Native.Tree),
  WhichKey: nativeBinding<Native.WhichKeyProps>(Native.WhichKey),
  DataGrid: nativeBinding<Native.DataGridProps>(Native.DataGrid),
  VirtualizedList: nativeBinding<Native.VirtualizedListOptions<unknown>>(Native.VirtualizedList),
} satisfies Readonly<Record<string, (props: UICommonProps) => UIElement>>;

export type CatalogueBindingName = keyof typeof catalogueBindings;
export const CATALOGUE_HOST = "sytui-catalogue";
export const CATALOGUE_SLOT = "sytui-catalogue-slot";

export function bind<Props extends object>(
  componentName: CatalogueBindingName,
  slots: readonly (keyof ReactCatalogueProps<Props> & string)[] = [],
  referenceProps: readonly (keyof ReactCatalogueProps<Props> & string)[] = [],
): ReactCatalogueComponent<Props> {
  return (props: ReactCatalogueProps<Props>): ReactElement => {
    const { children, onAction, ...rest } = props;
    const componentProps = Object.fromEntries(
      Object.entries(rest).filter(
        ([key]) =>
          !slots.includes(key as keyof ReactCatalogueProps<Props> & string) &&
          !referenceProps.includes(key as keyof ReactCatalogueProps<Props> & string),
      ),
    );
    const controller = "controller" in rest ? rest.controller : undefined;
    const references = Object.fromEntries(
      Object.entries(rest).filter(([name]) =>
        referenceProps.includes(name as keyof ReactCatalogueProps<Props> & string),
      ),
    );
    // Children travel as a prop: varargs would re-validate keys on arrays the
    // app already built, and Children.toArray keys the unkeyed ones.
    return React.createElement(CATALOGUE_HOST, {
      componentName,
      componentProps,
      controller,
      references,
      onAction,
      children: [
        ...React.Children.toArray(children),
        ...slots
          .filter((name) => props[name] !== undefined)
          .map((name) =>
            React.createElement(
              CATALOGUE_SLOT,
              { key: name, slotName: name },
              props[name] as ReactNode,
            ),
          ),
      ],
    });
  };
}

export const Box = bind<Native.BoxProps>("Box");
export const Breadcrumb = bind<Native.BreadcrumbProps>("Breadcrumb");
export const Button = bind<Native.ButtonProps>("Button");
export const Checkbox = bind<Native.CheckboxProps>("Checkbox");
export const Column = bind<Native.ColumnProps>("Column");
export const Composer = bind<
  Omit<Native.ComposerProps, "attachments"> & {
    readonly attachments?: ReactNode;
  }
>("Composer", ["attachments"]);
export const DocumentEditor = bind<Native.DocumentEditorViewProps>("DocumentEditor");
export const Editor = bind<Native.EditorProps>("Editor");
export const EmptyState = bind<Native.EmptyStateProps>("EmptyState");
export const FailureState = bind<Native.FailureStateProps>("FailureState");
export const Focusable = bind<Native.FocusableProps>("Focusable");
export const Form = bind<
  Omit<Native.FormProps, "submit"> & {
    readonly submit?: ReactNode;
  }
>("Form", ["submit"]);
export const FormField = bind<Native.FormFieldProps>("FormField");
export const Input = bind<Native.InputProps>("Input");
export const LoadingState = bind<Native.LoadingStateProps>("LoadingState");
export const Panel = bind<Native.PanelProps>("Panel");
export const Card = bind<Native.CardProps>("Card");
export const Radio = bind<Native.RadioProps>("Radio");
export const Row = bind<Native.RowProps>("Row");
export const SecretInput = bind<Native.SecretInputProps>("SecretInput");
export const Sidebar = bind<Native.SidebarProps>("Sidebar");
export const Slider = bind<Native.SliderProps>("Slider");
export const Spacer = bind<Native.SpacerProps>("Spacer");
export const Spinner = bind<Native.SpinnerProps>("Spinner");
export const Stack = bind<Native.StackProps>("Stack");
export const StatusState = bind<Native.StatusStateProps>("StatusState");
export const Switch = bind<Native.SwitchProps>("Switch");
export const Text = bind<Native.TextProps>("Text");
export const ThemePreview = bind<Native.ThemePreviewProps>("ThemePreview");
