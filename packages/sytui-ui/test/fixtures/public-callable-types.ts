import {
  Button,
  Chart,
  CommandPalette,
  DataGrid,
  Grid,
  GridItem,
  Editor,
  Panel,
  ProcessView,
  Slider,
  TerminalSurface,
  Text,
  createActionRegistry,
  dataGridColumnIdForAction,
  type DataGridColumnDefinition,
  type DataGridColumnState,
} from "../../dist/index.js";

Button({ label: "Open", commandId: "open" });
Chart({ points: [], maxValue: 10 });
CommandPalette({ items: [], query: "" });
const recipeActions = createActionRegistry();
recipeActions.register("project.build", () => undefined);
CommandPalette({
  open: true,
  items: [{ id: "project.build", label: "Build project", commandId: "project.build" }],
});
Panel({ label: "status", children: Text({ text: "ready" }) });
Editor({ label: "message", value: "draft" });
Slider({ label: "volume", value: 50, min: 0, max: 100 });
ProcessView({ status: "idle", columns: 80 });
TerminalSurface({ state: "closed", columns: 80, rows: 24 });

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

const typoButton = { label: "Open", commmandId: "open" };
// @ts-expect-error Exported component callables reject misspelled variable keys.
Button(typoButton);

const typoChart = { points: [], maxVlaue: 10 };
// @ts-expect-error Every catalogue callable shares the closed public boundary.
Chart(typoChart);

const typoPalette = { items: [], query: "", selecctedId: "first" };
// @ts-expect-error Catalogue callables reject unknown keys on variables too.
CommandPalette(typoPalette);

const typoEditor = { label: "message", valu: "draft" };
// @ts-expect-error Every public component callable rejects unknown variable keys.
Editor(typoEditor);

const typoSlider = { label: "volume", valu: 50 };
// @ts-expect-error Every public component callable rejects unknown variable keys.
Slider(typoSlider);

const typoProcess = { statuz: "idle" };
// @ts-expect-error Every public component callable rejects unknown variable keys.
ProcessView(typoProcess);

const typoTerminal = { statuz: "closed" };
// @ts-expect-error Every public component callable rejects unknown variable keys.
TerminalSurface(typoTerminal);
