import { type ShowcaseControllers, type ShowcaseState } from "./index.ts";
import { cx, type SytuiInputAttachment, type UIElement } from "sytui";
import {
  Alert,
  Button,
  Box,
  Chart,
  Checkbox,
  Combobox,
  CommandPalette,
  Composer,
  ConfirmDialog,
  ContextMenu,
  Column,
  CodeBlock,
  Diff,
  Dialog,
  Drawer,
  Editor,
  EmptyState,
  FailureState,
  Focusable,
  Form,
  FormField,
  Input,
  Inspector,
  LoadingState,
  LogViewer,
  Markdown,
  Menu,
  Panel,
  Popover,
  Progress,
  Radio,
  RichText,
  Row,
  ResponsiveShell,
  ScrollArea,
  SegmentedControl,
  Select,
  SplitPane,
  StatusState,
  Stack,
  Switch,
  Table,
  Text,
  Toast,
  Transcript,
  VirtualizedList,
  type ChartPoint,
  type InspectorSection,
  type LogViewerEntry,
  type TableColumn,
  type TableRow,
} from "sytui/ui";

const RICH_STYLE = Object.freeze({
  paint: Object.freeze({
    background: "#0f172a",
    border: "#475569",
    radius: 2,
    gradient: Object.freeze({
      stops: Object.freeze([
        Object.freeze({ position: 0, color: "#4338ca" }),
        Object.freeze({ position: 5_000, color: "#7c3aed" }),
        Object.freeze({ position: 10_000, color: "#0ea5e9" }),
      ]),
    }),
    shadow: Object.freeze({
      offset: Object.freeze({ x: 0, y: 1 }),
      blurRadius: 2,
      spread: 0,
      color: "#020617",
    }),
  }),
});

const CELL_STYLE = Object.freeze({
  paint: Object.freeze({
    background: "#172554",
    border: "#60a5fa",
    radius: 1,
    shadow: Object.freeze({
      offset: Object.freeze({ x: 1, y: 0 }),
      blurRadius: 0,
      spread: 0,
      color: "#1e3a8a",
    }),
  }),
});

const CHART_POINTS: readonly ChartPoint[] = Object.freeze([
  Object.freeze({ id: "latency", label: "latency", value: 24, description: "milliseconds" }),
  Object.freeze({ id: "throughput", label: "throughput", value: 72, description: "events/sec" }),
  Object.freeze({ id: "coverage", label: "coverage", value: 91, description: "percent" }),
]);
const LOG_ENTRIES: readonly LogViewerEntry[] = Object.freeze([
  Object.freeze({ id: "log-1", timestamp: "12:04:01", level: "info", message: "frame committed" }),
  Object.freeze({ id: "log-2", timestamp: "12:04:02", level: "warn", message: "narrow viewport" }),
  Object.freeze({ id: "log-3", timestamp: "12:04:03", level: "error", message: "retry scheduled" }),
]);
const INSPECTOR_SECTIONS: readonly InspectorSection[] = Object.freeze([
  Object.freeze({
    id: "limits",
    label: "limits",
    description: "bounded runtime budgets",
    items: Object.freeze([
      Object.freeze({ id: "nodes", label: "scene nodes", value: 4096 }),
      Object.freeze({ id: "depth", label: "scene depth", value: 256 }),
    ]),
  }),
]);
export function renderControlPanels(
  state: ShowcaseState,
  controllers: ShowcaseControllers,
  displayNameRef: SytuiInputAttachment,
  columns: number,
): UIElement {
  const stacked = columns < 120;
  return Stack({
    label: "control surfaces",
    direction: stacked ? "column" : "row",
    gap: 1,
    className: stacked ? "col gap-1" : "row gap-1",
    children: [
      renderFormControls(state, controllers, displayNameRef, columns),
      renderEditorControls(state, controllers, columns),
    ],
  });
}

export function renderThemePanel(columns: number): UIElement {
  const narrow = columns < 40;
  return Panel({
    label: "theme modes",
    className: cx("row", "gap-1", "p-1", "bg-surface", "border-border"),
    children: [
      Text({ text: "themes", className: "fg-heading bold" }),
      Text({
        text: narrow ? "dark/light/none" : "dark · light · no-color",
        className: "fg-accent",
      }),
      Text({
        text: narrow ? "color cues on" : "NO_COLOR keeps focus and selection cues",
        className: "fg-muted",
      }),
    ],
  });
}

