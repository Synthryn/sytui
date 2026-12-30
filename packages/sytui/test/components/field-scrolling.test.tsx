import { createElement as h, useState, type ReactElement, type ReactNode } from "react";
import type { Key } from "react-stately";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { Dialog } from "../../src/components/dialog/index.ts";
import { Form } from "../../src/components/form/index.ts";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";
import { Modal } from "../../src/components/modal/index.ts";
import { NumberField } from "../../src/components/number-field/index.ts";
import { Popover } from "../../src/components/popover/index.ts";
import { Select, SelectValue } from "../../src/components/select/index.ts";
import {
  Cell,
  Column,
  ColumnResizer,
  Row,
  Table,
  TableBody,
  TableHeader,
} from "../../src/components/table/index.ts";
import { TerminalSurface } from "../../src/components/terminal-surface/index.ts";
import { Tag, TagGroup, TagList } from "../../src/components/tag-group/index.ts";
import { Input } from "../../src/components/text-field/index.ts";
import { getFocused } from "../../src/direct-focus.ts";
import { createDirectScroll } from "../../src/direct-scroll.ts";
import { eventually } from "../support/eventually.ts";
import { mount, unmountAll } from "./support.ts";

const SIZE = { columns: 40, rows: 14 };

const items = (count: number): ReactElement[] =>
  Array.from({ length: count }, (_, index) =>
    h(ListBoxItem, { key: index, id: index }, `item ${String(index)}`),
  );

const lines = Array.from({ length: 30 }, (_, index) =>
  h("text", { key: index }, `line ${String(index)}`),
);

/** A page that scrolls, with `control` a few lines down. */
const page = (control: ReactNode): ReactElement =>
  h(
    "view",
    { className: "flex flex-col h-[13ch] overflow-y-auto", "data-testid": "page" },
    lines.slice(0, 2),
    control,
    lines.slice(2),
  );

const select = (count: number): ReactElement =>
  h(
    Select,
    { "aria-label": "pick" },
    h(Button, null, h(SelectValue)),
    h(Popover, null, h(ListBox, { className: "max-h-[5ch] overflow-y-auto" }, items(count))),
  );

describe("revealing inside an overlay", () => {
  afterEach(unmountAll);

  it.each([
    ["a long list", 30],
    ["a list its popover holds without scrolling", 4],
  ])("leaves the page where it is for %s of a Select", async (_name, count) => {
    const view = await mount(page(select(count)), SIZE);
    await view.user.keyboard("{Tab}{Tab}{Enter}");
    for (let index = 0; index < 12; index += 1) await view.user.keyboard("{ArrowDown}");
    expect(view.frame()).toContain("line 0");
  });

  it("leaves the page behind a modal dialog where it is", async () => {
    const dialog = h(
      Modal,
      { isOpen: true },
      h(
        Dialog,
        { "aria-label": "choose" },
        h(
          ListBox,
          { "aria-label": "list", autoFocus: true, className: "max-h-[5ch] overflow-y-auto" },
          items(30),
        ),
      ),
    );
    const view = await mount(page(dialog), SIZE);
    for (let index = 0; index < 12; index += 1) await view.user.keyboard("{ArrowDown}");
    expect(view.frame()).toContain("line 0");
  });
});

const ignore = (): void => undefined;

describe("End in a container that scrolls both ways", () => {
  it("does not turn sideways at the last row", () => {
    const scroll = createDirectScroll({ graph: { topModal: (): undefined => undefined } });
    const box = { column: 0, row: 0, width: 10, height: 5 };
    scroll.accept({
      geometry: {
        placements: [
          {
            node: "1",
            generation: "1",
            owner: null,
            nativeNode: "1",
            nativeOwner: null,
            clippedRect: null,
            visible: true,
            isOverlay: false,
            zIndex: 0,
            sourceOrder: 0,
            rect: box,
            contentRect: box,
            scrollOffset: { rows: 15, columns: 0 },
            scrollExtent: { width: 30, height: 20 },
          },
        ],
      },
    });
    expect(scroll.key(1n, "End")).toBe(false);
  });
});

const kindAt = (frame: string): number => (frame.split("\n")[1] ?? "").indexOf("Kind");

function table(
  onResize: (widths: ReadonlyMap<Key, number>) => void,
  column: Record<string, unknown>,
  ...header: ReactNode[]
): ReactElement {
  return h(
    Table,
    { "aria-label": "files", onResize },
    h(
      TableHeader,
      null,
      h(Column, { id: "name", ...column }, ...header, h(ColumnResizer)),
      h(Column, { id: "kind" }, "Kind"),
    ),
    h(TableBody, null, h(Row, { id: 1 }, h(Cell, null, "notes"), h(Cell, null, "text"))),
  );
}

