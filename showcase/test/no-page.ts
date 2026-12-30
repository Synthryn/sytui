/** A part without a page of its own, shown by the samples of the page `on`. */
interface Shown {
  readonly on: string;
}
/** An export that draws nothing a page could show, and why. */
interface Unseen {
  readonly why: string;
}

export const NO_PAGE: Readonly<Record<string, Shown | Unseen>> = {
  BarTrack: { on: "progress-bar" },
  CalendarCell: { on: "calendar" },
  CalendarGrid: { on: "calendar" },
  CalendarGridBody: { on: "calendar" },
  CalendarGridHeader: { on: "calendar" },
  CalendarHeaderCell: { on: "calendar" },
  CardContent: { on: "card" },
  CardDescription: { on: "card" },
  CardFooter: { on: "card" },
  CardHeader: { on: "card" },
  CardTitle: { on: "card" },
  ColumnResizer: { on: "table" },
  ColorSwatchPickerItem: { on: "color-swatch-picker" },
  ColorThumb: { on: "color-area" },
  DialogDescription: { on: "dialog" },
  DialogFooter: { on: "dialog" },
  DialogHeader: { on: "dialog" },
  Header: { on: "list-box" },
  EmptyStateAction: { on: "empty-state" },
  EmptyStateDescription: { on: "empty-state" },
  EmptyStateIcon: { on: "empty-state" },
  EmptyStateTitle: { on: "empty-state" },
  NoticeDescription: { on: "notice" },
  NoticeTitle: { on: "notice" },
  ResizablePanel: { on: "resizable-panel-group" },
  SidebarContent: { on: "sidebar" },
  SidebarFooter: { on: "sidebar" },
  SidebarGroup: { on: "sidebar" },
  SidebarGroupLabel: { on: "sidebar" },
  SidebarHeader: { on: "sidebar" },
  SidebarInset: { on: "sidebar" },
  SidebarProvider: { on: "sidebar" },
  SidebarSeparator: { on: "sidebar" },
  ListLayout: { on: "list-box" },
  OverlayArrow: { on: "popover" },
  SliderOutput: { on: "color-slider" },
  SliderThumb: { on: "slider" },
  SliderTrack: { on: "slider" },
  TableLayout: { on: "table" },
  ToastContent: { on: "toast" },
  ToastQueue: { on: "toast" },
  Virtualizer: { on: "list-box" },
  Collection: { why: "Nests a list of items inside a TreeItem or a section; it draws nothing." },
  FocusScope: { why: "Keeps or restores focus around its children; it draws nothing." },
  MarkdownStream: { why: "Splits streamed Markdown into blocks for the Markdown component." },
  Provider: { why: "Hands context values to the parts below it; it draws nothing." },
  Scrollback: {
    why: "Writes above the footer of an inline app; the showcase takes the whole screen.",
  },
  SytuiAppError: { why: "The error an app fails with, not a component." },
  TerminalSurfaceController: { why: "Drives a TerminalSurface from a child process." },
  ThemeProvider: { why: "Sets the theme tokens; the showcase's theme menu is its use." },
  VirtualRows: { why: "The windowing that Virtualizer and the collections are built from." },
};
