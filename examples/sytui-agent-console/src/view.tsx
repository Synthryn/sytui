import { useSyncExternalStore, type ReactElement } from "react";
import {
  Button,
  CodeBlock,
  CommandPalette,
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
  useRenderContext,
  type TableRow,
} from "@sytui/react";
import { createActionBinding, type TableColumn } from "sytui/ui";
import type { AgentConsoleControllers, AgentConsoleState } from "./model.ts";
import type { ConsoleStore } from "./console-store.ts";

const ACTIVITY_COUNT = 10_000;
const ACTIVITY_VIEWPORT_ROWS = 8;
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

type Viewport = Readonly<{ columns: number; rows: number }>;

const FULL_WIDTH = Object.freeze({ kind: "percent" as const, basisPoints: 10_000 });

function cells(value: number): Readonly<{ kind: "cells"; value: number }> {
  return Object.freeze({ kind: "cells" as const, value });
}

function clipped(height: number): { readonly layout: Record<string, unknown> } {
  return { layout: { height: cells(height), overflow: "clip" } };
}

export interface AgentConsoleViewProps {
  readonly store: ConsoleStore<AgentConsoleState>;
  readonly controllers: AgentConsoleControllers;
}

/**
 * The console as one React component. The store snapshot changes for state
 * updates and for every controller notification, so each controller-backed
 * surface reads its controller's current snapshot while rendering.
 */
export function AgentConsoleView({ store, controllers }: AgentConsoleViewProps): ReactElement {
  const { state } = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const { viewport } = useRenderContext();
  const focused = focusedSurface(controllers);
  const legendRows = legendHeight(viewport);
  const outputRows = Math.max(0, viewport.rows - HEADER_ROWS - legendRows);
  return (
    <Stack
      id={1n}
      label="agent console"
      direction="column"
      style={{
        layout: { width: FULL_WIDTH, height: cells(Math.max(0, viewport.rows)), overflow: "clip" },
      }}
    >
      <ConsoleHeader viewport={viewport} />
      <OutputPanel
        state={state}
        controllers={controllers}
        viewport={viewport}
        outputRows={outputRows}
        focused={focused}
      />
      <ConsoleLegend viewport={viewport} legendRows={legendRows} focused={focused} />
      <ConfirmationDialog controllers={controllers} />
      <ConsolePalette state={state} controllers={controllers} />
    </Stack>
  );
}

function ConsoleHeader({ viewport }: { readonly viewport: Viewport }): ReactElement {
  const narrow = viewport.columns < NARROW_BREAKPOINT;
  const controls = (
    <Stack direction="row" gap={1}>
      <Button
        id={5n}
        label="open command palette"
        commandId="console.palette.open"
        style={{ layout: { height: cells(1), padding: 0, overflow: "clip" } }}
      >
        <ActionLabel text={narrow ? "cmd" : "commands"} />
      </Button>
      <Button
        id={6n}
        label="open confirmation dialog"
        commandId="console.dialog.open"
        style={{ layout: { height: cells(1), padding: 0, overflow: "clip" } }}
      >
        <ActionLabel text={narrow ? "ok" : "confirm"} />
      </Button>
    </Stack>
  );
  return (
    <Stack
      id={2n}
      label="console header"
      direction="row"
      {...(narrow ? { gap: 1 } : {})}
      style={{ layout: { width: FULL_WIDTH, height: cells(HEADER_ROWS), overflow: "clip" } }}
    >
      {narrow ? (
        <>
          <Text id={3n} text="console" tone="accent" />
          {controls}
        </>
      ) : (
        <>
          <Text id={3n} text="agent console" tone="accent" />
          <Text id={4n} text={`  ${viewport.columns}x${viewport.rows}`} tone="muted" />
          {controls}
        </>
      )}
    </Stack>
  );
}

function ActionLabel({ text }: { readonly text: string }): ReactElement {
  return <Text text={text} style={clipped(1)} />;
}

