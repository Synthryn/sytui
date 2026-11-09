// Page 5: Tabs, List, Table, DataGrid.
import { DataGrid, List, Table, Tabs, Text } from "sytui/ui";
import { column, row } from "./util.mjs";

const LIST = [
  { id: "core", label: "core", description: "renderer and contracts" },
  { id: "ui", label: "ui", description: "component catalogue" },
  { id: "docs", label: "docs", description: "guides", disabled: true },
  { id: "host", label: "host", description: "native session" },
];
const COLUMNS = [
  { id: "job", label: "Job", width: 12 },
  { id: "state", label: "State", width: 10 },
  { id: "time", label: "Time", width: 8, align: "right" },
];
const ROWS = [
  { id: "compile", cells: ["compile", "ready", "12s"] },
  { id: "tests", cells: ["tests", "running", "8s"], selected: true },
  { id: "release", cells: ["release", "queued", "--"] },
];

export const dataPage = {
  title: "5 Tabs, List, Table, DataGrid",
  render: () => [
    Tabs({
      activeId: "overview",
      columns: 60,
      items: [
        { id: "overview", label: "Overview", panel: Text({ text: "Overview panel content" }) },
        { id: "activity", label: "Activity", panel: Text({ text: "Activity" }) },
        { id: "settings", label: "Settings", panel: Text({ text: "Settings" }) },
        { id: "off", label: "Disabled", disabled: true },
      ],
    }),
    row(
      [
        List({ items: LIST, selectedId: "ui", navigation: true }),
        column([Table({ columns: COLUMNS, rows: ROWS, viewportColumns: 40, selectedId: "tests" })]),
      ],
      4,
    ),
    DataGrid({
      viewportColumns: 70,
      columns: [
        { id: "name", label: "Name", width: 20, sortable: true },
        { id: "owner", label: "Owner", width: 14 },
        { id: "status", label: "Status", width: 12 },
        { id: "score", label: "Score", width: 8, align: "right" },
      ],
      rows: [
        { id: "a", cells: { name: "alpha", owner: "ada", status: "ok", score: 91 } },
        { id: "b", cells: { name: "beta", owner: "grace", status: "warn", score: 72 } },
        { id: "c", cells: { name: "gamma", owner: "linus", status: "ok", score: 88 } },
      ],
      sortColumnId: "name",
      sortDirection: "asc",
      selectedId: "b",
    }),
  ],
};
