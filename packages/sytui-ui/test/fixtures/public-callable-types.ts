import {
  Button,
  CodeBlock,
  Chart,
  CommandPalette,
  DataGrid,
  Diff,
  DocumentEditor,
  DocumentEditorView,
  Grid,
  GridItem,
  Editor,
  Markdown,
  Panel,
  ProcessView,
  Sheet,
  ScrollArea,
  Slider,
  Spacer,
  TerminalSurface,
  TerminalSurfaceController,
  Text,
  Tooltip,
  Transcript,
  DocumentEditorController,
  MarkdownController,
  TranscriptController,
  VirtualizationController,
  TooltipTimingController,
  createActionRegistry,
  dataGridColumnIdForAction,
  type DataGridColumnDefinition,
  type DataGridColumnState,
} from "../../dist/index.js";
import { jsx } from "@sytui/jsx";
import type {
  VirtualizationMeasuredCommit,
  VirtualizationMeasuredTarget,
} from "@sytui/controllers";

Button({ label: "Open", commandId: "open" });
CodeBlock({ code: "const ready = true;", language: "ts", columns: 80 });
Chart({ points: [], maxValue: 10 });
Diff({ source: "@@ -1 +1 @@\n-old\n+new", columns: 80 });
CommandPalette({ items: [], query: "" });
const recipeActions = createActionRegistry();
recipeActions.register("project.build", () => undefined);
CommandPalette({
  open: true,
  items: [{ id: "project.build", label: "Build project", commandId: "project.build" }],
});
Panel({ label: "status", children: Text({ text: "ready" }) });
Editor({ label: "message", value: "draft" });
const documentEditorController = new DocumentEditorController("draft");
DocumentEditor({ controller: documentEditorController });
DocumentEditorView({ controller: documentEditorController });
Markdown({ source: "# ready" });
Sheet({ label: "details", open: true, columns: 80 });
Slider({ label: "volume", value: 50, min: 0, max: 100 });
Spacer({ className: "grow" });
ProcessView({ status: "idle", columns: 80 });
TerminalSurface({ state: "closed", columns: 80, rows: 24 });
const terminalSurfaceController = new TerminalSurfaceController({
  state: "closed",
  columns: 80,
  rows: 24,
});
TerminalSurface({ controller: terminalSurfaceController });
const tooltipTimingController = new TooltipTimingController();
Tooltip({ id: "tip", content: "details", columns: 80, controller: tooltipTimingController });
const markdownController = new MarkdownController();
Markdown({ controller: markdownController, chunks: ["ready"] });
const transcriptController = new TranscriptController({
  entries: [{ id: "turn-1", content: "ready", kind: "plain" }],
});
Transcript({ controller: transcriptController, columns: 80 });

const proseScrollController = new VirtualizationController({
  itemCount: 180,
  viewportSize: 80,
  offset: 55,
});
ScrollArea({ controller: proseScrollController, children: Text({ text: "prose" }) });

function renderCommittedScroll(
  commit: VirtualizationMeasuredCommit,
  target: VirtualizationMeasuredTarget,
): void {
  ScrollArea({
    measuredScroll: {
      controller: new VirtualizationController({ itemCount: 0, viewportSize: 1 }),
      commit,
      target,
    },
    children: Text({ text: "measured prose" }),
  });
}

declare const appliedCommit: VirtualizationMeasuredCommit;
declare const measuredTarget: VirtualizationMeasuredTarget;
renderCommittedScroll(appliedCommit, measuredTarget);
Transcript({
  id: "1",
  measuredScroll: {
    controller: new VirtualizationController({ itemCount: 0, viewportSize: 1 }),
    commit: appliedCommit,
    target: measuredTarget,
  },
});

const gridColumns: readonly DataGridColumnDefinition[] = [
  { id: "name", label: "Name", width: "content", resizable: true },
  { id: "state", label: "State", width: "flex" },
];
const gridState: DataGridColumnState = {
  kind: "data-grid-column-state",
  order: ["state", "name"],
  visibility: {},
  widths: {},
  pinning: {},
};
DataGrid({
  columns: gridColumns,
  rows: [{ id: "build", cells: ["build", "ready"] }],
  columnState: gridState,
});
Grid({
  label: "dashboard",
  columns: [{ kind: "fraction", weight: 1 }],
  rows: [1],
  viewportColumns: 20,
  items: [GridItem({ row: 1, column: 1, children: Text({ text: "ready" }) })],
});
dataGridColumnIdForAction(
  {
    nodeId: "1",
    actionId: "2",
    commandId: "data-grid.column.resize",
    inputRoute: "programmatic",
  },
  gridColumns,
);

// @ts-expect-error Exported component callables reject misspelled literal keys.
Button({ label: "Open", commmandId: "open" });

// @ts-expect-error JSX's reserved key is not a direct catalogue prop.
Button({ label: "Open", key: "open" });

// @ts-expect-error JSX factories still reject reserved keys inside component props.
jsx(Button, { label: "Open", key: "open" });

const typoButton = { label: "Open", commmandId: "open" };
// @ts-expect-error Exported component callables reject misspelled variable keys.
Button(typoButton);

const typoChart = { points: [], maxVlaue: 10 };
// @ts-expect-error Every catalogue callable shares the closed public boundary.
Chart(typoChart);

const typoCodeBlock = { cod: "const ready = true;" };
// @ts-expect-error Public component callables reject unknown variable keys.
CodeBlock(typoCodeBlock);

const typoDiff = { sourc: "@@ -1 +1 @@" };
// @ts-expect-error Public component callables reject unknown variable keys.
Diff(typoDiff);

const typoPalette = { items: [], query: "", selecctedId: "first" };
// @ts-expect-error Catalogue callables reject unknown keys on variables too.
CommandPalette(typoPalette);

const typoEditor = { label: "message", valu: "draft" };
// @ts-expect-error Every public component callable rejects unknown variable keys.
Editor(typoEditor);

const typoDocumentEditor = { controller: documentEditorController, labell: "draft" };
// @ts-expect-error Public component callables reject unknown variable keys.
DocumentEditor(typoDocumentEditor);

const typoMarkdown = { sourc: "# ready" };
// @ts-expect-error Public component callables reject unknown variable keys.
Markdown(typoMarkdown);

const typoSheet = { label: "details", open: true, columnz: 80 };
// @ts-expect-error Public component callables reject unknown variable keys.
Sheet(typoSheet);

const typoSlider = { label: "volume", valu: 50 };
// @ts-expect-error Every public component callable rejects unknown variable keys.
Slider(typoSlider);

const typoProcess = { statuz: "idle" };
// @ts-expect-error Every public component callable rejects unknown variable keys.
ProcessView(typoProcess);

const typoTerminal = { statuz: "closed" };
// @ts-expect-error Every public component callable rejects unknown variable keys.
TerminalSurface(typoTerminal);

const typoTooltip = { id: "tip", content: "details", colums: 80 };
// @ts-expect-error Public component callables reject unknown variable keys.
Tooltip(typoTooltip);

const typoTranscript = { entrie: [], columns: 80 };
// @ts-expect-error Public component callables reject unknown variable keys.
Transcript(typoTranscript);

const typoGrid = { label: "dashboard", columnz: [{ kind: "fraction", weight: 1 }] };
// @ts-expect-error Public component callables reject unknown variable keys.
Grid(typoGrid);
