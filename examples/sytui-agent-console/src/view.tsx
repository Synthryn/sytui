import type { RenderContext, SytuiInputAttachment, UIElement } from "sytui";
import {
  Button,
  CodeBlock,
  CommandPalette,
  createActionBinding,
  Dialog,
  Editor,
  KeyboardLegend,
  Markdown,
  Panel,
  Stack,
  StatusBar,
  Table,
  Text,
  Transcript,
  VirtualizedList,
  type TableColumn,
  type TableRow,
} from "sytui/ui";
import type { AgentConsoleControllers, AgentConsoleState } from "./model.ts";

const ACTIVITY_COUNT = 10_000;
const ACTIVITY_VIEWPORT_ROWS = 8;
const DEFAULT_VIEWPORT = Object.freeze({ columns: 80, rows: 24 });
const HEADER_ROWS = 2;
const LEGEND_ROWS = 6;
const COMPACT_LEGEND_ROWS = 6;
const ACTIVITY_RENDER_ROWS = ACTIVITY_VIEWPORT_ROWS + 2;
const NARROW_BREAKPOINT = 40;
const COMPACT_BREAKPOINT = 80;
const NARROW_TABLE_BREAKPOINT = 60;

const TABLE_COLUMNS: readonly TableColumn[] = Object.freeze([
  Object.freeze({ id: "job", label: "job" }),
  Object.freeze({ id: "state", label: "state" }),
  Object.freeze({ id: "age", label: "age" }),
]);

const TABLE_ROWS: readonly TableRow[] = Object.freeze([
  Object.freeze({ id: 101n, cells: ["compile", "ready", "12s"], commandId: "table.select" }),
  Object.freeze({ id: 102n, cells: ["tests", "running", "8s"], commandId: "table.select" }),
  Object.freeze({ id: 103n, cells: ["release", "queued", "--"], commandId: "table.select" }),
  Object.freeze({ id: 104n, cells: ["docs", "ready", "3s"], commandId: "table.select" }),
]);
const COMPACT_TABLE_COLUMNS: readonly TableColumn[] = Object.freeze(TABLE_COLUMNS.slice(0, 1));
const COMPACT_TABLE_ROWS: readonly TableRow[] = Object.freeze(
  TABLE_ROWS.map((row) => Object.freeze({ ...row, cells: [row.cells[0] ?? ""] })),
);

const TABLE_NAVIGATION_BINDINGS = Object.freeze([
  createActionBinding({
    commandId: "table.selection.previous",
    title: "previous run job",
    keyboardRoutes: [{ keys: ["ArrowUp"] }, { keys: ["k"] }],
    pointerRoutes: [],
  }),
  createActionBinding({
    commandId: "table.selection.next",
    title: "next run job",
    keyboardRoutes: [{ keys: ["ArrowDown"] }, { keys: ["j"] }],
    pointerRoutes: [],
  }),
  createActionBinding({
    commandId: "table.selection.first",
    title: "first run job",
    keyboardRoutes: [{ keys: ["Home"] }],
    pointerRoutes: [],
  }),
  createActionBinding({
    commandId: "table.selection.last",
    title: "last run job",
    keyboardRoutes: [{ keys: ["End"] }],
    pointerRoutes: [],
  }),
  createActionBinding({
    commandId: "table.selection.scroll",
    title: "scroll run jobs",
    keyboardRoutes: [],
    pointerRoutes: [{ gesture: "scroll", button: null }],
  }),
]);

const EDITOR_BINDINGS = Object.freeze([
  createActionBinding({
    commandId: "editor.focus",
    title: "focus run note",
    keyboardRoutes: [{ keys: ["Control+Enter"] }],
    pointerRoutes: [
      { gesture: "activate", button: "primary" },
      { gesture: "drag", button: "primary" },
    ],
  }),
  createActionBinding({
    commandId: "editor.save",
    title: "save editor",
    keyboardRoutes: [{ keys: ["Control+S"] }],
    pointerRoutes: [],
  }),
  createActionBinding({
    commandId: "editor.cancel",
    title: "cancel editor",
    keyboardRoutes: [{ keys: ["Escape"] }],
    pointerRoutes: [],
  }),
]);