interface OutputPanelProps {
  readonly state: AgentConsoleState;
  readonly controllers: AgentConsoleControllers;
  readonly viewport: Viewport;
  readonly outputRows: number;
  readonly focused: boolean;
}

function OutputPanel({
  state,
  controllers,
  viewport,
  outputRows,
  focused,
}: OutputPanelProps): ReactElement {
  const compact = viewport.columns < COMPACT_BREAKPOINT;
  const narrowTable = viewport.columns < NARROW_TABLE_BREAKPOINT;
  const workspaceRows = workspaceHeight(viewport, outputRows, focused);
  const summaryRows = outputRows >= 2 && !compact ? 2 : outputRows > 0 ? 1 : 0;
  let remainingRows = Math.max(0, outputRows);
  const summary = summaryRows > 0;
  if (summary) remainingRows -= summaryRows;
  const codeRows = 3;
  const includeCode =
    !compact &&
    workspaceRows > 0 &&
    remainingRows >= codeRows + workspaceRows + (viewport.columns >= COMPACT_BREAKPOINT ? 1 : 0);
  if (includeCode) remainingRows -= codeRows;
  const includeWorkspace = workspaceRows > 0 && remainingRows >= workspaceRows;
  if (includeWorkspace) remainingRows -= workspaceRows;
  const includeActivity =
    viewport.columns >= NARROW_BREAKPOINT && remainingRows >= ACTIVITY_RENDER_ROWS;
  if (includeActivity) remainingRows -= ACTIVITY_RENDER_ROWS;
  const includeStatus = viewport.columns >= COMPACT_BREAKPOINT && remainingRows > 0;
  return (
    <Panel
      id={10n}
      label="agent output"
      style={{ layout: { width: FULL_WIDTH, height: cells(outputRows), overflow: "clip" } }}
    >
      {summary ? (
        <Markdown
          id={11n}
          label="run summary"
          source={
            compact
              ? "**run** is ready"
              : "**latest run** is ready\n\nstreaming output is retained by key"
          }
          style={clipped(summaryRows)}
        />
      ) : null}
      {includeCode ? (
        <CodeBlock
          id={12n}
          label="run command"
          language="typescript"
          code={'await run({\n  target: "release",\n});'}
          maxLines={codeRows}
          style={clipped(codeRows)}
        />
      ) : null}
      {includeWorkspace ? (
        <Workspace
          controllers={controllers}
          viewport={viewport}
          narrowTable={narrowTable}
          workspaceRows={workspaceRows}
        />
      ) : null}
      {includeActivity ? (
        <VirtualizedList
          id={14n}
          source={activityDataSource()}
          viewport={{ columns: Math.max(1, viewport.columns), rows: ACTIVITY_VIEWPORT_ROWS }}
          controller={controllers.activity}
          label="activity list"
          emptyLabel="no activity rows"
          overscan={2}
          renderItem={(item: string) => <Text text={item} />}
          style={clipped(ACTIVITY_RENDER_ROWS)}
        />
      ) : null}
      {includeStatus ? (
        <StatusBar
          id={17n}
          label="run status"
          items={[
            { id: 18n, label: "state", value: state.status, tone: "success" },
            { id: 19n, label: "entries", value: state.streamEntries, tone: "muted" },
            { id: 20n, label: "trimmed", value: state.streamTrimmed, tone: "muted" },
            { id: 21n, label: "rows", value: ACTIVITY_COUNT, tone: "muted" },
          ]}
          style={clipped(1)}
        />
      ) : null}
    </Panel>
  );
}

interface WorkspaceProps {
  readonly controllers: AgentConsoleControllers;
  readonly viewport: Viewport;
  readonly narrowTable: boolean;
  readonly workspaceRows: number;
}

