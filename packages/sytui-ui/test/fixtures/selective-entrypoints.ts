import { Button, Stack, Text, cx, type ButtonProps } from "../../dist/primitives.js";
import {
  DataGrid,
  List,
  Table,
  Tabs,
  type DataGridColumnDefinition,
} from "../../dist/collections.js";
import { CATALOGUE, getCatalogueContract } from "../../dist/catalogue.js";

const button: ButtonProps = { label: "Open", commandId: "open" };
Button(button);
Stack({ className: cx("col", "gap-1"), children: Text({ text: "ready" }) });
List({ items: [{ id: "one", label: "One" }] });
Table({ rows: [{ id: "one", cells: ["One"] }], columns: [{ id: "name", label: "Name" }] });
Tabs({ items: [{ id: "one", label: "One", panel: Text({ text: "One" }) }] });
const columns: readonly DataGridColumnDefinition[] = [{ id: "name", label: "Name" }];
DataGrid({ columns, rows: [{ id: "one", cells: ["One"] }] });
getCatalogueContract("Button");
void CATALOGUE;

// @ts-expect-error Selective component callables keep the closed prop contract.
Button({ label: "Open", commmandId: "open" });