const KEYBOARD_LEGEND_ITEMS = Object.freeze([
  Object.freeze({
    label: "open palette or dialog",
    keys: ["Enter", "Space"],
    description: "Open the focused command palette or confirmation dialog.",
  }),
  Object.freeze({
    label: "close overlay or cancel note",
    keys: ["Escape"],
    description: "Close the focused overlay or cancel the note edit.",
  }),
  Object.freeze({
    label: "move selection",
    keys: ["ArrowUp", "ArrowDown", "j", "k"],
    description: "Move through jobs or activity rows.",
  }),
  Object.freeze({
    label: "jump selection",
    keys: ["Home", "End"],
    description: "Jump to the first or last visible activity row.",
  }),
  Object.freeze({
    label: "focus run note",
    keys: ["Control+Enter"],
    description: "Focus the note editor.",
  }),
  Object.freeze({
    label: "save run note",
    keys: ["Control+S"],
    description: "Save the current note.",
  }),
]);

export function renderAgentConsoleView(
  state: AgentConsoleState,
  controllers: AgentConsoleControllers,
  context?: RenderContext,
): UIElement {
  const viewport = context?.viewport ?? DEFAULT_VIEWPORT;
  const focused = focusedSurface(controllers);
  const legendRows = legendHeight(viewport, focused);
  const outputRows = Math.max(0, viewport.rows - HEADER_ROWS - legendRows);
  return Stack({
    id: 1n,
    label: "agent console",
    direction: "column",
    style: {
      layout: {
        width: { kind: "percent", basisPoints: 10_000 },
        height: { kind: "cells", value: Math.max(0, viewport.rows) },
        overflow: "clip",
      },
    },
    children: [
      renderHeader(viewport),
      renderOutputPanel(state, controllers, viewport, outputRows, focused),
      renderKeyboardLegend(controllers, viewport, legendRows, focused),
      renderConfirmationDialog(controllers),
      renderCommandPalette(state, controllers),
    ],
  });
}

function renderHeader(viewport: { readonly columns: number; readonly rows: number }): UIElement {
  const narrow = viewport.columns < NARROW_BREAKPOINT;
  const controls = Stack({
    direction: "row",
    gap: 1,
    children: [
      Button({
        id: 5n,
        label: "open command palette",
        commandId: "console.palette.open",
        style: {
          layout: { height: { kind: "cells", value: 1 }, padding: 0, overflow: "clip" },
        },
        children: actionLabel(narrow ? "cmd" : "commands"),
      }),
      Button({
        id: 6n,
        label: "open confirmation dialog",
        commandId: "console.dialog.open",
        style: {
          layout: { height: { kind: "cells", value: 1 }, padding: 0, overflow: "clip" },
        },
        children: actionLabel(narrow ? "ok" : "confirm"),
      }),
    ],
  });
  return Stack({
    id: 2n,
    label: "console header",
    direction: "row",
    gap: narrow ? 1 : undefined,
    style: {
      layout: {
        width: { kind: "percent", basisPoints: 10_000 },
        height: { kind: "cells", value: HEADER_ROWS },
        overflow: "clip",
      },
    },
    children: narrow
      ? [Text({ id: 3n, text: "console", tone: "accent" }), controls]
      : [
          Text({ id: 3n, text: "agent console", tone: "accent" }),
          Text({ id: 4n, text: `  ${viewport.columns}x${viewport.rows}`, tone: "muted" }),
          controls,
        ],
  });
}

function actionLabel(text: string): UIElement {
  return Text({
    text,
    style: { layout: { height: { kind: "cells", value: 1 }, overflow: "clip" } },
  });
}