function Workspace({
  controllers,
  viewport,
  narrowTable,
  workspaceRows,
}: WorkspaceProps): ReactElement {
  const narrow = viewport.columns < NARROW_BREAKPOINT;
  const leftBasis = narrow ? 3_500 : 5_000;
  return (
    <Stack
      direction="row"
      style={{ layout: { width: FULL_WIDTH, height: cells(workspaceRows), overflow: "clip" } }}
    >
      <RunJobsAndNote
        controllers={controllers}
        viewport={viewport}
        narrowTable={narrowTable}
        workspaceRows={workspaceRows}
        widthBasisPoints={leftBasis}
      />
      <TranscriptPane controllers={controllers} workspaceRows={workspaceRows} />
    </Stack>
  );
}

interface RunJobsAndNoteProps extends WorkspaceProps {
  readonly widthBasisPoints: number;
}

function RunJobsAndNote({
  controllers,
  viewport,
  narrowTable,
  workspaceRows,
  widthBasisPoints,
}: RunJobsAndNoteProps): ReactElement {
  const editorRows = workspaceRows >= 9 ? 3 : workspaceRows >= 8 ? 2 : 1;
  const tableRows = 5;
  const columns = Math.max(1, Math.floor((viewport.columns * widthBasisPoints) / 10_000));
  const labelNarrow = viewport.columns < NARROW_BREAKPOINT;
  return (
    <Stack
      direction="column"
      style={{
        layout: {
          width: { kind: "percent", basisPoints: widthBasisPoints },
          height: cells(workspaceRows),
          overflow: "clip",
        },
      }}
    >
      <Stack direction="column" style={clipped(tableRows)}>
        <Table
          id={15n}
          label="run jobs"
          rows={narrowTable ? COMPACT_TABLE_ROWS : TABLE_ROWS}
          controller={controllers.table}
          viewportColumns={columns}
          emptyLabel="no run jobs"
          columns={narrowTable ? COMPACT_TABLE_COLUMNS : TABLE_COLUMNS}
          navigation={false}
          bindings={TABLE_NAVIGATION_BINDINGS}
          style={clipped(tableRows)}
        />
      </Stack>
      <Editor
        label="run note"
        placeholder="write a note"
        controller={controllers.editor}
        columns={columns}
        height={editorRows}
        style={{ layout: { width: FULL_WIDTH, height: cells(editorRows), overflow: "clip" } }}
        bindings={EDITOR_BINDINGS}
        saveCommandId="editor.save"
        cancelCommandId="editor.cancel"
      />
      <Stack direction="row" gap={1} style={clipped(1)}>
        <Button
          id={16n}
          label="save run note"
          commandId="editor.save"
          style={{ layout: { height: cells(1), padding: 0, overflow: "clip" } }}
        >
          <ActionLabel text={labelNarrow ? "S" : "save"} />
        </Button>
        <Button
          id={22n}
          label="cancel run note"
          commandId="editor.cancel"
          style={{ layout: { height: cells(1), padding: 0, overflow: "clip" } }}
        >
          <ActionLabel text={labelNarrow ? "C" : "cancel"} />
        </Button>
      </Stack>
    </Stack>
  );
}

function TranscriptPane({
  controllers,
  workspaceRows,
}: {
  readonly controllers: AgentConsoleControllers;
  readonly workspaceRows: number;
}): ReactElement {
  const maxMaterialized = controllers.transcript.snapshot.trimmed > 0 ? 2 : 1;
  return (
    <Transcript
      id={13n}
      controller={controllers.transcript}
      label="agent transcript"
      maxMaterialized={maxMaterialized}
      followTail
      emptyLabel="no streamed output yet"
      style={{ layout: { width: FULL_WIDTH, height: cells(workspaceRows), overflow: "clip" } }}
    />
  );
}

function ConsoleLegend({
  viewport,
  legendRows,
  focused,
}: {
  readonly viewport: Viewport;
  readonly legendRows: number;
  readonly focused: boolean;
}): ReactElement {
  return (
    <KeyboardLegend
      id={40n}
      label="console shortcuts"
      columns={viewport.columns}
      expanded={focused || viewport.columns >= 80}
      focused={focused}
      items={KEYBOARD_LEGEND_ITEMS}
      emptyLabel="no console shortcuts"
      style={{ layout: { width: FULL_WIDTH, height: cells(legendRows), overflow: "clip" } }}
    >
      {viewport.columns < COMPACT_BREAKPOINT ? <CompactLegend /> : null}
    </KeyboardLegend>
  );
}