describe("ColumnResizer header", () => {
  afterEach(unmountAll);

  it.each([
    ["an element", [h("text", { key: "t" }, "Fancy")], "Fancy"],
    ["words and a number", ["Year ", 2024], "Year 2024"],
  ])("draws %s beside the handle", async (_name, header, drawn) => {
    const view = await mount(table(ignore, { defaultWidth: 20 }, ...header), SIZE);
    expect(view.frame()).toContain(drawn);
  });

  it("draws its children, not its textValue", async () => {
    const view = await mount(table(ignore, { textValue: "sort me" }, "Shown"), SIZE);
    expect(view.frame()).toContain("Shown");
  });

  it("is no Tab stop and no part of the header's name", async () => {
    const view = await mount(table(ignore, {}, "Name"), SIZE);
    await view.user.keyboard("{Tab}{Tab}");
    expect(view.getByRole("separator", { name: "Name" })).toMatchObject({
      role: "separator",
      name: "Name",
    });
    expect(view.accessibility().nodes.filter((node) => node.role === "columnheader")[0]?.name).toBe(
      "Name",
    );
    expect(getFocused()?.getRect()?.width).toBeGreaterThan(1);
  });

  it("adds up key presses that arrive together", async () => {
    const onResize = vi.fn<(widths: ReadonlyMap<Key, number>) => void>();
    const view = await mount(table(onResize, { defaultWidth: 12 }, "Name"), SIZE);
    await view.user.keyboard("{Tab}{Tab}{ArrowUp}");
    const shiftLeft = "\u001b[1;2D";
    await view.user.feed(shiftLeft.repeat(3));
    expect(onResize.mock.calls.at(-1)?.[0].get("name")).toBe(9);
  });

  it("reports the width the column has under a percentage limit", async () => {
    const onResize = vi.fn<(widths: ReadonlyMap<Key, number>) => void>();
    const view = await mount(table(onResize, { defaultWidth: 25, minWidth: "50%" }, "Name"), SIZE);
    const target = view.getByRole("separator", { name: "Name" });
    await view.user.pointer({ target, action: "drag", to: { column: 4, row: 1 } });
    // The header row starts after the table's border; the second column after the first.
    expect(onResize.mock.calls.at(-1)?.[0].get("name")).toBe(kindAt(view.frame()) - 2);
  });
});

const numberField = (onChange: (value: number) => void): ReactElement =>
  h(
    NumberField,
    { "aria-label": "count", defaultValue: 5, onChange },
    h(Input, { autoFocus: true }),
  );

function Tags(): ReactElement {
  const [tags, setTags] = useState(["alpha"]);
  return h(
    Form,
    { "aria-label": "f", className: "flex flex-col" },
    h(Input, { "aria-label": "first" }),
    h(
      TagGroup,
      {
        "aria-label": "tags",
        onRemove: (keys: Set<Key>) => setTags((all) => all.filter((tag) => !keys.has(tag))),
      },
      h(
        TagList,
        null,
        tags.map((tag) => h(Tag, { key: tag, id: tag }, tag)),
      ),
    ),
  );
}

describe("wheel and focus in fields", () => {
  afterEach(unmountAll);

  it("steps a focused number field once for one notch of three reports", async () => {
    const onChange = vi.fn<(value: number) => void>();
    const view = await mount(numberField(onChange), SIZE);
    await view.user.scroll(view.getByRole("spinbutton"), -3);
    expect(onChange.mock.calls).toEqual([[6]]);
  });

  it("sends a Shift+wheel to the child of a terminal surface", async () => {
    const script =
      "stty raw -echo; printf '\\033[?1000h\\033[?1006hready '; dd bs=1 count=5 2>/dev/null | cat -v; sleep 5";
    const view = await mount(
      h(TerminalSurface, { command: "sh", args: ["-c", script], columns: 40, rows: 6 }),
      SIZE,
    );
    await eventually(() => expect(view.frame()).toContain("ready"));
    await view.user.feed("\u001b[<68;3;2M");
    await eventually(() => expect(view.frame()).toContain("[<68"));
  });

  it("keeps the focus on a tag list whose last tag is removed", async () => {
    const view = await mount(h(Tags), SIZE);
    await view.user.keyboard("{Tab}{Tab}{Delete}");
    expect(getFocused()?.getRect()?.row).toBeGreaterThan(0);
  });
});