function renderOutputPanel(
  state: AgentConsoleState,
  controllers: AgentConsoleControllers,
  viewport: { readonly columns: number; readonly rows: number },
  outputRows: number,
  focused: boolean,
): UIElement {
  const compact = viewport.columns < COMPACT_BREAKPOINT;
  const narrowTable = viewport.columns < NARROW_TABLE_BREAKPOINT;
  const workspaceRows = workspaceHeight(viewport, outputRows, focused);
  const summaryRows = outputRows >= 2 && !compact ? 2 : outputRows > 0 ? 1 : 0;
  let remainingRows = Math.max(0, outputRows);
  const children: UIElement[] = [];
  if (summaryRows > 0) {
    children.push(
      Markdown({
        id: 11n,
        label: "run summary",
        source: compact
          ? "**run** is ready"
          : "**latest run** is ready\n\nstreaming output is retained by key",
        style: { layout: { height: { kind: "cells", value: summaryRows }, overflow: "clip" } },
      }),
    );
    remainingRows -= summaryRows;
  }
  const codeRows = 3;
  const includeCode =
    !compact &&
    workspaceRows > 0 &&
    remainingRows >= codeRows + workspaceRows + (viewport.columns >= COMPACT_BREAKPOINT ? 1 : 0);
  if (includeCode) {
    children.push(
      CodeBlock({
        id: 12n,
        label: "run command",
        language: "typescript",
        code: 'await run({\n  target: "release",\n});',
        maxLines: codeRows,
        style: { layout: { height: { kind: "cells", value: codeRows }, overflow: "clip" } },
      }),
    );
    remainingRows -= codeRows;
  }
  if (workspaceRows > 0 && remainingRows >= workspaceRows) {
    children.push(renderWorkspace(controllers, viewport, narrowTable, workspaceRows));
    remainingRows -= workspaceRows;
  }
  const includeActivity =
    viewport.columns >= NARROW_BREAKPOINT && remainingRows >= ACTIVITY_RENDER_ROWS;
  if (includeActivity) {
    children.push(
      VirtualizedList({
        id: 14n,
        source: activityDataSource(),
        viewport: { columns: Math.max(1, viewport.columns), rows: ACTIVITY_VIEWPORT_ROWS },
        controller: controllers.activity,
        label: "activity list",
        emptyLabel: "no activity rows",
        overscan: 2,
        renderItem: (item) => Text({ text: item }),
        style: {
          layout: { height: { kind: "cells", value: ACTIVITY_RENDER_ROWS }, overflow: "clip" },
        },
      }),
    );
    remainingRows -= ACTIVITY_RENDER_ROWS;
  }
  if (viewport.columns >= COMPACT_BREAKPOINT && remainingRows > 0) {
    children.push(
      StatusBar({
        id: 17n,
        label: "run status",
        items: [
          { id: 18n, label: "state", value: state.status, tone: "success" },
          { id: 19n, label: "entries", value: state.streamEntries, tone: "muted" },
          { id: 20n, label: "trimmed", value: state.streamTrimmed, tone: "muted" },
          { id: 21n, label: "rows", value: ACTIVITY_COUNT, tone: "muted" },
        ],
        style: { layout: { height: { kind: "cells", value: 1 }, overflow: "clip" } },
      }),
    );
  }
  return Panel({
    id: 10n,
    label: "agent output",
    style: {
      layout: {
        width: { kind: "percent", basisPoints: 10_000 },
        height: { kind: "cells", value: outputRows },
        overflow: "clip",
      },
    },
    children,
  });
}

function renderWorkspace(
  controllers: AgentConsoleControllers,
  viewport: { readonly columns: number; readonly rows: number },
  narrowTable: boolean,
  workspaceRows: number,
): UIElement {
  const narrow = viewport.columns < NARROW_BREAKPOINT;
  const leftBasis = narrow ? 3_500 : 5_000;
  return Stack({
    direction: "row",
    style: {
      layout: {
        width: { kind: "percent", basisPoints: 10_000 },
        height: { kind: "cells", value: workspaceRows },
        overflow: "clip",
      },
    },
    children: [
      renderRunJobsAndNote(controllers, viewport, narrowTable, workspaceRows, leftBasis),
      renderTranscript(controllers, workspaceRows),
    ],
  });
}

