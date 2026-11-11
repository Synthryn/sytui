import { useRef, useState, useSyncExternalStore, type ReactElement, type RefObject } from "react";
import {
  Autocomplete,
  Button,
  Cell,
  Column,
  Dialog,
  DialogTrigger,
  Heading,
  Input,
  ListBox,
  ListBoxItem,
  Menu,
  MenuItem,
  Modal,
  Row,
  SearchField,
  Table,
  TableBody,
  TableHeader,
  TextArea,
  TextField,
  Virtualizer,
} from "sytui";
import { useRenderContext, type DirectHandle } from "@sytui/react";
import type { AgentConsoleActions, AgentConsoleState } from "./model.ts";
import type { ConsoleStore } from "./console-store.ts";
import type { TranscriptStore } from "./transcript.ts";
import {
  AgentStream,
  CodeBlock,
  keyDown,
  KeyboardLegend,
  Markdown,
  role,
  StatusBar,
  type LegendItem,
} from "./components.tsx";

const HEADER_ROWS = 1;
const LEGEND_ROWS = 6;
const ACTIVITY_COUNT = 10_000;
const ACTIVITY_RENDER_ROWS = 10;
/** The jobs table, one note row and the note buttons. */
const MIN_WORKSPACE_ROWS = 7;
const NARROW_BREAKPOINT = 40;
const HEADER_NARROW_BREAKPOINT = 48;
const COMPACT_BREAKPOINT = 80;
const NARROW_TABLE_BREAKPOINT = 60;

const BUTTON =
  "px-2 bg-primary text-primary-foreground data-[hovered]:bg-primary/80 data-[focus-visible]:underline";
const FIELD = "bg-muted px-1 data-[focus-visible]:underline";
const SURFACE = "flex flex-col gap-1 p-1 bg-background text-foreground";

const JOBS = Object.freeze([
  Object.freeze({ id: "101", job: "compile", state: "ready", age: "12s" }),
  Object.freeze({ id: "102", job: "tests", state: "running", age: "8s" }),
  Object.freeze({ id: "103", job: "release", state: "queued", age: "--" }),
  Object.freeze({ id: "104", job: "docs", state: "ready", age: "3s" }),
]);

const PALETTE_ITEMS = Object.freeze([
  { id: "command.open", label: "open run" },
  { id: "command.follow", label: "follow transcript" },
  { id: "command.save", label: "save note" },
]);

const LEGEND_ITEMS: readonly LegendItem[] = Object.freeze([
  {
    label: "open palette or dialog",
    keys: ["Enter", "Space"],
    description: "Open the focused command palette or confirmation dialog.",
    compact: "Enter/Space open",
  },
  {
    label: "close overlay or cancel note",
    keys: ["Escape"],
    description: "Close the focused overlay or cancel the note edit.",
    compact: "Esc close overlay",
  },
  {
    label: "move selection",
    keys: ["ArrowUp", "ArrowDown"],
    description: "Move through jobs or activity rows.",
    compact: "Up/Down move",
  },
  {
    label: "jump selection",
    keys: ["Home", "End"],
    description: "Jump to the first or last visible activity row.",
    compact: "Home/End jump",
  },
  {
    label: "focus run note",
    keys: ["Ctrl+Enter"],
    description: "Focus the note editor.",
    compact: "Ctrl+Enter focus",
  },
  {
    label: "save run note",
    keys: ["Ctrl+S"],
    description: "Save the current note.",
    compact: "Ctrl+S save",
  },
]);

type Viewport = Readonly<{ columns: number; rows: number }>;

export interface AgentConsoleViewProps {
  readonly store: ConsoleStore<AgentConsoleState>;
  readonly transcript: TranscriptStore;
  readonly actions: AgentConsoleActions;
}

/**
 * The console as one React component. The store snapshot changes for state updates and for every
 * transcript append, so the stream surface reads the transcript's current snapshot while rendering.
 */
