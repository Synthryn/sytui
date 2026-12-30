import { createElement, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { DirectPointerEvent, DirectPressEvent } from "../src/direct-event-types.ts";
import { ListBox, ListBoxItem, TextArea, TextField, Input } from "../src/components/index.ts";
import { render, type RenderResult } from "../src/testing.ts";

interface Selection {
  readonly cursor: number;
  readonly selectionStart: number;
  readonly selectionEnd: number;
}

let mounted: RenderResult | null = null;
let selection: Selection | null = null;
let value = "";

function Field(props: { readonly initial: string; readonly className?: string }): ReactElement {
  const [text, setText] = useState(props.initial);
  value = text;
  return createElement("input", {
    id: "in",
    className: props.className ?? "w-[20ch]",
    value: text,
    onChange: setText,
    onSelectionChange: (event: Selection) => {
      selection = event;
    },
  });
}

async function mount(element: ReactElement, columns = 40, rows = 10): Promise<RenderResult> {
  selection = null;
  mounted = await render(element, { columns, rows });
  return mounted;
}

const picked = (): string =>
  selection === null ? "" : value.slice(selection.selectionStart, selection.selectionEnd);

const firstRow = (text: string): string => text.split("\n")[0]?.trim() ?? "";
const columnIn = (row: string | undefined, text: string): number => row?.indexOf(text) ?? 0;
const firstWord = (row: string | undefined, from: number): string =>
  row?.slice(from).trim().split(" ")[0] ?? "";
const rowAfter = (rows: readonly string[], top: number, text: string): number =>
  rows.findIndex((line, index) => index > top && line.includes(text));

const clicks = (event: DirectPointerEvent | DirectPressEvent): string =>
  "clickCount" in event ? ` x${String(event.clickCount)}` : "";
const selectedKeys = (next: "all" | Set<string | number>): string[] =>
  next === "all" ? ["all"] : [...next].map(String).toSorted();

describe("pointer in a text input", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it("places the caret at the clicked character", async () => {
    const { user } = await mount(createElement(Field, { initial: "hello brave world" }));
    await user.pointer({ column: 6, row: 0 });
    expect(selection?.cursor).toBe(6);
    await user.keyboard("|");
    expect(value).toBe("hello |brave world");
  });

  it("places it at the clicked character of centred text, also after typing", async () => {
    const { user, frame } = await mount(
      createElement(Field, { initial: "hello brave", className: "w-[30ch] text-center" }),
    );
    await user.pointer({ column: columnIn(frame().split("\n")[0], "brave"), row: 0 });
    await user.keyboard("very ");
    expect(value).toBe("hello very brave");
    await user.pointer({ column: columnIn(frame().split("\n")[0], "brave"), row: 0 });
    expect(selection?.cursor).toBe(11);
  });

  it("places it at the end past the end of the text", async () => {
    const { user } = await mount(createElement(Field, { initial: "hello" }));
    await user.keyboard("{Home}");
    await user.pointer({ column: 15, row: 0 });
    expect(selection?.cursor).toBe(5);
  });

  it("selects by dragging, forward and backward, and typing replaces it", async () => {
    const { user } = await mount(createElement(Field, { initial: "hello brave world" }));
    await user.pointer({ column: 6, row: 0, action: "drag", to: { column: 11, row: 0 } });
    expect(picked()).toBe("brave");
    await user.pointer({ column: 11, row: 0, action: "drag", to: { column: 0, row: 0 } });
    expect(picked()).toBe("hello brave");
    expect(selection?.cursor).toBe(0);
    await user.keyboard("X");
    expect(value).toBe("X world");
  });

  it("selects a word on a double click and the line on a triple click", async () => {
    const { user } = await mount(createElement(Field, { initial: "hello brave world" }));
    await user.pointer({ column: 8, row: 0, clickCount: 2 });
    expect(picked()).toBe("brave");
    await user.pointer({ column: 8, row: 0, clickCount: 3 });
    expect(picked()).toBe("hello brave world");
  });

  it("grows by words when a double click is dragged", async () => {
    const { user } = await mount(createElement(Field, { initial: "one two three four" }));
    await user.pointer({
      column: 5,
      row: 0,
      action: "drag",
      clickCount: 2,
      to: { column: 10, row: 0 },
    });
    expect(picked()).toBe("two three");
    await user.pointer({
      column: 5,
      row: 0,
      action: "drag",
      clickCount: 2,
      to: { column: 1, row: 0 },
    });
    expect(picked()).toBe("one two");
  });

  it("does not count two separate clicks as a double click", async () => {
    const { user } = await mount(createElement(Field, { initial: "hello brave world" }));
    await user.pointer({ column: 8, row: 0 });
    await user.pointer({ column: 8, row: 0 });
    expect(picked()).toBe("");
    expect(selection?.cursor).toBe(8);
  });

  it("extends from the caret on Shift+click", async () => {
    const { user } = await mount(createElement(Field, { initial: "hello brave world" }));
    await user.pointer({ column: 6, row: 0 });
    await user.pointer({ column: 11, row: 0, modifiers: ["shift"] });
    expect(picked()).toBe("brave");
    await user.pointer({ column: 0, row: 0, modifiers: ["shift"] });
    expect(picked()).toBe("hello ");
  });

  it("lands on whole characters among wide ones and emoji", async () => {
    // 你 0-1, 好 2-3, a 4, 👩‍👩‍👧 5-6, b 7
    const { user } = await mount(createElement(Field, { initial: "你好a👩‍👩‍👧b" }));
    const at = async (column: number): Promise<number | undefined> => {
      await user.pointer({ column, row: 0 });
      return selection?.cursor;
    };
    expect(await at(4)).toBe(2);
    expect(await at(2)).toBe(1);
    expect(await at(3)).toBe(2);
    expect(await at(5)).toBe(3);
    expect(await at(7)).toBe(3 + "👩‍👩‍👧".length);
    await user.pointer({ column: 3, row: 0, clickCount: 2 });
    // 好 is under the pointer although the caret would go after it.
    expect(picked()).toBe("你好");
  });

  it("maps a scrolled field and scrolls when dragged past its edge", async () => {
    const text = "abcdefghijklmnopqrstuvwxyz";
    const { user, frame } = await mount(
      createElement(Field, { initial: text, className: "w-[10ch]" }),
    );
    await user.keyboard("{End}");
    const shown = firstRow(frame());
    const first = text.indexOf(shown);
    expect(first).toBeGreaterThan(10);
    await user.pointer({ column: 2, row: 0 });
    expect(selection?.cursor).toBe(first + 2);
  });

  it("scrolls a field while a drag stays past its edge", async () => {
    const text = "abcdefghijklmnopqrstuvwxyz";
    const { user, frame } = await mount(
      createElement(
        "div",
        { className: "pl-[6ch]" },
        createElement(Field, { initial: text, className: "w-[10ch]" }),
      ),
    );
    await user.keyboard("{End}");
    const first = text.indexOf(firstRow(frame()));
    expect(first).toBeGreaterThan(10);
    // From cell 5 of the field to 4 cells left of it: the start is text that was scrolled away.
    await user.pointer({ column: 11, row: 0, action: "drag", to: { column: 2, row: 0 } });
    expect(selection).toMatchObject({
      selectionStart: first - 4,
      selectionEnd: first + 5,
      cursor: first - 4,
    });
  });

  it("keeps selecting while a drag is held past the edge", async () => {
    const { user } = await mount(
      createElement(
        "div",
        { className: "pl-[30ch]" },
        createElement(Field, { initial: "abcdefghijklmnopqrstuvwxyz", className: "w-[10ch]" }),
      ),
    );
    await user.keyboard("{End}");
    await user.pointer({ column: 36, row: 0, action: "down" });
    await user.pointer({ column: 27, row: 0, action: "move" });
    const reached = Number(selection?.selectionStart);
    // No further report arrives: the selection still grows.
    await expect.poll(() => selection?.selectionStart).toBeLessThan(reached);
    await user.pointer({ column: 27, row: 0, action: "up" });
  });

  it("works in a TextField's padding and border", async () => {
    function Name(): ReactElement {
      const [text, setText] = useState("hello brave");
      value = text;
      return createElement(
        TextField,
        { value: text, onChange: setText, "aria-label": "name" },
        createElement(Input, {
          onSelectionChange: (event: Selection) => {
            selection = event;
          },
        }),
      );
    }
    const { user, frame } = await mount(createElement(Name));
    const rows = frame().split("\n");
    const row = rows.findIndex((line) => line.includes("hello brave"));
    const column = columnIn(rows[row], "hello brave");
    await user.pointer({ column: column + 6, row });
    expect(selection?.cursor).toBe(6);
    await user.pointer({ column: column - 1, row });
    expect(selection?.cursor).toBe(0);
  });

  it("maps wrapped rows, short rows and rows below the text of a TextArea", async () => {
    const text = "alpha bravo charlie delta\n\nshort\nlast line here";
    function Area(): ReactElement {
      const [now, setNow] = useState(text);
      value = now;
      return createElement(TextArea, {
        value: now,
        onChange: setNow,
        "aria-label": "area",
        className: "w-[16ch] h-[10lh]",
        onSelectionChange: (event: Selection) => {
          selection = event;
        },
      });
    }
    const { user, frame } = await mount(createElement(Area), 40, 14);
    const rows = frame().split("\n");
    const top = rows.findIndex((line) => line.includes("alpha"));
    const left = columnIn(rows[top], "alpha");
    const caret = async (column: number, row: number): Promise<number | undefined> => {
      await user.pointer({ column: left + column, row: top + row });
      return selection?.cursor;
    };
    const wrapped = firstWord(rows[top + 1], left);
    const second = text.indexOf(wrapped, 6);
    expect(await caret(2, 0)).toBe(2);
    expect(await caret(2, 1)).toBe(second + 2);
    const blank = rowAfter(rows, top, "short") - 1 - top;
    expect(await caret(5, blank)).toBe(text.indexOf("\n\n") + 1);
    expect(await caret(11, blank + 1)).toBe(text.indexOf("short") + 5);
    await user.pointer({ column: left + 2, row: top + blank + 1, clickCount: 3 });
    expect(picked()).toBe("short");
    await user.pointer({
      column: left + 1,
      row: top,
      action: "drag",
      to: { column: left + 3, row: top + blank + 1 },
    });
    expect(picked()).toBe(text.slice(1, text.indexOf("short") + 3));
  });
});

