/** @jsxImportSource @synthryn/sytui */
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  Button,
  Checkbox,
  Link,
  ListBox,
  ListBoxItem,
  Tab,
  TabList,
  Tabs,
  VirtualFeed,
} from "../src/index.ts";
import { usePress } from "../src/components/shared/press.ts";
import { TextSelectionController } from "../src/controllers/index.ts";
import type { DirectHandle } from "../src/react/index.ts";
import { focusHostOf, instanceOfHandle } from "../src/react/direct/public-instance.ts";
import { createHostedApp } from "../src/react-app.ts";
import { installCopyOnSelect } from "../src/terminal-services/copy-on-select.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.ts";
import { eventually } from "./support/eventually.ts";

const WORDS = "plain words to select";
const text = <span selectable>{WORDS}</span>;
/** The column of the "w" of "words", of its last letter, and of another word. */
const [WORD, WORD_END, OTHER] = [6, 10, 15];

const open: { close(): Promise<unknown> }[] = [];

/** An app under a real mouse: terminal reports in, the selection and what is copied out. */
async function mount(body: ReactNode, rows = 8) {
  const selection = new TextSelectionController();
  const input = new TestInput();
  const output = new TestOutput();
  input.columns = 40;
  output.columns = 40;
  output.rows = rows;
  const app = createHostedApp({
    ...appOptions(input, output),
    openLinks: false,
    element: <div className="flex flex-col h-full w-full">{body}</div>,
    textSelection: selection,
  });
  open.push(app);
  const copied: string[] = [];
  await app.start();
  await app.whenIdle();
  installCopyOnSelect(
    selection,
    {
      write: (value) => {
        copied.push(value);
        return Promise.resolve({
          ok: true as const,
          transport: "osc52" as const,
          acceptance: "unconfirmed" as const,
        });
      },
    },
    () => true,
  );
  const report = async (code: number, column: number, row: number, final = "M") => {
    input.emit("data", Buffer.from(`\u001b[<${code};${column + 1};${row + 1}${final}`));
    await app.whenIdle();
  };
  return {
    selection,
    copied,
    down: (column: number, row = 0, code = 0) => report(code, column, row),
    move: (column: number, row = 0) => report(32, column, row),
    hover: (column: number, row = 0) => report(35, column, row),
    up: (column: number, row = 0, code = 0) => report(code, column, row, "m"),
    key: async (bytes: string) => {
      input.emit("data", Buffer.from(bytes));
      await app.whenIdle();
    },
  };
}

type Run = Awaited<ReturnType<typeof mount>>;

async function drag(run: Run, from: number, to: number): Promise<string> {
  await run.down(from);
  await run.move(from + 1);
  await run.move(to);
  await run.up(to);
  return run.selection.snapshot.clicked ? "" : run.selection.copy();
}

async function click(run: Run, column: number, code = 0): Promise<void> {
  await run.down(column, 0, code);
  await run.up(column, 0, code);
}

/** A box that shows it is pressed, and says what it was told. */
function Card({ log, children }: { log: string[]; children: ReactNode }): ReactElement {
  const { pressProps, isPressed } = usePress({
    onPressStart: () => log.push("start"),
    onPressEnd: () => log.push("end"),
    onPress: () => log.push("press"),
  });
  return (
    <div {...pressProps} className={isPressed ? "font-bold" : ""}>
      {children}
    </div>
  );
}

/** A checkbox that holds its own state. */
function Toggled({ call }: { call: () => void }): ReactElement {
  const [on, setOn] = useState(false);
  const change = (value: boolean): void => {
    setOn(value);
    call();
  };
  return (
    <Checkbox isSelected={on} onChange={change}>
      {text}
    </Checkbox>
  );
}

/** A box under an observer that takes every press, as an open popover does with one outside it. */
function Watched({ onClick }: { onClick: () => void }): ReactElement {
  const box = useRef<DirectHandle>(null);
  useEffect(() => {
    const instance = box.current === null ? undefined : instanceOfHandle(box.current);
    const host = instance === undefined ? undefined : focusHostOf(instance);
    return host?.subscribePointer((event) => {
      if (event.phase === "press") event.consume();
    });
  }, []);
  return (
    <div ref={box} onClick={onClick}>
      {text}
    </div>
  );
}

/** Two lines with an empty row between them, a label, a button, and empty rows below. */
const page = (press: () => void = () => undefined): ReactElement => (
  <>
    <span selectable>first words</span>
    <div className="h-[1rem]" />
    <span selectable>second words</span>
    <span>a label</span>
    <button onClick={press}>press me</button>
  </>
);

