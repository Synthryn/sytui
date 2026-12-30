// Runs in the PTY of pixel-alignment-pty.test.mjs: two tables and vertical tabs, left on screen.
import { createElement as h } from "react";
import {
  Cell,
  Column,
  Row,
  Tab,
  TabList,
  TabPanel,
  Table,
  TableBody,
  TableHeader,
  Tabs,
  componentThemeCss,
  run,
} from "@synthryn/sytui";

const table = (size) =>
  h(
    Table,
    { "aria-label": size, size, className: "w-[30ch]" },
    h(TableHeader, null, h(Column, { id: "name" }, "Name")),
    h(
      TableBody,
      null,
      ...["Hxx", "HxH", "xHx"].map((name) => h(Row, { key: name, id: name }, h(Cell, null, name))),
    ),
  );

const app = run(
  h(
    "div",
    { className: "flex flex-col size-full bg-background text-foreground" },
    table("default"),
    table("large"),
    h(
      Tabs,
      { orientation: "vertical" },
      h(TabList, { "aria-label": "sections" }, h(Tab, { id: "a" }, "Hxx")),
      h(TabPanel, { id: "a", className: "w-[10ch]" }, "Hxx"),
    ),
  ),
  { tailwind: { theme: componentThemeCss() } },
);
await app.waitUntilExit();