/** A migration-shaped composition: utility classes stay readable beside CSS paint overrides. */
export function renderRichStyleComposition(state: ShowcaseState, columns: number): UIElement {
  const narrow = columns < 64;
  const rich = state.styleIntent === "rich";
  const paintStyle = rich ? RICH_STYLE : CELL_STYLE;
  return Panel({
    id: "rich-style-composition",
    label: "rich style composition",
    className: cx("col", "gap-1", "rounded-2xl", "border-border", "p-1", "fg-text"),
    style: paintStyle,
    children: [
      Stack({
        direction: narrow ? "column" : "row",
        gap: 1,
        className: cx("col", "gap-1", !narrow && "row"),
        children: [
          Stack({
            label: "Tailwind utility card",
            direction: "column",
            gap: 1,
            className: cx(
              "col",
              "gap-1",
              "rounded-xl",
              "border-indigo-300",
              "p-1",
              "bg-indigo-700",
              "hover:bg-indigo-500",
            ),
            children: [
              Text({ text: "Tailwind surface", className: "fg-heading bold" }),
              Text({
                text: narrow
                  ? "rounded · border · hover"
                  : "rounded-2xl · border · hover:bg-indigo-500",
                className: "fg-accent",
              }),
              Text({ text: "className utilities", className: "fg-accent" }),
            ],
          }),
          Stack({
            label: "CSS override card",
            direction: "column",
            gap: 1,
            className: cx("col", "gap-1", "rounded-xl", "border-slate-500", "p-1", "bg-slate-900"),
            style: {
              paint: {
                background: "#111827",
                border: "#64748b",
                radius: 1,
                shadow: {
                  offset: { x: 1, y: 1 },
                  blurRadius: 1,
                  spread: 0,
                  color: "#020617",
                },
              },
            },
            children: [
              Text({ text: "CSS override", className: "fg-heading bold" }),
              Text({
                text: narrow ? "paint + shadow" : "background · radius · shadow",
                className: "fg-muted",
              }),
              Text({ text: "style.paint wins last", className: "fg-accent" }),
            ],
          }),
        ],
      }),
      Stack({
        direction: narrow ? "column" : "row",
        gap: 1,
        className: cx("col", "gap-1", !narrow && "row"),
        children: [
          Text({
            text: rich
              ? narrow
                ? "rich intent"
                : "rich intent: gradient + rounded + shadow"
              : narrow
                ? "cell-safe intent"
                : "cell-safe intent: solid paint + hard shadow",
            className: "fg-accent bold",
          }),
          StatusState({
            id: "rich-style-route-status",
            label: "style route status",
            kind: "loading",
            message: rich
              ? narrow
                ? "rich intent"
                : "rich intent retained"
              : narrow
                ? "cell-safe intent"
                : "cell-safe intent selected",
            description: rich ? "lowered to cells when required" : "explicit terminal-safe paint",
          }),
          Button({
            id: "rich-style-toggle",
            label: "toggle style intent",
            commandId: "showcase.style.toggle",
            className:
              "rounded-lg border-indigo-300 bg-indigo-600 hover:bg-indigo-500 focus:bg-focus",
            children: Text({ text: rich ? "use cell-safe intent" : "use rich intent" }),
          }),
        ],
      }),
    ],
  });
}

export function renderResponsiveRecipe(columns: number): UIElement {
  return Panel({
    label: "responsive recipe",
    className: cx("col", "gap-1", "p-1", "bg-surface", "border-border"),
    children: ResponsiveShell({
      id: "responsive-recipe",
      label: "responsive recipe shell",
      columns,
      narrowMode: "stack",
      sidebarLabel: "responsive rail",
      sidebarWidth: 14,
      sidebar: Text({
        text: "rail",
        responsive: { narrowText: "rail", wideText: "rail" },
        className: "fg-accent",
      }),
      children: Text({
        text: "content",
        responsive: { narrowText: "content", wideText: "content" },
        className: "fg-muted",
      }),
    }),
  });
}