describe("pointer events", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it("carry modifiers and the click count", async () => {
    const seen: string[] = [];
    const log = (event: DirectPointerEvent | DirectPressEvent): void => {
      seen.push(`${event.type} ${event.modifiers.join("+")}${clicks(event)}`);
    };
    const { user } = await mount(
      createElement(
        "view",
        { className: "w-[10ch] h-[1lh]", onPointerDown: log, onPointerUp: log, onPress: log },
        createElement("text", null, "target"),
      ),
    );
    await user.pointer({ column: 1, row: 0, modifiers: ["ctrl", "alt"], clickCount: 2 });
    expect(seen).toEqual([
      "pointerdown alt+ctrl x1",
      "pointerup alt+ctrl x1",
      "press alt+ctrl",
      "pointerdown alt+ctrl x2",
      "pointerup alt+ctrl x2",
      "press alt+ctrl",
    ]);
  });

  it("extend and toggle a ListBox selection", async () => {
    let keys: string[] = [];
    const { user, getByText } = await mount(
      createElement(
        ListBox,
        {
          "aria-label": "list",
          selectionMode: "multiple",
          selectionBehavior: "replace",
          onSelectionChange: (next: "all" | Set<string | number>) => {
            keys = selectedKeys(next);
          },
        },
        ...["a", "b", "c", "d"].map((id) =>
          createElement(ListBoxItem, { key: id, id, textValue: `item-${id}` }, `item-${id}`),
        ),
      ),
    );
    await user.pointer({ target: getByText("item-a") });
    await user.pointer({ target: getByText("item-c"), modifiers: ["shift"] });
    expect(keys).toEqual(["a", "b", "c"]);
    await user.pointer({ target: getByText("item-b"), modifiers: ["ctrl"] });
    expect(keys).toEqual(["a", "c"]);
  });
});

describe("wheel over a TextArea", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it("scrolls the text and leaves the value alone", async () => {
    const text = Array.from({ length: 12 }, (_, line) => `line ${String(line)}`).join("\n");
    const view = await render(
      createElement(TextArea, { defaultValue: text, className: "h-[96px]" }),
      {
        columns: 30,
        rows: 10,
        scrollFeel: { notchRows: 1, animate: false },
      },
    );
    mounted = view;
    // Focused at mount, so the view starts where the caret is: at the end of the value.
    const line = view.getByText("line 11");
    await view.user.scroll(line, -3);
    expect(view.frame()).not.toContain("line 11");
    expect(view.frame()).toContain("line 5");
    await view.user.scroll(view.getByText("line 5"), 3);
    expect(view.frame()).toContain("line 11");
  });
});