function renderRunJobsAndNote(
  controllers: AgentConsoleControllers,
  viewport: { readonly columns: number; readonly rows: number },
  narrowTable: boolean,
  workspaceRows: number,
  widthBasisPoints: number,
): UIElement {
  const editorRows = workspaceRows >= 9 ? 3 : workspaceRows >= 8 ? 2 : 1;
  const tableRows = 5;
  const columns = Math.max(1, Math.floor((viewport.columns * widthBasisPoints) / 10_000));
  return Stack({
    direction: "column",
    style: {
      layout: {
        width: { kind: "percent", basisPoints: widthBasisPoints },
        height: { kind: "cells", value: workspaceRows },
        overflow: "clip",
      },
    },
    children: [
      Stack({
        direction: "column",
        style: { layout: { height: { kind: "cells", value: tableRows }, overflow: "clip" } },
        children: Table({
          id: 15n,
          label: "run jobs",
          rows: narrowTable ? COMPACT_TABLE_ROWS : TABLE_ROWS,
          controller: controllers.table,
          viewportColumns: columns,
          emptyLabel: "no run jobs",
          ...(narrowTable ? { columns: COMPACT_TABLE_COLUMNS } : { columns: TABLE_COLUMNS }),
          navigation: false,
          bindings: TABLE_NAVIGATION_BINDINGS,
          style: { layout: { height: { kind: "cells", value: tableRows }, overflow: "clip" } },
        }),
      }),
      controllers.editorRef.attach(
        Editor({
          label: "run note",
          placeholder: "write a note",
          controller: controllers.editor,
          columns,
          height: editorRows,
          style: {
            layout: {
              width: { kind: "percent", basisPoints: 10_000 },
              height: { kind: "cells", value: editorRows },
              overflow: "clip",
            },
          },
          bindings: EDITOR_BINDINGS,
          saveCommandId: "editor.save",
          cancelCommandId: "editor.cancel",
        }),
      ),
      Stack({
        direction: "row",
        gap: 1,
        style: { layout: { height: { kind: "cells", value: 1 }, overflow: "clip" } },
        children: [
          Button({
            id: 16n,
            label: "save run note",
            commandId: "editor.save",
            style: {
              layout: { height: { kind: "cells", value: 1 }, padding: 0, overflow: "clip" },
            },
            children: actionLabel(viewport.columns < NARROW_BREAKPOINT ? "S" : "save"),
          }),
          Button({
            id: 22n,
            label: "cancel run note",
            commandId: "editor.cancel",
            style: {
              layout: { height: { kind: "cells", value: 1 }, padding: 0, overflow: "clip" },
            },
            children: actionLabel(viewport.columns < NARROW_BREAKPOINT ? "C" : "cancel"),
          }),
        ],
      }),
    ],
  });
}

function renderTranscript(controllers: AgentConsoleControllers, workspaceRows: number): UIElement {
  const maxMaterialized = controllers.transcript.snapshot.trimmed > 0 ? 2 : 1;
  return Transcript({
    id: 13n,
    controller: controllers.transcript,
    label: "agent transcript",
    maxMaterialized,
    followTail: true,
    emptyLabel: "no streamed output yet",
    style: {
      layout: {
        width: { kind: "percent", basisPoints: 10_000 },
        height: { kind: "cells", value: workspaceRows },
        overflow: "clip",
      },
    },
  });
}

function renderKeyboardLegend(
  controllers: AgentConsoleControllers,
  viewport: { readonly columns: number; readonly rows: number },
  legendRows: number,
  focused: boolean,
): UIElement {
  return KeyboardLegend({
    id: 40n,
    label: "console shortcuts",
    columns: viewport.columns,
    expanded: focused || viewport.columns >= 80,
    focused,
    items: KEYBOARD_LEGEND_ITEMS,
    emptyLabel: "no console shortcuts",
    ...(viewport.columns < COMPACT_BREAKPOINT ? { children: compactLegendChildren() } : {}),
    style: {
      layout: {
        width: { kind: "percent", basisPoints: 10_000 },
        height: { kind: "cells", value: legendRows },
        overflow: "clip",
      },
    },
  });
}

function compactLegendChildren(): UIElement {
  const visuals = [
    "Enter/Space open",
    "Esc close overlay",
    "Up/Down move",
    "Home/End jump",
    "Ctrl+Enter focus",
    "Ctrl+S save",
  ];
  return Stack({
    direction: "column",
    style: {
      layout: {
        width: { kind: "percent", basisPoints: 10_000 },
        height: { kind: "cells", value: COMPACT_LEGEND_ROWS },
        overflow: "clip",
      },
    },
    children: KEYBOARD_LEGEND_ITEMS.map((item, index) =>
      Text({
        text: visuals[index] ?? item.label,
        label: item.label,
        style: {
          layout: {
            width: { kind: "percent", basisPoints: 10_000 },
            height: { kind: "cells", value: 1 },
            overflow: "clip",
          },
        },
        semantics: {
          role: "listitem",
          name: item.label,
          value: item.keys.join(" / "),
          description: item.description,
        },
      }),
    ),
  });
}

function focusedSurface(controllers: AgentConsoleControllers): boolean {
  return (
    controllers.editor.snapshot.focused ||
    controllers.paletteQuery.snapshot.focused ||
    controllers.dialog.snapshot.open
  );
}

function legendHeight(
  viewport: { readonly columns: number; readonly rows: number },
  _focused: boolean,
): number {
  if (viewport.columns < COMPACT_BREAKPOINT) return Math.min(COMPACT_LEGEND_ROWS, viewport.rows);
  return Math.min(LEGEND_ROWS, viewport.rows);
}