export function AgentConsoleView({
  store,
  transcript,
  actions,
}: AgentConsoleViewProps): ReactElement {
  const { state } = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const { viewport } = useRenderContext();
  const note = useRef<DirectHandle>(null);
  const [noteFocused, setNoteFocused] = useState(false);
  const focused = noteFocused || state.paletteOpen || state.dialogOpen;
  const legendRows = Math.min(LEGEND_ROWS, viewport.rows);
  const outputRows = Math.max(0, viewport.rows - HEADER_ROWS - legendRows);
  // Ctrl+Enter reaches the root from any focused control; a raw view handler lets every other key travel on.
  return (
    <view
      className="flex flex-col w-full h-full bg-background text-foreground overflow-clip"
      aria-label="agent console"
      {...keyDown((event) => {
        if (event.key === "Enter" && event.modifiers.includes("ctrl")) {
          note.current?.focus();
          event.stopPropagation();
        }
      })}
    >
      <ConsoleHeader viewport={viewport} state={state} actions={actions} />
      <OutputPanel
        state={state}
        transcript={transcript}
        actions={actions}
        viewport={viewport}
        outputRows={outputRows}
        note={note}
        onNoteFocus={setNoteFocused}
      />
      <KeyboardLegend
        label="console shortcuts"
        items={LEGEND_ITEMS}
        expanded={focused || viewport.columns >= COMPACT_BREAKPOINT}
        className={`h-[${String(legendRows)}rem] overflow-clip`}
      />
    </view>
  );
}

function ConsoleHeader(props: {
  readonly viewport: Viewport;
  readonly state: AgentConsoleState;
  readonly actions: AgentConsoleActions;
}): ReactElement {
  const { viewport, state, actions } = props;
  const narrow = viewport.columns < HEADER_NARROW_BREAKPOINT;
  return (
    <view className="flex flex-row gap-1 overflow-clip h-[1rem] w-full" aria-label="console header">
      <text className="text-primary font-bold">{narrow ? "console" : "agent console"}</text>
      {narrow ? null : (
        <text className="text-muted-foreground">{`  ${String(viewport.columns)}x${String(viewport.rows)}`}</text>
      )}
      <DialogTrigger
        isOpen={state.paletteOpen}
        onOpenChange={(open) => (open ? actions.openPalette() : actions.closePalette())}
      >
        <Button aria-label="open command palette" className={BUTTON}>
          {narrow ? "cmd" : "commands"}
        </Button>
        <CommandPalette state={state} actions={actions} />
      </DialogTrigger>
      <DialogTrigger
        isOpen={state.dialogOpen}
        onOpenChange={(open) => (open ? actions.openDialog() : actions.closeDialog())}
      >
        <Button aria-label="open confirmation dialog" className={BUTTON}>
          {narrow ? "ok" : "confirm"}
        </Button>
        <ConfirmationDialog actions={actions} />
      </DialogTrigger>
    </view>
  );
}

function CommandPalette(props: {
  readonly state: AgentConsoleState;
  readonly actions: AgentConsoleActions;
}): ReactElement {
  return (
    <Modal isDismissable>
      <Dialog aria-label="command palette" className={SURFACE}>
        {/* The search field clears a query on Escape but still lets the key travel on and close the dialog, so a non-empty query keeps the key here. */}
        <view
          className="flex flex-col"
          {...keyDown((event) => {
            if (event.key === "Escape" && props.state.paletteQuery !== "") event.stopPropagation();
          })}
        >
          <Autocomplete
            inputValue={props.state.paletteQuery}
            onInputChange={props.actions.setPaletteQuery}
          >
            <SearchField aria-label="command search" autoFocus>
              <Input placeholder="run a console command" className={FIELD} />
            </SearchField>
            <Menu
              aria-label="console commands"
              onAction={(key) => props.actions.runCommand(String(key))}
              renderEmptyState={() => "no matching console commands"}
              className="flex flex-col data-[focus-within]:underline"
            >
              {PALETTE_ITEMS.map((item) => (
                <MenuItem key={item.id} id={item.id} textValue={item.label} className="px-1">
                  {item.label}
                </MenuItem>
              ))}
            </Menu>
          </Autocomplete>
        </view>
      </Dialog>
    </Modal>
  );
}

function ConfirmationDialog({ actions }: { readonly actions: AgentConsoleActions }): ReactElement {
  return (
    <Modal isDismissable>
      <Dialog aria-label="confirm run" className={SURFACE}>
        <Heading slot="title" level={2} className="font-bold text-primary">
          save the current run note
        </Heading>
        <text>save this note?</text>
        <view className="flex flex-row gap-1">
          <Button aria-label="confirm save" onPress={actions.confirmDialog} className={BUTTON}>
            save
          </Button>
          <Button aria-label="cancel save" slot="close" className={BUTTON}>
            cancel
          </Button>
        </view>
      </Dialog>
    </Modal>
  );
}

