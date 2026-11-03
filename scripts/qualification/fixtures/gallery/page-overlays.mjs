// Page 8: Menu, ContextMenu, Select (open), Popover, Toast.
import { ContextMenu, Menu, Popover, Text, Toast } from "sytui/ui";
import { caption, column, row } from "./util.mjs";

const MENU = [
  { id: "open", label: "Open" },
  { id: "rename", label: "Rename", description: "F2" },
  { id: "sep", separator: true },
  { id: "pin", label: "Pin", kind: "checkbox", checked: true },
  { id: "delete", label: "Delete", disabled: true },
];

export const overlaysPage = {
  title: "8 Menu, ContextMenu, Popover, Toast",
  render: () => [
    row(
      [
        column([
          caption("menu"),
          Menu({
            label: "File menu",
            items: MENU,
            selectedId: "rename",
            columns: 28,
            style: { layout: { width: { kind: "cells", value: 28 } } },
          }),
        ]),
        column([
          caption("context menu"),
          ContextMenu({
            label: "Context",
            items: MENU.slice(0, 3),
            columns: 24,
            style: { layout: { width: { kind: "cells", value: 24 } } },
          }),
        ]),
      ],
      4,
    ),
    Popover({
      label: "Details",
      open: true,
      layer: "popover",
      columns: 30,
      placementColumn: 4,
      placementRow: 16,
      description: "Build #128",
      children: [Text({ text: "Passed in 12s" })],
    }),
    Toast({
      tone: "success",
      title: "Deployed",
      message: "release 2.4 is live",
      columns: 40,
      layer: "chrome",
      placementColumn: 50,
      placementRow: 18,
    }),
    Toast({
      tone: "danger",
      title: "Failed",
      message: "build 129 failed",
      columns: 40,
      layer: "chrome",
      dismissible: true,
      placementColumn: 50,
      placementRow: 25,
    }),
  ],
};
