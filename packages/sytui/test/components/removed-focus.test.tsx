import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { GridList, GridListItem } from "../../src/components/grid-list/index.ts";
import { Cell } from "../../src/components/table/cell.ts";
import { Column } from "../../src/components/table/column.ts";
import { Row } from "../../src/components/table/row.ts";
import { Table } from "../../src/components/table/table.ts";
import { TableBody } from "../../src/components/table/table-body.ts";
import { TableHeader } from "../../src/components/table/table-header.ts";
import { Tag, TagGroup, TagList } from "../../src/components/tag-group/index.ts";
import { Tree, TreeItem, TreeItemContent } from "../../src/components/tree/index.ts";
import { between, focusedText, mountList } from "./list-support.ts";
import { unmountAll } from "./support.ts";

const NAMES = ["Ann", "Bob", "Cy"] as const;

const builds: readonly (readonly [string, (names: readonly string[]) => ReactElement])[] = [
  [
    "GridList",
    (names) =>
      h(
        GridList,
        { "aria-label": "People" },
        ...names.map((name) => h(GridListItem, { id: name, key: name }, name)),
      ),
  ],
  [
    "TagGroup",
    (names) =>
      h(
        TagGroup,
        { "aria-label": "People" },
        h(TagList, null, ...names.map((name) => h(Tag, { id: name, key: name }, name))),
      ),
  ],
  [
    "Table",
    (names) =>
      h(
        Table,
        { "aria-label": "People" },
        h(TableHeader, null, h(Column, { id: "name", isRowHeader: true }, "Name")),
        h(
          TableBody,
          null,
          ...names.map((name) => h(Row, { id: name, key: name }, h(Cell, null, name))),
        ),
      ),
  ],
  [
    "Tree",
    (names) =>
      h(
        Tree,
        { "aria-label": "People" },
        ...names.map((name) =>
          h(TreeItem, { id: name, key: name, textValue: name }, h(TreeItemContent, null, name)),
        ),
      ),
  ],
];

describe("removing the focused row", () => {
  afterEach(unmountAll);

  it.each(builds)("%s moves focus to the next row", async (_name, build) => {
    const view = await mountList(build(NAMES));
    await view.user.keyboard("{Tab}{Tab}");
    await view.user.keyboard("{ArrowDown}{ArrowRight}");
    const before = focusedText();
    await view.rerender(between(build(NAMES.filter((name) => !before.includes(name)))));
    expect(before).toContain("Bob");
    expect(focusedText()).toContain("Cy");
  });

  it.each(builds)("%s moves focus back when the last row goes", async (_name, build) => {
    const view = await mountList(build(NAMES));
    await view.user.keyboard("{Tab}{Tab}{End}");
    expect(focusedText()).toContain("Cy");
    await view.rerender(between(build(["Ann", "Bob"])));
    expect(focusedText()).toContain("Bob");
  });
});