interface OutputPanelProps {
  readonly state: AgentConsoleState;
  readonly transcript: TranscriptStore;
  readonly actions: AgentConsoleActions;
  readonly viewport: Viewport;
  readonly outputRows: number;
  readonly note: RefObject<DirectHandle | null>;
  readonly onNoteFocus: (focused: boolean) => void;
}

/** Which sections the rows left under the header allow, in priority order. */
function plan(viewport: Viewport, outputRows: number) {
  const compact = viewport.columns < COMPACT_BREAKPOINT;
  const summaryRows = outputRows >= 2 && !compact ? 2 : outputRows > 0 ? 1 : 0;
  let remaining = Math.max(0, outputRows) - summaryRows;
  const desired = compact ? 9 : 8;
  const workspaceRows =
    remaining >= desired ? desired : remaining >= MIN_WORKSPACE_ROWS ? remaining : 0;
  const codeRows = 3;
  const code = !compact && workspaceRows > 0 && remaining >= codeRows + workspaceRows + 1;
  if (code) remaining -= codeRows;
  const workspace = workspaceRows > 0 && remaining >= workspaceRows;
  if (workspace) remaining -= workspaceRows;
  const activity = viewport.columns >= NARROW_BREAKPOINT && remaining >= ACTIVITY_RENDER_ROWS;
  if (activity) remaining -= ACTIVITY_RENDER_ROWS;
  const status = !compact && remaining > 0;
  return { compact, workspaceRows, summaryRows, codeRows, code, workspace, activity, status };
}

function OutputPanel(props: OutputPanelProps): ReactElement {
  const { state, transcript, viewport, outputRows } = props;
  const layout = plan(viewport, outputRows);
  return (
    <view
      className={`flex flex-col w-full overflow-clip h-[${String(outputRows)}rem]`}
      {...role("region", "agent output")}
    >
      {layout.summaryRows > 0 ? (
        <Markdown
          label="run summary"
          source={
            layout.compact
              ? "**run** is ready"
              : "**latest run** is ready\nstreaming output is retained by key"
          }
          className={`h-[${String(layout.summaryRows)}rem] overflow-clip`}
        />
      ) : null}
      {layout.code ? (
        <CodeBlock
          label="run command"
          language="typescript"
          code={'await run({\n  target: "release",\n});'}
          maxLines={layout.codeRows}
          className={`h-[${String(layout.codeRows)}rem] overflow-clip`}
        />
      ) : null}
      {layout.workspace ? (
        <Workspace
          transcript={transcript}
          actions={props.actions}
          state={state}
          viewport={viewport}
          workspaceRows={layout.workspaceRows}
          note={props.note}
          onNoteFocus={props.onNoteFocus}
        />
      ) : null}
      {layout.activity ? <ActivityList /> : null}
      {layout.status ? (
        <StatusBar
          label="run status"
          className="h-[1rem] overflow-clip"
          items={[
            { label: "state", value: state.status },
            { label: "entries", value: state.streamEntries },
            { label: "trimmed", value: state.streamTrimmed },
            { label: "rows", value: ACTIVITY_COUNT },
          ]}
        />
      ) : null}
    </view>
  );
}

interface WorkspaceProps {
  readonly transcript: TranscriptStore;
  readonly actions: AgentConsoleActions;
  readonly state: AgentConsoleState;
  readonly viewport: Viewport;
  readonly workspaceRows: number;
  readonly note: RefObject<DirectHandle | null>;
  readonly onNoteFocus: (focused: boolean) => void;
}