const COMPACT_LEGEND_VISUALS = Object.freeze([
  "Enter/Space open",
  "Esc close overlay",
  "Up/Down move",
  "Home/End jump",
  "Ctrl+Enter focus",
  "Ctrl+S save",
]);

function CompactLegend(): ReactElement {
  return (
    <Stack
      direction="column"
      style={{
        layout: { width: FULL_WIDTH, height: cells(COMPACT_LEGEND_ROWS), overflow: "clip" },
      }}
    >
      {KEYBOARD_LEGEND_ITEMS.map((item, index) => (
        <Text
          key={item.label}
          text={COMPACT_LEGEND_VISUALS[index] ?? item.label}
          label={item.label}
          style={{ layout: { width: FULL_WIDTH, height: cells(1), overflow: "clip" } }}
          semantics={{
            role: "listitem",
            name: item.label,
            value: item.keys.join(" / "),
            description: item.description,
          }}
        />
      ))}
    </Stack>
  );
}

function focusedSurface(controllers: AgentConsoleControllers): boolean {
  return (
    controllers.editor.snapshot.focused ||
    controllers.paletteQuery.snapshot.focused ||
    controllers.dialog.snapshot.open
  );
}

function legendHeight(viewport: Viewport): number {
  if (viewport.columns < COMPACT_BREAKPOINT) return Math.min(COMPACT_LEGEND_ROWS, viewport.rows);
  return Math.min(LEGEND_ROWS, viewport.rows);
}

function workspaceHeight(viewport: Viewport, outputRows: number, focused: boolean): number {
  const desired =
    viewport.columns >= COMPACT_BREAKPOINT ? 8 : focused ? 7 : outputRows >= 9 ? 9 : 7;
  return outputRows >= desired ? desired : 0;
}

const DIALOG_BINDINGS = Object.freeze([
  {
    actionId: 31n,
    commandId: "dialog.close",
    title: "close confirmation dialog",
    keyboardRoutes: [{ keys: ["Escape"] }],
    pointerRoutes: [{ gesture: "context" as const, button: "secondary" as const }],
  },
]);

function ConfirmationDialog({
  controllers,
}: {
  readonly controllers: AgentConsoleControllers;
}): ReactElement {
  return (
    <Dialog
      id={30n}
      label="confirm run"
      description="save the current run note"
      controller={controllers.dialog}
      dismissible
      bindings={DIALOG_BINDINGS}
    >
      <Stack direction="column">
        <Text text="save this note?" />
        <Button id={32n} label="confirm save" commandId="console.dialog.confirm">
          <Text text="save" />
        </Button>
        <Button id={33n} label="cancel save" commandId="dialog.close">
          <Text text="cancel" />
        </Button>
      </Stack>
    </Dialog>
  );
}

const PALETTE_ITEMS = Object.freeze([
  { id: "command.open", label: "open run", commandId: "command-palette.execute" },
  { id: "command.follow", label: "follow transcript", commandId: "command-palette.execute" },
  { id: "command.save", label: "save note", commandId: "command-palette.execute" },
]);

function ConsolePalette({
  state,
  controllers,
}: {
  readonly state: AgentConsoleState;
  readonly controllers: AgentConsoleControllers;
}): ReactElement {
  // Escape clears a non-empty search first and closes the palette once it is empty.
  const closeCommandId =
    controllers.paletteQuery.snapshot.value.length === 0
      ? "console.palette.close"
      : "console.palette.clear";
  return (
    <CommandPalette
      label="command palette"
      description="run a console command"
      open={state.paletteOpen}
      queryController={controllers.paletteQuery}
      controller={controllers.palette}
      closeCommandId={closeCommandId}
      emptyLabel="no matching console commands"
      items={PALETTE_ITEMS}
    />
  );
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
