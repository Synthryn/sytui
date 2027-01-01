/** @jsxImportSource @synthryn/sytui */
import type { ReactElement, ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { VirtualFeed } from "../src/index.ts";
import { TextSelectionController } from "../src/controllers/index.ts";
import { createHostedApp } from "../src/react-app.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.ts";

const COLUMNS = 40;
const ROWS = 12;
const open: { close(): Promise<unknown> }[] = [];

async function mount(element: ReactElement) {
  const selection = new TextSelectionController({ active: true });
  const input = new TestInput();
  const output = new TestOutput();
  input.columns = COLUMNS;
  output.columns = COLUMNS;
  output.rows = ROWS;
  const app = createHostedApp({
    ...appOptions(input, output),
    element,
    textSelection: selection,
  });
  open.push(app);
  await app.start();
  await app.whenIdle();
  return { app, selection };
}

type Cell = readonly [column: number, row: number];

/** What a drag from one cell to another copies. */
async function copied(element: ReactElement, from: Cell, to: Cell): Promise<string> {
  const { selection } = await mount(element);
  const at = ([column, row]: Cell) => ({ button: "primary", column, row }) as const;
  selection.pointer({ action: "press", ...at(from) });
  selection.pointer({ action: "move", ...at(to) });
  selection.pointer({ action: "release", ...at(to) });
  return selection.copy();
}

const line = (at: number): string => `line ${at} of the text`;
const END = line(1).length - 1;
const shown = (from: number, to: number): ReactElement[] =>
  Array.from({ length: to - from + 1 }, (_, at) => (
    <span key={from + at} selectable>
      {line(from + at)}
    </span>
  ));
const all = [1, 2, 3, 4, 5, 6].map(line).join("\n");
const Page = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div className="relative flex flex-col w-full h-full">{children}</div>
);
const OVER = "absolute top-[1rem] left-0 h-[3rem] bg-black z-10";

describe("copying what lies under something else", () => {
  afterEach(async () => {
    for (const app of open.splice(0)) await app.close();
  });

  it("holds the lines under a notice and not its words", async () => {
    for (const selectable of [false, true]) {
      const notice = (
        <div className={`${OVER} w-[20rem]`}>
          <span selectable={selectable}>a notice</span>
        </div>
      );
      const element = (
        <Page>
          {shown(1, 6)}
          {notice}
        </Page>
      );
      expect(await copied(element, [END, 5], [0, 0])).toBe(all);
    }
  });

  it("holds the words of a notice the document has between the lines", async () => {
    const element = (
      <Page>
        {shown(1, 3)}
        <div className={`${OVER} w-[20rem]`}>
          <span selectable>a notice</span>
        </div>
        {shown(4, 6)}
      </Page>
    );
    const wanted = [line(1), line(2), line(3), "a notice", line(4), line(5), line(6)];
    expect(await copied(element, [0, 0], [END, 5])).toBe(wanted.join("\n"));
  });

  it("holds wide characters cut by the edge of the box and lines that wrap under it", async () => {
    const source = "日本語の文字がここにある and some more words that wrap over a few rows of it";
    const element = (
      <Page>
        <div className="w-[20rem]">
          <span selectable>{source}</span>
        </div>
        <div className="absolute top-0 left-0 h-[6rem] w-[3rem] bg-black z-10" />
        <span selectable>end</span>
      </Page>
    );
    const { selection } = await mount(element);
    selection.setSelection({
      anchor: { column: 0, row: 0 },
      extent: { column: COLUMNS - 1, row: ROWS - 1 },
    });
    expect(selection.copy()).toBe(`${source}\nend`);
  });

  it("leaves out what is hidden, clipped, a password or not to be selected", async () => {
    const element = (
      <Page>
        <span selectable>first</span>
        <span selectable className="hidden">
          gone
        </span>
        <span selectable className="invisible">
          unseen
        </span>
        <span>plain</span>
        <input type="password" defaultValue="hunter2" />
        <div className="h-[1rem] overflow-y-auto flex flex-col">
          <span selectable className="shrink-0">
            inside
          </span>
          <span selectable className="shrink-0">
            clipped
          </span>
        </div>
        <span selectable>last</span>
        <div className="absolute top-[1rem] left-0 h-[4rem] w-full bg-black z-10" />
      </Page>
    );
    const { selection } = await mount(element);
    selection.keyboard({ key: "a", modifiers: ["control"] });
    const words = selection.copy().split(/\s+/u);
    expect(words).toEqual(["first", "inside", "last"]);
  });

  it("holds every line of a feed that scrolls on under a notice", async () => {
    const items = Array.from({ length: 60 }, (_, at) => `item ${at} of the feed`);
    const { app, selection } = await mount(
      <Page>
        <VirtualFeed
          className="flex flex-col h-full w-full overflow-y-auto"
          items={items}
          getKey={(item) => item}
          renderItem={(item) => <span selectable>{item}</span>}
          initialPosition="head"
          initialItems={12}
        />
        <div className="absolute bottom-0 left-0 h-[4rem] w-full bg-black z-10">a notice</div>
      </Page>,
    );
    // The first column is the feed's focus bar: the drag starts beside the text.
    const within = [{ column: 0, row: 0, width: COLUMNS, height: ROWS }];
    selection.pointer({ action: "press", button: "primary", column: 0, row: 0, within });
    selection.pointer({ action: "move", button: "primary", column: 20, row: ROWS - 1 });
    for (let step = 0; step < 200; step += 1) {
      selection.scrollDrag();
      await app.whenIdle();
    }
    selection.pointer({ action: "release", button: "primary", column: 20, row: ROWS - 1 });
    expect(selection.copy()).toBe(items.join("\n"));
  });
});
