/** @jsxImportSource @synthryn/sytui */
import {
  createElement,
  createRef,
  useEffect,
  useRef,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Markdown, VirtualFeed, type VirtualFeedHandle } from "../src/index.ts";
import { TextSelectionController } from "../src/controllers/index.ts";
import type { DirectHandle } from "../src/react/index.ts";
import { createHostedApp } from "../src/react-app.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.ts";
import { eventually } from "./support/eventually.ts";

interface Item {
  readonly id: string;
  readonly body: ReactNode;
}

interface Scene {
  readonly items: readonly Item[];
  /** Where the list opens. */
  readonly at?: "head" | "tail";
  readonly rows?: number;
}

type List = (props: {
  readonly items: readonly Item[];
  readonly at: "head" | "tail";
}) => ReactElement;

const COLUMNS = 40;
/** Past the end of every list here. */
const END = 10_000;
/** More than any drag here takes. */
const MOST_STEPS = 300;
const LIST = "flex flex-col h-full w-full overflow-y-auto";
const row = ({ id, body }: Item): ReactElement => (
  <div key={id} className="shrink-0">
    {body}
  </div>
);

/** Every item mounted, in a box that scrolls. */
const Mounted: List = ({ items, at }) => {
  const box = useRef<DirectHandle>(null);
  useEffect(() => {
    if (at === "tail") box.current?.scrollTo(END, { smooth: false });
  }, [at]);
  const follow = { followEnd: at === "tail" };
  return (
    <div ref={box} className={LIST} {...follow}>
      {items.map(row)}
    </div>
  );
};

const Feed: List = ({ items, at }) => (
  <VirtualFeed
    className={LIST}
    items={items}
    getKey={(item) => item.id}
    renderItem={(item) => item.body}
    initialPosition={at}
    initialItems={12}
    followTail={at === "tail"}
  />
);

const open: { close(): Promise<unknown> }[] = [];

/** A list above two rows that belong to something else, with a pointer that can be held there. */
async function mount(scene: Scene, list: List) {
  const { at = "head", rows = 16 } = scene;
  const selection = new TextSelectionController({ active: true });
  const input = new TestInput();
  const output = new TestOutput();
  input.columns = COLUMNS;
  output.columns = COLUMNS;
  output.rows = rows;
  let current = scene.items;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const App = (): ReactElement => {
    const items = useSyncExternalStore(subscribe, () => current);
    return (
      <div className="flex flex-col h-full w-full">
        <div className="shrink-0 h-[48px]">head</div>
        <div className="flex-1 min-h-0">{list({ items, at })}</div>
        <div className="shrink-0 h-[48px]">foot</div>
      </div>
    );
  };
  const app = createHostedApp({
    ...appOptions(input, output),
    element: <App />,
    textSelection: selection,
  });
  open.push(app);
  await app.start();
  await app.whenIdle();
  /** Where `word` is drawn; its first cell, or its last. */
  const find = (word: string, end = false) => {
    const lines = Map.groupBy(selection.frame?.spans ?? [], (span) => span.row);
    for (const [line, spans] of lines) {
      const text = spans.map((span) => span.text).join("");
      const start = text.indexOf(word);
      if (start < 0 || line < 3 || line >= rows - 3) continue;
      let seen = 0;
      const wanted = end ? start + word.length - 1 : start;
      for (const span of spans) {
        seen += span.text.length;
        if (seen > wanted) return { column: span.column, row: line };
      }
    }
    return undefined;
  };
  const pointer = (action: "press" | "move" | "release", cell: { column: number; row: number }) =>
    selection.pointer({ action, button: "primary", ...cell });
  /** What the timer of a held drag does, without its wait. */
  const step = async () => {
    selection.scrollDrag();
    await app.whenIdle();
  };
  const hold = (edge: "below" | "above") =>
    pointer("move", { column: 20, row: edge === "below" ? rows - 1 : 0 });
  let last = { column: 0, row: 0 };
  return {
    selection,
    hold,
    step,
    /** Holds the pointer past an edge until `word` shows, then puts it on the word. */
    to: async (word: string, edge: "below" | "above", end = edge === "below") => {
      if (find(word, end) === undefined) hold(edge);
      for (let count = 0; find(word, end) === undefined; count += 1) {
        if (count === MOST_STEPS) throw new Error(`${word} never came`);
        await step();
      }
      // The pointer stops the list, but the scroll that was asked for last may still arrive.
      pointer("move", find(word, end) ?? last);
      for (let count = 0; count < 3; count += 1) await step();
      last = find(word, end) ?? last;
      pointer("move", last);
    },
    press: async (word: string, end = false) => {
      last = await eventually(() => {
        const found = find(word, end);
        if (found === undefined) throw new Error(`${word} is not shown`);
        return found;
      });
      pointer("press", last);
    },
    release: () => {
      pointer("release", last);
      return selection.copy();
    },
    update: async (items: readonly Item[]) => {
      current = items;
      for (const listener of listeners) listener();
      await app.whenIdle();
      // A feed measures what it mounted and mounts again.
      await app.whenIdle();
      await step();
    },
    /** One notch of the wheel over the list, upwards. */
    wheelUp: async () => {
      input.emit("data", Buffer.from("\u001b[<64;6;7M"));
      await app.whenIdle();
    },
    shows: (word: string) => find(word) !== undefined,
  };
}