export function renderDataPanels(
  state: ShowcaseState,
  controllers: ShowcaseControllers,
  columns: number,
  jobColumns: readonly TableColumn[],
  jobRows: readonly TableRow[],
): UIElement {
  const activitySource = {
    count: 10_000,
    getKey: (index: number): string => `activity-${index}`,
    getItem: (index: number): string =>
      columns < 40 ? `activity ${index + 1}` : `activity ${index + 1}: worker ${index % 8} ready`,
  };
  const panes = [
    Panel({
      label: "records",
      className: cx("col", "gap-1", "p-1", "bg-surface", "border-border"),
      children: [
        Text({ text: "records", className: "fg-heading bold" }),
        Table({
          label: "job table",
          columns: jobColumns,
          rows: jobRows,
          selectedId: controllers.jobs.snapshot.items[controllers.jobs.snapshot.activeIndex]?.id,
          controller: controllers.jobs,
          viewportColumns: columns,
          navigation: true,
          className: "col gap-1",
        }),
        VirtualizedList({
          label: "activity stream",
          source: activitySource,
          viewport: { columns, rows: 5 },
          controller: controllers.activity,
          overscan: 2,
          renderItem: (item) => Text({ text: item, className: "fg-muted" }),
        }),
        ScrollArea({
          label: "activity scroll area",
          controller: controllers.activity,
          children: Text({ text: "wheel or arrow keys scroll the activity window" }),
        }),
      ],
    }),
    Panel({
      label: "telemetry",
      className: cx("col", "gap-1", "p-1", "bg-surface", "border-border"),
      children: [
        Chart({ label: "runtime chart", points: CHART_POINTS, columns, valueSuffix: "ms" }),
        Inspector({
          label: "run inspector",
          columns,
          items: [
            { id: "revision", label: "revision", value: "0.5", essential: true },
            { id: "memory", label: "memory", value: "12 MB" },
            { id: "token", label: "token", value: "hidden", sensitive: true },
          ],
          sections: INSPECTOR_SECTIONS,
        }),
        Progress({
          label: "release progress",
          value: state.progress,
          columns,
          className: "fg-accent",
        }),
      ],
    }),
  ] as const;
  if (columns < 60) {
    return Stack({
      id: "data-split",
      label: "data surfaces",
      direction: "column",
      gap: 1,
      children: panes,
    });
  }
  return SplitPane({
    id: "data-split",
    label: "data surfaces",
    columns,
    rows: 12,
    splitRatio: 0.55,
    minPaneSize: 12,
    gap: 1,
    primaryLabel: "records",
    secondaryLabel: "telemetry",
    panes,
  });
}

export function renderContentPanels(controllers: ShowcaseControllers, columns: number): UIElement {
  const stacked = columns < 120;
  return Stack({
    label: "content surfaces",
    direction: stacked ? "column" : "row",
    gap: 1,
    className: stacked ? "col gap-1" : "row gap-1",
    children: [
      Panel({
        label: "rich content",
        className: cx("col", "gap-1", "p-1", "bg-surface", "border-border"),
        children: [
          Markdown({
            label: "markdown preview",
            source: "# Markdown\n\n**bold** and _emphasis_ stay terminal-native.",
            streaming: true,
          }),
          RichText({
            label: "styled status line",
            runs: [
              { text: "frame ", className: "fg-muted" },
              { text: "committed", className: "fg-success bold" },
              { text: " · 42ms", tone: "accent" },
            ],
          }),
          CodeBlock({
            label: "typescript example",
            language: "typescript",
            code: "const surface = render({ columns: 80 });",
            maxLines: 3,
          }),
          Diff({
            label: "change preview",
            before: "const ready = false;\n",
            after: "const ready = true;\n",
            columns,
            maxLines: 6,
          }),
        ],
      }),
      Panel({
        label: "streaming content",
        className: cx("col", "gap-1", "p-1", "bg-surface", "border-border"),
        children: [
          Transcript({
            label: "assistant transcript",
            controller: controllers.transcript,
            maxMaterialized: 4,
            followTail: true,
          }),
          LogViewer({
            label: "runtime log",
            entries: LOG_ENTRIES,
            columns,
            maxMaterialized: 4,
          }),
        ],
      }),
    ],
  });
}