function Workspace(props: WorkspaceProps): ReactElement {
  const { viewport, workspaceRows } = props;
  const leftBasis = viewport.columns < NARROW_BREAKPOINT ? 35 : 50;
  const { entries, trimmed } = props.transcript.snapshot;
  return (
    <view className={`flex flex-row w-full overflow-clip h-[${String(workspaceRows)}rem]`}>
      <view className={`flex flex-col shrink-0 overflow-clip w-[${String(leftBasis)}%]`}>
        <RunJobs
          state={props.state}
          actions={props.actions}
          narrow={viewport.columns < NARROW_TABLE_BREAKPOINT}
        />
        <RunNote
          state={props.state}
          actions={props.actions}
          rows={workspaceRows >= 9 ? 3 : workspaceRows >= 8 ? 2 : 1}
          note={props.note}
          onFocus={props.onNoteFocus}
          narrow={viewport.columns < NARROW_BREAKPOINT}
        />
      </view>
      <AgentStream
        label="agent transcript"
        emptyLabel="no streamed output yet"
        entries={entries}
        trimmed={trimmed}
        rows={workspaceRows}
        className={`flex-1 min-w-0 overflow-clip h-[${String(workspaceRows)}rem]`}
      />
    </view>
  );
}

function RunJobs(props: {
  readonly state: AgentConsoleState;
  readonly actions: AgentConsoleActions;
  readonly narrow: boolean;
}): ReactElement {
  const selected = props.state.selectedJob === null ? [] : [String(props.state.selectedJob)];
  return (
    <Table
      aria-label="run jobs"
      selectionMode="single"
      selectionBehavior="replace"
      selectedKeys={selected}
      onSelectionChange={(keys) => {
        const [first] = keys === "all" ? [] : keys;
        if (first !== undefined) props.actions.selectJob(Number(first));
      }}
      dependencies={[props.narrow]}
      className="flex flex-col h-[5rem] overflow-clip"
    >
      <TableHeader>
        <Column id="job" isRowHeader className="px-1 font-bold">
          job
        </Column>
        {props.narrow ? null : (
          <Column id="state" className="px-1 font-bold">
            state
          </Column>
        )}
        {props.narrow ? null : (
          <Column id="age" className="px-1 font-bold">
            age
          </Column>
        )}
      </TableHeader>
      <TableBody>
        {JOBS.map((job) => (
          <Row key={job.id} id={job.id}>
            <Cell>{job.job}</Cell>
            {props.narrow ? null : <Cell>{job.state}</Cell>}
            {props.narrow ? null : <Cell>{job.age}</Cell>}
          </Row>
        ))}
      </TableBody>
    </Table>
  );
}

function RunNote(props: {
  readonly state: AgentConsoleState;
  readonly actions: AgentConsoleActions;
  readonly rows: number;
  readonly note: RefObject<DirectHandle | null>;
  readonly onFocus: (focused: boolean) => void;
  readonly narrow: boolean;
}): ReactElement {
  const { actions } = props;
  return (
    <>
      <TextField
        aria-label="run note"
        value={props.state.note}
        onChange={actions.setNote}
        onFocusChange={props.onFocus}
        onKeyDown={(event) => {
          if (event.key === "Escape") actions.cancelNote();
          else if (event.key.toLowerCase() === "s" && event.modifiers.includes("ctrl")) {
            actions.saveNote();
          } else event.continuePropagation();
        }}
        className="flex flex-col"
      >
        <TextArea
          ref={props.note}
          placeholder="write a note"
          className={`${FIELD} overflow-clip h-[${String(props.rows)}rem]`}
        />
      </TextField>
      <view className="flex flex-row gap-1 h-[1rem] overflow-clip">
        <Button aria-label="save run note" onPress={actions.saveNote} className={BUTTON}>
          {props.narrow ? "S" : "save"}
        </Button>
        <Button aria-label="cancel run note" onPress={actions.cancelNote} className={BUTTON}>
          {props.narrow ? "C" : "cancel"}
        </Button>
      </view>
    </>
  );
}

const ACTIVITY = Array.from({ length: ACTIVITY_COUNT }, (_, index) => ({
  id: `activity-${String(index)}`,
  text: `activity ${String(index + 1)}: worker ${String(index % 16)} ready`,
}));

/** 10,000 rows, of which the virtualizer mounts the few near the viewport. */
function ActivityList(): ReactElement {
  return (
    <Virtualizer>
      <ListBox
        aria-label="activity list"
        items={ACTIVITY}
        className={`flex flex-col overflow-y-auto h-[${String(ACTIVITY_RENDER_ROWS)}rem]`}
        renderEmptyState={() => "no activity rows"}
      >
        {(item) => <ListBoxItem id={item.id}>{item.text}</ListBoxItem>}
      </ListBox>
    </Virtualizer>
  );
}