describe("a press on text", () => {
  afterEach(async () => {
    for (const app of open.splice(0)) await app.close();
  });

  describe("text in a box that can be pressed", () => {
    const boxes: readonly [string, (call: () => void) => ReactElement][] = [
      ["onClick", (call) => <div onClick={call}>{text}</div>],
      ["onPress", (call) => <div onPress={call}>{text}</div>],
      [
        "onClick two levels up",
        (call) => (
          <div onClick={call}>
            <div>
              <div>{text}</div>
            </div>
          </div>
        ),
      ],
      [
        "onClick around a link without a handler",
        (call) => (
          <div onClick={call}>
            <a href="https://example.com">{text}</a>
          </div>
        ),
      ],
    ];

    it.each(boxes)("is selected by a drag, which does not click: %s", async (_name, box) => {
      let clicks = 0;
      const run = await mount(box(() => (clicks += 1)));
      expect(await drag(run, WORD, WORD_END)).toBe("words");
      expect(run.copied).toEqual(["words"]);
      expect(clicks).toBe(0);
    });

    it.each(boxes)("is still clicked once by a plain click: %s", async (_name, box) => {
      let clicks = 0;
      const run = await mount(box(() => (clicks += 1)));
      await click(run, WORD);
      expect(clicks).toBe(1);
      expect(run.copied).toEqual([]);
    });

    it("does not click when the drag comes back to where it began", async () => {
      let clicks = 0;
      const run = await mount(<div onClick={() => (clicks += 1)}>{text}</div>);
      await run.down(WORD);
      await run.move(WORD_END);
      await run.move(WORD);
      await run.up(WORD);
      expect(clicks).toBe(0);
    });

    it("does not click when only the release is on another cell", async () => {
      let clicks = 0;
      const run = await mount(<div onClick={() => (clicks += 1)}>{text}</div>);
      await run.down(WORD);
      await run.up(WORD_END);
      expect(run.selection.copy()).toBe("words");
      expect(clicks).toBe(0);
    });

    it("fires onClick twice and onDoubleClick once for a double click", async () => {
      const calls: string[] = [];
      const run = await mount(
        <div onClick={() => calls.push("click")} onDoubleClick={() => calls.push("double")}>
          {text}
        </div>,
      );
      await click(run, WORD);
      await click(run, WORD);
      expect(calls).toEqual(["click", "click", "double"]);
    });

    it("selects the word of a double click", async () => {
      const run = await mount(<div onClick={() => undefined}>{text}</div>);
      await click(run, WORD);
      await click(run, WORD);
      expect(run.selection.copy()).toBe("words");
      expect(run.copied).toEqual(["words"]);
    });

    it("clicks for each of several quick taps on different words", async () => {
      let clicks = 0;
      const run = await mount(<div onClick={() => (clicks += 1)}>{text}</div>);
      for (const column of [WORD, OTHER, WORD, OTHER]) await click(run, column);
      expect(clicks).toBe(4);
      expect(run.copied).toEqual([]);
    });

    it("ends the pressed look when the drag begins", async () => {
      const log: string[] = [];
      const run = await mount(<Card log={log}>{text}</Card>);
      await run.down(WORD);
      expect(log).toEqual(["start"]);
      await run.move(WORD + 1);
      expect(log).toEqual(["start", "end"]);
      await run.move(WORD_END);
      await run.up(WORD_END);
      expect(run.selection.copy()).toBe("words");
      expect(log).toEqual(["start", "end"]);
    });

    it("neither selects nor clicks with the secondary button", async () => {
      let clicks = 0;
      let menus = 0;
      const run = await mount(
        <div onClick={() => (clicks += 1)} onContextMenu={() => (menus += 1)}>
          {text}
        </div>,
      );
      await run.down(WORD, 0, 2);
      await run.up(WORD, 0, 2);
      expect({ clicks, menus, selected: run.selection.copy() }).toEqual({
        clicks: 0,
        menus: 1,
        selected: "",
      });
    });

    it.each([
      ["Shift", 4],
      ["Ctrl", 16],
    ])("extends the selection with %s+click, which clicks as well", async (_name, code) => {
      let clicks = 0;
      const run = await mount(<div onClick={() => (clicks += 1)}>{text}</div>);
      await click(run, WORD);
      await click(run, WORD_END - 1, code);
      expect(run.selection.copy()).toBe("word");
      expect(clicks).toBe(2);
    });

    it("leaves the arrow keys and Escape to the app after a click", async () => {
      const run = await mount(<div onClick={() => undefined}>{text}</div>);
      await click(run, WORD);
      const { selection } = run.selection.snapshot;
      await run.key("\u001b[C");
      expect(run.selection.snapshot.selection).toEqual(selection);
      expect(run.selection.active).toBe(false);
    });

    it("is selected although an observer keeps the press from the box", async () => {
      let clicks = 0;
      const run = await mount(<Watched onClick={() => (clicks += 1)} />);
      await click(run, OTHER);
      expect(await drag(run, WORD, WORD_END)).toBe("words");
      expect(clicks).toBe(0);
    });

    it.each<[string, (run: Run) => Promise<void>]>([
      ["a release", (run) => run.up(4, 7)],
      ["a release outside the window", (run) => run.up(90, 30)],
      ["no release, then a move without a button", (run) => run.hover(4, 1)],
    ])(
      "is selected past the edge of a feed by %s, and nothing in it is clicked",
      async (_name, end) => {
        const clicks: number[] = [];
        const items = Array.from({ length: 60 }, (_, index) => index);
        const run = await mount(
          <VirtualFeed
            items={items}
            getKey={(item) => item}
            initialPosition="head"
            renderItem={(item) => (
              <div onClick={() => clicks.push(item)}>
                <span selectable>{`item ${String(item)}.`}</span>
              </div>
            )}
          />,
        );
        await run.down(1, 2);
        await run.move(4, 4);
        await run.move(4, 7);
        await eventually(() => expect(run.selection.copy()).toContain("item 20."));
        await end(run);
        expect(run.selection.snapshot.dragging).toBe(false);
        expect(run.selection.copy()).toMatch(/^item 2\.\nitem 3\.\n[^]*\nitem 20\./u);
        expect(clicks).toEqual([]);
      },
    );

    it("still clicks a box that is dragged where it has no text to select", async () => {
      let clicks = 0;
      const run = await mount(<div onClick={() => (clicks += 1)}>{WORDS}</div>);
      expect(await drag(run, WORD, WORD_END)).toBe("");
      expect(clicks).toBe(1);
    });
  });

  describe("text in a control", () => {
    const controls: readonly [string, (call: () => void) => ReactElement][] = [
      ["Button", (call) => <Button onPress={call}>{text}</Button>],
      ["Link with onPress", (call) => <Link onPress={call}>{text}</Link>],
      ["Checkbox", (call) => <Toggled call={call} />],
      [
        "list row",
        (call) => (
          <ListBox aria-label="list" onAction={call}>
            <ListBoxItem id="one" textValue="one">
              {text}
            </ListBoxItem>
          </ListBox>
        ),
      ],
      [
        "tab",
        (call) => (
          <Tabs defaultSelectedKey="two" onSelectionChange={call}>
            <TabList aria-label="tabs">
              <Tab id="one">{text}</Tab>
              <Tab id="two">two</Tab>
            </TabList>
          </Tabs>
        ),
      ],
      ["button element", (call) => <button onClick={call}>{text}</button>],
      [
        "role of a control",
        (call) => (
          <div role="menuitem" onClick={call}>
            {text}
          </div>
        ),
      ],
      [
        "select-none",
        (call) => (
          <div className="select-none" onClick={call}>
            {text}
          </div>
        ),
      ],
      [
        "box inside a button",
        (call) => (
          <button>
            <div onClick={call}>{text}</div>
          </button>
        ),
      ],
      [
        "button inside a box",
        (call) => (
          <div onClick={() => undefined}>
            <button onClick={call}>{text}</button>
          </div>
        ),
      ],
    ];

    it.each(controls)(
      "is not selected, and a drag within it presses: %s",
      async (_name, control) => {
        let presses = 0;
        const run = await mount(control(() => (presses += 1)));
        expect(await drag(run, WORD, WORD_END)).toBe("");
        expect(run.copied).toEqual([]);
        expect(presses).toBe(1);
      },
    );
  });

  describe("beside text", () => {
    type Cell = readonly [column: number, row: number];
    const column = "flex flex-col h-full w-full px-[1rem]";
    const LEFT = 2;
    const GAP: Cell = [10, 1];
    const around: readonly [string, (body: ReactNode) => ReactElement][] = [
      ["selectable", (body) => <div selectable className={column} children={body} />],
      ["select-text", (body) => <div className={`select-text ${column}`} children={body} />],
      [
        "select-text in select-none",
        (body) => (
          <div className={`select-none ${column}`}>
            <div className="select-text flex flex-col h-full w-full">{body}</div>
          </div>
        ),
      ],
    ];

    async function dragOver(run: Run, from: Cell, to: Cell): Promise<string> {
      await run.down(...from);
      await run.move(...to);
      await run.up(...to);
      return run.selection.copy();
    }

    async function clicks(run: Run, at: Cell, count: number): Promise<string> {
      for (let index = 0; index < count; index += 1) {
        await run.down(...at);
        await run.up(...at);
      }
      return run.selection.copy();
    }

    it.each(around)("starts a drag at the nearest text in an element with %s", async (_n, box) => {
      const run = await mount(box(page()));
      expect(await dragOver(run, GAP, [LEFT + 6, 0])).toBe("words");
      expect(run.copied).toEqual(["words"]);
    });

    it.each<readonly [string, Cell, Cell, string]>([
      ["the gap, down", GAP, [LEFT + 5, 2], "second"],
      ["the left padding", [0, 2], [LEFT + 5, 2], "second"],
      ["past the end of a line", [30, 2], [LEFT + 7, 2], "words"],
      ["below the last line", [5, 7], [LEFT + 7, 2], "words"],
      ["text that is not selectable", [LEFT + 2, 3], [LEFT + 7, 2], "words"],
    ])("starts a drag from %s", async (_name, from, to, expected) => {
      const run = await mount(<div className={`select-text ${column}`}>{page()}</div>);
      expect(await dragOver(run, from, to)).toBe(expected);
    });

    it("selects nothing by a drag that reaches no text", async () => {
      const run = await mount(<div className={`select-text ${column}`}>{page()}</div>);
      expect(await dragOver(run, GAP, [20, 1])).toBe("");
      expect(run.copied).toEqual([]);
      expect(run.selection.active).toBe(false);
    });

    it.each<readonly [string, Cell, number, string]>([
      ["a double click before a line", [0, 2], 2, "second"],
      ["a triple click past the end of a line", [30, 0], 3, "first words"],
      ["a double click in the gap", GAP, 2, ""],
    ])("selects what is next to %s", async (_name, at, count, expected) => {
      const run = await mount(<div className={`select-text ${column}`}>{page()}</div>);
      expect(await clicks(run, at, count)).toBe(expected);
    });

    it("takes a selection away and presses the box by a click", async () => {
      let presses = 0;
      const run = await mount(
        <div className={`select-text ${column}`} onClick={() => (presses += 1)}>
          {page()}
        </div>,
      );
      expect(await dragOver(run, [LEFT, 0], [LEFT + 4, 0])).toBe("first");
      expect(presses).toBe(0);
      expect(await clicks(run, GAP, 1)).toBe("");
      expect(run.selection.snapshot.hasSelection).toBe(false);
      expect(presses).toBe(1);
    });

    it("leaves a drag that starts on a control to the control", async () => {
      let presses = 0;
      const run = await mount(
        <div className={`select-text ${column}`}>{page(() => (presses += 1))}</div>,
      );
      expect(await dragOver(run, [LEFT + 1, 4], [LEFT + 2, 4])).toBe("");
      expect(presses).toBe(1);
      expect(await dragOver(run, [LEFT + 1, 4], [LEFT + 2, 2])).toBe("");
    });

    it("starts nothing in an element that does not say so", async () => {
      const run = await mount(<div className={column}>{page()}</div>);
      expect(await dragOver(run, [LEFT, 0], [LEFT + 4, 0])).toBe("first");
      expect(await dragOver(run, GAP, [LEFT + 6, 0])).toBe("first");
    });

    it("scrolls a feed when the drag is held at its upper edge", async () => {
      const items = Array.from({ length: 60 }, (_, index) => index);
      const run = await mount(
        <div className="select-text flex flex-col h-full w-full">
          <VirtualFeed
            items={items}
            getKey={(item) => item}
            initialPosition="tail"
            renderItem={(item) => (
              <div className="flex flex-col">
                <span selectable>{`item ${String(item)}.`}</span>
                <div className="h-[1rem]" />
              </div>
            )}
          />
        </div>,
      );
      await run.down(20, 5);
      await run.move(4, 2);
      await run.move(0, 0);
      await eventually(() => expect(run.selection.copy()).toContain("item 40."));
      await run.up(0, 0);
      expect(run.selection.copy()).toContain("item 57.");
    });
  });
});