function renderFormControls(
  state: ShowcaseState,
  controllers: ShowcaseControllers,
  displayNameRef: SytuiInputAttachment,
  columns: number,
): UIElement {
  const narrow = columns < 40;
  const compact = columns < 80;
  return Panel({
    label: "forms and controls",
    className: cx("col", "gap-1", "p-1", "bg-surface", "border-border"),
    children: [
      Form({
        label: "preferences",
        description: compact ? "form actions" : "controlled fields with an actionable submit",
        submitCommandId: "showcase.form.submit",
        children: FormField({
          label: "display name",
          description: compact ? "status label" : "visible in the status bar",
          children: displayNameRef.attach(
            Input({
              controller: controllers.displayName,
              label: "display name",
              placeholder: "name",
            }),
          ),
        }),
      }),
      Box({
        label: "neutral box",
        className: "row gap-1",
        children: Text({ text: "Box composition", className: "fg-muted" }),
      }),
      Focusable({ label: "focusable surface", children: Text({ text: "focus me" }) }),
      Checkbox({
        label: narrow ? "diagnostics" : "include diagnostics",
        checked: state.checked,
        columns,
        commandId: "showcase.checkbox.toggle",
      }),
      Radio({
        label: narrow ? "density" : "compact density",
        selected: state.radioOn,
        commandId: "showcase.radio.select",
      }),
      Switch({
        label: "live updates",
        checked: state.switchOn,
        commandId: "showcase.switch.toggle",
      }),
      SegmentedControl({
        label: "density",
        activeId: "comfortable",
        items: [
          { id: "compact", label: narrow ? "co" : "compact" },
          { id: "comfortable", label: narrow ? "wide" : "comfortable" },
        ],
      }),
      Select({
        id: "showcase.select",
        label: "theme select",
        items: [
          { id: "dark", label: "dark", commandId: "showcase.select.select" },
          { id: "light", label: "light", commandId: "showcase.select.select" },
          { id: "system", label: "system", commandId: "showcase.select.select" },
        ],
        open: state.selectOpen,
        controller: controllers.select,
        selectedId: "dark",
        openCommandId: "showcase.select.open",
        closeCommandId: "showcase.select.close",
        selectCommandId: "showcase.select.select",
      }),
      Combobox({
        id: "showcase.combo",
        label: "search option",
        items: [
          { id: "alpha", label: "alpha", commandId: "showcase.combo.select" },
          { id: "beta", label: "beta", commandId: "showcase.combo.select" },
          { id: "gamma", label: "gamma", commandId: "showcase.combo.select" },
        ],
        open: state.comboOpen,
        controller: controllers.combobox,
        openCommandId: "showcase.combo.open",
        closeCommandId: "showcase.combo.close",
        selectCommandId: "showcase.combo.select",
      }),
    ],
  });
}

function renderEditorControls(
  state: ShowcaseState,
  controllers: ShowcaseControllers,
  columns: number,
): UIElement {
  const narrow = columns < 100;
  const compact = columns < 80;
  return Panel({
    label: "editor and composer",
    className: cx("col", "gap-1", "p-1", "bg-surface", "border-border"),
    children: [
      Editor({
        id: "showcase.editor",
        label: "standalone editor",
        controller: controllers.editor,
        columns,
        height: 4,
        saveCommandId: "showcase.editor.save",
        cancelCommandId: "showcase.editor.cancel",
        className: cx("col", "gap-1", "focus-within:border-focus"),
      }),
      Stack({
        label: "editor affordances",
        direction: narrow ? "column" : "row",
        gap: 1,
        children: [
          Button({
            label: "select editor text",
            commandId: "showcase.editor.select",
            children: Text({ text: "select" }),
          }),
          Button({
            label: "copy editor selection",
            commandId: "showcase.editor.copy",
            children: Text({ text: "copy" }),
          }),
          Button({
            label: "cut editor selection",
            commandId: "showcase.editor.cut",
            children: Text({ text: "cut" }),
          }),
          Button({
            label: "paste into editor",
            commandId: "showcase.editor.paste",
            children: Text({ text: "paste" }),
          }),
        ],
      }),
      Stack({
        label: "editor ime affordances",
        direction: narrow ? "column" : "row",
        gap: 1,
        children: [
          Button({
            label: "start ime composition",
            commandId: "showcase.editor.ime.start",
            children: Text({ text: "ime start" }),
          }),
          Button({
            label: "update ime composition",
            commandId: "showcase.editor.ime.update",
            children: Text({ text: "ime update" }),
          }),
          Button({
            label: "commit ime composition",
            commandId: "showcase.editor.ime.end",
            children: Text({ text: "ime end" }),
          }),
          Button({
            label: "cancel ime composition",
            commandId: "showcase.editor.cancel",
            children: Text({ text: "ime cancel" }),
          }),
        ],
      }),
      Text({
        text: compact
          ? columns < 40
            ? state.editorStatus
            : `selection ${controllers.editor.snapshot.selectedText.length} · clipboard ${state.clipboard.length} · ${state.editorStatus}`
          : `selection ${controllers.editor.snapshot.selectedText.length} chars · clipboard ${
              state.clipboard.length
            } chars · ${state.editorStatus} · paste/IME commands`,
        className: "fg-muted",
      }),
      Composer({
        id: "showcase.composer",
        label: "assistant composer",
        controller: controllers.composer,
        columns,
        height: 3,
        status: state.status === "sent" ? "success" : "idle",
        statusMessage: state.status === "sent" ? "message sent" : "ready",
        submitCommandId: "composer.submit",
        cancelCommandId: "composer.cancel",
        tools: [
          { id: "search", label: "search", status: "success", detail: "ready" },
          { id: "write", label: "write", status: "queued" },
        ],
      }),
      Button({
        label: "advance progress",
        commandId: "showcase.progress",
        children: Text({ text: "advance" }),
      }),
    ],
  });
}