function workspaceHeight(
  viewport: { readonly columns: number; readonly rows: number },
  outputRows: number,
  focused: boolean,
): number {
  const desired =
    viewport.columns >= COMPACT_BREAKPOINT ? 8 : focused ? 7 : outputRows >= 9 ? 9 : 7;
  return outputRows >= desired ? desired : 0;
}

function renderConfirmationDialog(controllers: AgentConsoleControllers): UIElement {
  return Dialog({
    id: 30n,
    label: "confirm run",
    description: "save the current run note",
    controller: controllers.dialog,
    dismissible: true,
    bindings: [
      {
        actionId: 31n,
        commandId: "dialog.close",
        title: "close confirmation dialog",
        keyboardRoutes: [{ keys: ["Escape"] }],
        pointerRoutes: [{ gesture: "context", button: "secondary" }],
      },
    ],
    children: Stack({
      direction: "column",
      children: [
        Text({ text: "save this note?" }),
        Button({
          id: 32n,
          label: "confirm save",
          commandId: "console.dialog.confirm",
          children: Text({ text: "save" }),
        }),
        Button({
          id: 33n,
          label: "cancel save",
          commandId: "dialog.close",
          children: Text({ text: "cancel" }),
        }),
      ],
    }),
  });
}

function renderCommandPalette(
  state: AgentConsoleState,
  controllers: AgentConsoleControllers,
): UIElement {
  const palette = CommandPalette({
    label: "command palette",
    description: "run a console command",
    open: state.paletteOpen,
    queryController: controllers.paletteQuery,
    controller: controllers.palette,
    closeCommandId: "console.palette.close",
    emptyLabel: "no matching console commands",
    items: [
      { id: "command.open", label: "open run", commandId: "command-palette.execute" },
      { id: "command.follow", label: "follow transcript", commandId: "command-palette.execute" },
      { id: "command.save", label: "save note", commandId: "command-palette.execute" },
    ],
  });
  return attachPaletteQuery(
    palette,
    controllers.paletteQueryRef,
    controllers.paletteQuery.snapshot.value,
  );
}

function attachPaletteQuery(
  element: UIElement,
  attachment: SytuiInputAttachment,
  query: string,
): UIElement {
  if (isPaletteQueryInput(element)) {
    return attachment.attach(query.length === 0 ? element : clearQueryBinding(element));
  }
  if (element.children.length === 0) return element;
  let changed = false;
  const children = element.children.map((child) => {
    const next = attachPaletteQuery(child, attachment, query);
    changed ||= next !== child;
    return next;
  });
  return changed ? Object.freeze({ ...element, children: Object.freeze(children) }) : element;
}

function clearQueryBinding(element: UIElement): UIElement {
  const sourceBindings = element.props.bindings;
  if (!isPropArray(sourceBindings)) return element;
  const bindings = sourceBindings;
  const withoutClose = bindings.filter(
    (binding) => bindingCommandId(binding) !== "console.palette.close",
  );
  const clearBinding = Object.freeze({
    ...createActionBinding({
      commandId: "console.palette.clear",
      title: "clear command search",
      keyboardRoutes: [{ keys: ["Escape"] }],
      pointerRoutes: [],
    }),
    keyboardRoutes: Object.freeze([Object.freeze({ keys: Object.freeze(["Escape"]) })]),
    pointerRoutes: Object.freeze([]),
  });
  return Object.freeze({
    ...element,
    props: Object.freeze({
      ...element.props,
      bindings: Object.freeze([...withoutClose, clearBinding]),
    }),
  });
}

function bindingCommandId(value: unknown): string | undefined {
  return isRecord(value) && typeof value.commandId === "string" ? value.commandId : undefined;
}

function isPaletteQueryInput(element: UIElement): boolean {
  if (element.kind !== "input") return false;
  const semantics = element.props.semantics;
  return isRecord(semantics) && semantics.name === "command search";
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPropArray(
  value: UIElement["props"][string],
): value is readonly UIElement["props"][string][] {
  return Array.isArray(value);
}

function activityDataSource(): {
  readonly count: number;
  readonly getKey: (index: number) => string;
  readonly getItem: (index: number) => string;
} {
  return {
    count: ACTIVITY_COUNT,
    getKey: (index) => `activity-${index}`,
    getItem: (index) => `activity ${index + 1}: worker ${index % 16} ready`,
  };
}