type Run = Awaited<ReturnType<typeof mount>>;

/** What the same drag copies from the list with all items mounted and from the feed. */
async function both(scene: Scene, drag: (run: Run) => Promise<string>) {
  const mounted = await drag(await mount(scene, Mounted));
  const feed = await drag(await mount(scene, Feed));
  return { mounted, feed };
}

const words = "alpha beta gamma delta epsilon zeta eta theta iota kappa";
const text = (id: string, body: ReactNode = `${id}: ${words} end-${id}`): Item => ({
  id,
  body: createElement("text", { selectable: true }, body),
});
const texts = (count: number, from = 0): readonly Item[] =>
  Array.from({ length: count }, (_, at) => text(`P${String(from + at).padStart(2, "0")}`));
const lines = (items: readonly Item[]): string =>
  items.map(({ id }) => `${id}: ${words} end-${id}`).join("\n");

/** Wide characters, code, a table and lists in one item. */
function mixed(index: number): Item {
  const id = `M${String(index).padStart(2, "0")}`;
  const source = [
    `${id} 漢字かな交じり文と emoji 👩‍💻 in one long line of text`,
    "```ts\nif (a) {\n\n\treturn 1;\n}\n```",
    "| name | value |\n| - | - |\n| a | one |\n| longer | 二 |",
    `- first\n- second\n\n---\n\n> end-${id}`,
  ].join("\n\n");
  return { id, body: <Markdown source={source} /> };
}

/** `items` with those named made `count` words longer. */
const grown = (items: readonly Item[], ids: readonly string[], count: number): readonly Item[] =>
  items.map((item) =>
    ids.includes(item.id)
      ? text(item.id, `${item.id}: ${"more ".repeat(count)}end-${item.id}`)
      : item,
  );

/** Presses a cell of the list's box that has no text, with the boxes around it. */
const pressBeside = (run: Run, column: number, line: number) =>
  run.selection.pointer({
    action: "press",
    button: "primary",
    column,
    row: line,
    within: [{ column: 0, row: 3, width: COLUMNS, height: 10 }],
  });
const Bordered: List = ({ items }) => (
  <div className={`${LIST} border border-white`}>{items.map(row)}</div>
);
const short = Array.from({ length: 40 }, (_, at) => text(`B${at}`, `line ${at} of it`));
const shortLines = short.map((_, at) => `line ${at} of it`);

