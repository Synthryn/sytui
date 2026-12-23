import { createElement, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { DirectHandle } from "../src/react/index.ts";
import { render, type RenderResult } from "../src/testing.ts";

let mounted: RenderResult | null = null;
let handle: DirectHandle | null = null;
const changes: string[] = [];
const selections: string[] = [];

function Field(props: { multiline: boolean; initial?: string }): ReactElement {
  const [value, setValue] = useState(props.initial ?? "");
  return createElement("input", {
    id: "area",
    ref: (next: DirectHandle | null) => (handle = next),
    multiline: props.multiline,
    className: "w-[160px] h-[64px]",
    value,
    onChange: (next: string) => {
      changes.push(next);
      setValue(next);
    },
    onSelectionChange: (event: { cursor: number; selectionStart: number; selectionEnd: number }) =>
      selections.push(
        `${String(event.cursor)}:${String(event.selectionStart)}-${String(event.selectionEnd)}`,
      ),
  });
}

async function mount(multiline: boolean, initial?: string): Promise<RenderResult> {
  mounted = await render(
    createElement(Field, initial === undefined ? { multiline } : { multiline, initial }),
    { columns: 30, rows: 8 },
  );
  return mounted;
}

/** Focus the input and let that be drawn: a key that arrives earlier is refused, not sent to it. */
async function focusInput(user: RenderResult["user"]): Promise<void> {
  handle?.focus();
  await user.pointer({ column: 0, row: 0, action: "move" });
}

describe("multiline input", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
    handle = null;
    changes.length = 0;
    selections.length = 0;
  });

  it("inserts a newline on Enter and keeps typing on the next line", async () => {
    const { user } = await mount(true);
    await user.type("ab");
    await user.keyboard("{Enter}");
    await user.type("cd");
    expect(changes.at(-1)).toBe("ab\ncd");
  });

  it("does not insert a newline into a single-line input", async () => {
    const { user } = await mount(false);
    await user.type("ab");
    await user.keyboard("{Enter}");
    await user.type("cd");
    expect(changes.at(-1)).toBe("abcd");
  });

  it("moves the caret between lines with Up and Down, clamping to a short line", async () => {
    const { user } = await mount(true, "abcd\nef\nghij");
    await focusInput(user);
    await user.keyboard("{ArrowUp}");
    await user.type("X");
    expect(changes.at(-1)).toBe("abcd\nefX\nghij");
  });

  it("remembers the column it started from across a short line", async () => {
    const { user } = await mount(true, "abcd\nef\nghij");
    await focusInput(user);
    await user.keyboard("{ArrowUp}{ArrowUp}");
    await user.type("X");
    expect(changes.at(-1)).toBe("abcdX\nef\nghij");
  });

  it("moves down again to the last line", async () => {
    const { user } = await mount(true, "abcd\nef\nghij");
    await focusInput(user);
    await user.keyboard("{ArrowUp}{ArrowUp}{ArrowDown}{ArrowDown}");
    await user.type("X");
    expect(changes.at(-1)).toBe("abcd\nef\nghijX");
  });

  it("moves by wrapped lines of the width the element has", async () => {
    const text = "0123456789".repeat(3); // 30 cells in a 20 cell wide input: two visual lines
    const { user } = await mount(true, text);
    await focusInput(user);
    await user.keyboard("{ArrowUp}"); // from the end of line two (column 10) to column 10 of line one
    await user.type("X");
    expect(changes.at(-1)).toBe(`${text.slice(0, 10)}X${text.slice(10)}`);
  });

  it("reports caret and selection changes through onSelectionChange", async () => {
    const { user } = await mount(true);
    await user.type("ab");
    selections.length = 0;
    await user.keyboard("{ArrowLeft}");
    expect(selections).toEqual(["1:1-1"]);
  });
});