export function renderOverlaySamples(
  state: ShowcaseState,
  controllers: ShowcaseControllers,
): UIElement {
  return Column({
    label: "overlay and feedback surfaces",
    className: "col gap-1",
    children: [
      Alert({
        label: "build alert",
        title: "build complete",
        message: "all showcase components rendered",
        tone: "success",
        dismissible: false,
      }),
      renderOverlayMenuRow(state, controllers),
      CommandPalette({
        id: "showcase.palette",
        label: "showcase command palette",
        description: "local catalogue actions",
        open: state.paletteOpen,
        controller: controllers.palette,
        queryController: controllers.paletteQuery,
        closeCommandId: "showcase.palette.close",
        items: [
          { id: "palette.toast", label: "show toast", commandId: "palette.execute" },
          { id: "palette.dialog", label: "open dialog", commandId: "palette.execute" },
          { id: "palette.progress", label: "advance progress", commandId: "palette.execute" },
        ],
      }),
      ...renderOverlayFeedback(state, controllers),
    ],
  });
}

function renderOverlayMenuRow(state: ShowcaseState, controllers: ShowcaseControllers): UIElement {
  return Row({
    label: "menus",
    gap: 1,
    children: [
      Menu({
        label: "quick menu",
        items: [
          { id: "open", label: "open", commandId: "showcase.menu.select" },
          { id: "rename", label: "rename", commandId: "showcase.menu.select" },
        ],
        controller: controllers.menu,
      }),
      ContextMenu({
        id: "showcase.context",
        label: "context actions",
        open: state.contextOpen,
        controller: controllers.contextMenu,
        openCommandId: "showcase.context.open",
        closeCommandId: "showcase.context.close",
        selectCommandId: "showcase.context.select",
        items: [
          { id: "copy", label: "copy", commandId: "showcase.context.select" },
          { id: "inspect", label: "inspect", commandId: "showcase.context.select" },
        ],
        children: Button({
          label: "open context menu",
          commandId: "showcase.context.open",
          children: Text({ text: "context" }),
        }),
      }),
      Button({
        label: "open popover",
        commandId: "showcase.popover.open",
        children: Text({ text: "popover" }),
      }),
    ],
  });
}

function renderOverlayFeedback(
  state: ShowcaseState,
  controllers: ShowcaseControllers,
): UIElement[] {
  return [
    EmptyState({ label: "empty preview", message: "no queued work" }),
    LoadingState({ label: "loading preview", message: "loading optional data" }),
    FailureState({ label: "failure preview", message: "retry is available" }),
    StatusState({
      label: "generic status preview",
      kind: "loading",
      message: "status state contract",
      description: "the generic lifecycle surface is available for custom states",
    }),
    Dialog({
      id: "showcase.sample-dialog",
      label: "standalone dialog sample",
      open: state.sampleDialogOpen,
      children: [
        Text({ text: "this dialog is independently reachable" }),
        Button({
          label: "close dialog sample",
          commandId: "showcase.sample-dialog.close",
          children: Text({ text: "close" }),
        }),
      ],
    }),
    Drawer({
      id: "showcase.sample-drawer",
      label: "standalone drawer sample",
      open: state.sampleDrawerOpen,
      closeCommandId: "showcase.sample-drawer.close",
      children: [
        Text({ text: "this drawer is independently reachable" }),
        Button({
          label: "close drawer sample",
          commandId: "showcase.sample-drawer.close",
          children: Text({ text: "close" }),
        }),
      ],
    }),
    Popover({
      id: "showcase.popover",
      label: "help popover",
      description: "short contextual help",
      open: state.popoverOpen,
      dismissible: true,
      closeCommandId: "showcase.popover.close",
      children: Text({ text: "popover content" }),
    }),
    ConfirmDialog({
      id: "showcase.confirm-dialog",
      label: "release confirmation",
      title: "publish showcase?",
      message: "this is a local demonstration",
      open: state.dialogOpen,
      controller: controllers.dialog,
      confirmLabel: "publish",
      cancelLabel: "cancel",
      confirmCommandId: "showcase.confirm",
      cancelCommandId: "showcase.cancel",
      closeCommandId: "showcase.cancel",
      confirmId: "showcase.confirm",
      cancelId: "showcase.cancel",
    }),
    Toast({
      id: "showcase.toast",
      label: "showcase toast",
      title: "saved",
      message: "the local action completed",
      tone: "success",
      open: state.toastOpen,
      closeCommandId: "showcase.toast.close",
    }),
  ];
}