describe("a selection dragged past the screen in a VirtualFeed", () => {
  afterEach(async () => {
    for (const app of open.splice(0)) await app.close();
  });

  it("copies what all items mounted give, downwards", async () => {
    const items = texts(50);
    const { mounted, feed } = await both({ items }, async (run) => {
      await run.press("P01:");
      await run.to("end-P45", "below");
      expect(run.shows("P01:")).toBe(false);
      return run.release();
    });
    expect(mounted).toBe(lines(items.slice(1, 46)));
    expect(feed).toBe(mounted);
  });

  it("copies what all items mounted give, upwards", async () => {
    const items = texts(50);
    const { mounted, feed } = await both({ items, at: "tail" }, async (run) => {
      await run.press("end-P48", true);
      await run.to("P03:", "above");
      return run.release();
    });
    expect(mounted).toBe(lines(items.slice(3, 49)));
    expect(feed).toBe(mounted);
  });

  it.each([
    { from: "M00", target: "end-M10", edge: "below", at: "head" },
    { from: "end-M11", target: "M01 漢", edge: "above", at: "tail" },
  ] as const)(
    "copies wide characters, code, table rows and lists ($edge)",
    async ({ from, target, edge, at }) => {
      const items = Array.from({ length: 12 }, (_, index) => mixed(index));
      const { mounted, feed } = await both({ items, at, rows: 20 }, async (run) => {
        await run.press(from, edge === "above");
        await run.to(target, edge);
        return run.release();
      });
      expect(mounted.match(/longer\t二/gu)).toHaveLength(11);
      expect(mounted.match(/if \(a\) \{\n\n\treturn 1;\n\}/gu)).toHaveLength(11);
      expect(feed).toBe(mounted);
    },
  );

  it("keeps its place while items grow above and below", async () => {
    const items = texts(50);
    const { mounted, feed } = await both({ items }, async (run) => {
      await run.press("P02:");
      await run.to("end-P15", "below");
      for (const count of [20, 40, 80])
        await run.update(grown(items, ["P00", "P05", "P30"], count));
      await run.to("end-P35", "below");
      await run.update(grown(items, ["P00", "P05", "P30", "P34"], 90));
      await run.to("end-P40", "below");
      return run.release();
    });
    expect(mounted.match(/P\d\d:/gu)).toHaveLength(39);
    // What went by keeps the words it had then; what came later has those of its time.
    expect(mounted).toContain(lines(items.slice(2, 30)));
    expect(mounted.match(/more/gu)).toHaveLength(80 + 90);
    expect(feed).toBe(mounted);
  });

  it("keeps its place while items are dropped and prepended", async () => {
    const items = texts(60, 10);
    const { mounted, feed } = await both({ items }, async (run) => {
      await run.press("P11:");
      await run.to("end-P30", "below");
      await run.update([...texts(10), ...items]);
      await run.to("end-P40", "below");
      await run.update(items.slice(5));
      await run.to("end-P50", "below");
      return run.release();
    });
    expect(mounted).toBe(lines(items.slice(1, 41)));
    expect(feed).toBe(mounted);
  });

  it("gets shorter when it is dragged back, also past where it began", async () => {
    const items = texts(60);
    const back = async (target: string) =>
      both({ items }, async (run) => {
        await run.press("P03:");
        await run.to("P22:", "below");
        await run.to("P40:", "below");
        await run.to(target, "above");
        return run.release();
      });
    const shorter = await back("P10:");
    expect(shorter.mounted).toBe(`${lines(items.slice(3, 10))}\nP`);
    expect(shorter.feed).toBe(shorter.mounted);
    const past = await back("P00:");
    expect(past.mounted).toBe(`${lines(items.slice(0, 3))}\nP`);
    expect(past.feed).toBe(past.mounted);
  });

  it("goes on while the list follows its end", async () => {
    const items = texts(30);
    const { mounted, feed } = await both({ items: items.slice(0, 20), at: "tail" }, async (run) => {
      await run.press("P16:");
      run.hold("below");
      for (const count of [21, 24, 27, 30]) await run.update(items.slice(0, count));
      await run.to("end-P29", "below");
      return run.release();
    });
    expect(mounted).toBe(lines(items.slice(16)));
    expect(feed).toBe(mounted);
  });

  it.each([true, false])("goes on over a jump to the end, followTail=%s", async (followTail) => {
    const items = texts(50);
    const feed = createRef<VirtualFeedHandle>();
    const run = await mount({ items }, (props) => (
      <VirtualFeed
        ref={feed}
        className={LIST}
        items={props.items}
        getKey={(item) => item.id}
        renderItem={(item) => item.body}
        initialPosition="head"
        followTail={followTail}
      />
    ));
    await run.press("P01:");
    await run.to("end-P20", "below");
    feed.current?.jumpToTail();
    for (let count = 0; count < 10; count += 1) await run.step();
    expect(run.shows("end-P49")).toBe(true);
    run.hold("above");
    for (let count = 0; count < 20; count += 1) await run.step();
    await run.update(grown(items, ["P49"], 20));
    expect(run.shows("end-P49")).toBe(false);
    expect(feed.current?.isAtTail()).toBe(false);
    run.release();
  });

  it("takes each of several items with the same text", async () => {
    const items = [
      text("start"),
      ...Array.from({ length: 40 }, (_, at) => text(`S${at}`, "the same text")),
      text("stop"),
    ];
    const { mounted, feed } = await both({ items }, async (run) => {
      await run.press("start:");
      await run.to("stop:", "below");
      await run.to("start:", "above");
      await run.to("stop:", "below");
      return run.release();
    });
    expect(mounted.match(/the same text/gu)).toHaveLength(40);
    expect(feed).toBe(mounted);
  });

  it("copies nothing of a password field that went by", async () => {
    const items = texts(50).with(5, {
      id: "secret",
      body: createElement("input", { inputMask: true, value: "hunter2" }),
    });
    const { mounted, feed } = await both({ items }, async (run) => {
      await run.press("P02:");
      await run.to("end-P40", "below");
      return run.release();
    });
    expect(feed).toBe(mounted);
    expect(feed).not.toMatch(/hunter2|[•*●]/u);
    expect(feed.match(/P\d\d:/gu)).toHaveLength(38);
  });

  it("can be copied while the feed changes what is off the screen, and is gone once it scrolls", async () => {
    const items = texts(50);
    const run = await mount({ items }, Feed);
    await run.press("P01:");
    await run.to("end-P30", "below");
    const copied = run.release();
    expect(copied).toBe(lines(items.slice(1, 31)));
    await run.update([...items.slice(4), text("late")]);
    expect(run.selection.copy()).toBe(copied);
    await run.wheelUp();
    await eventually(() => expect(run.selection.snapshot.hasSelection).toBe(false));
  });

  it.each([
    { name: "the bar of a feed", list: Feed, column: 0, line: 3 },
    { name: "the side border of a box", list: Bordered, column: 0, line: 4 },
    { name: "the top border of a box", list: Bordered, column: 20, line: 3 },
  ])("scrolls on from a press on $name", async ({ list, column, line }) => {
    const run = await mount({ items: short }, list);
    pressBeside(run, column, line);
    run.hold("below");
    for (let count = 0; count < 100; count += 1) await run.step();
    expect(run.selection.copy()).toBe(shortLines.join("\n"));
  });

  it("selects nothing above the first line from a press on the border", async () => {
    for (const [column, line] of [
      [0, 4],
      [20, 3],
    ] as const) {
      const run = await mount({ items: short }, Bordered);
      pressBeside(run, column, line);
      run.hold("above");
      await run.step();
      // The pointer moves on up there.
      run.hold("above");
      expect(run.selection.copy()).toBe("");
    }
  });
});
