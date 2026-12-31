/** @jsxImportSource @synthryn/sytui */
import { createRef, useEffect, type ReactElement, type RefObject } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  VirtualFeed,
  type VirtualFeedHandle,
  type VirtualFeedProps,
  type VirtualFeedVisibleRange,
} from "../../src/components/virtual-feed/index.ts";
import doc from "../../../../showcase/src/docs/virtual-feed/virtual-feed.doc.tsx";
import { render, type RenderResult } from "../../src/testing.ts";
import { mount, unmountAll } from "./support.ts";
import { checkDoc } from "./check-doc.ts";

interface Message {
  readonly id: number;
  readonly lines: number;
}

const mixed = (count: number, from = 0): Message[] =>
  Array.from({ length: count }, (_, index) => ({
    id: from + index,
    lines: 1 + ((from + index) % 4),
  }));

const singles = (count: number): Message[] =>
  Array.from({ length: count }, (_, id) => ({ id, lines: 1 }));

const body = (message: Message): ReactElement => (
  <div>
    {Array.from({ length: message.lines }, (_, line) => (
      <div key={line}>{line === 0 ? `m${message.id}` : `m${message.id}.${line}`}</div>
    ))}
  </div>
);

interface Probe {
  tail: boolean[];
  leaves: number;
  starts: number;
  range: VirtualFeedVisibleRange | null;
}

type FeedOptions = Partial<VirtualFeedProps<Message>>;

interface Mount {
  result: RenderResult;
  handle: RefObject<VirtualFeedHandle | null>;
  probe: Probe;
  update: (list: readonly Message[]) => Promise<void>;
  /** Ids the feed has rendered. */
  rendered: Set<number>;
}

let mounted: RenderResult | null = null;

async function mountFeed(
  items: readonly Message[],
  options: FeedOptions = {},
  size = { columns: 20, rows: 10 },
): Promise<Mount> {
  const handle = createRef<VirtualFeedHandle>();
  const probe: Probe = { tail: [], leaves: 0, starts: 0, range: null };
  const rendered = new Set<number>();
  const element = (list: readonly Message[]): ReactElement => (
    <VirtualFeed
      ref={handle}
      items={list}
      getKey={(message) => message.id}
      renderItem={(message) => {
        rendered.add(message.id);
        return body(message);
      }}
      aria-label="feed"
      onTailChange={(atTail) => probe.tail.push(atTail)}
      onLeaveTail={() => (probe.leaves += 1)}
      onStartReached={() => (probe.starts += 1)}
      onVisibleRangeChange={(range) => (probe.range = range)}
      {...options}
    />
  );
  mounted = await render(element(items), size);
  const result = mounted;
  return { result, handle, probe, rendered, update: (list) => result.rerender(element(list)) };
}

/** The frame rows without the column the focus bar reserves. */
const lines = (result: RenderResult): string[] =>
  result
    .frame()
    .split("\n")
    .map((line) => line.slice(1));
const tick = async (): Promise<void> => {
  await mounted?.user.advanceTime(0);
};
const secondLine = (result: RenderResult): string => lines(result)[1] ?? "";
const grow = (list: readonly Message[], ids: readonly number[], rows: number): Message[] =>
  list.map((message) => (ids.includes(message.id) ? { ...message, lines: rows } : message));
const wrapped = (message: Message): ReactElement => (
  <div>{`m${message.id} ${"word ".repeat(2 + (message.id % 7) * 4)}`}</div>
);
const ended = (message: Message): ReactElement => (
  <div>{`m${message.id} ${"word ".repeat(2 + (message.id % 7) * 4)}end${message.id}`}</div>
);
const streamed = (message: Message): ReactElement => (
  <div>{`m${message.id} ${"word ".repeat(message.lines)}end${message.id}`}</div>
);
const replyList = (words: number): Message[] => [
  ...Array.from({ length: 40 }, (_, id) => ({ id, lines: 200 })),
  { id: 40, lines: words },
];
/** Tokens of item 250 in `tallAt250`, numbered so a line shows how far into the item it is. */
const tokens = 300;
const tallAt250 = (message: Message): ReactElement =>
  message.id === 250 ? (
    <div>{`m250 ${Array.from({ length: tokens }, (_, at) => `t${String(at).padStart(3, "0")}`).join(" ")}`}</div>
  ) : (
    wrapped(message)
  );
const token = (result: RenderResult): number =>
  Number(/t(\d{3})/u.exec(lines(result)[0] ?? "")?.[1] ?? Number.NaN);
const firstId = (result: RenderResult): number =>
  Number(/m(\d+)/u.exec(lines(result)[0] ?? "")?.[1] ?? Number.NaN);

describe("VirtualFeed", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it("opens at the tail of 100,000 items and mounts only a window", async () => {
    const { result, probe, rendered } = await mountFeed(mixed(100_000));
    await tick();
    expect(lines(result).at(-1)).toBe("m99999.3");
    expect(rendered.size).toBeLessThan(200);
    expect(probe.range?.last).toBe(99_999);
  });

  it("scrollBy moves by rows and by viewport fractions, clamped at both ends", async () => {
    const { result, handle } = await mountFeed(mixed(1000));
    handle.current?.scrollToIndex(500, "start");
    await tick();
    const top = lines(result);
    handle.current?.scrollBy(1);
    await tick();
    expect(lines(result).slice(0, -1)).toEqual(top.slice(1));
    handle.current?.scrollBy(-1);
    await tick();
    expect(lines(result)).toEqual(top);
    handle.current?.scrollBy(0.5, "viewport");
    await tick();
    expect(lines(result)[0]).toBe(top[Math.round(top.length / 2)]);
    handle.current?.scrollToIndex(0, "start");
    await tick();
    handle.current?.scrollBy(-50);
    await tick();
    expect(firstId(result)).toBe(0);
    expect(lines(result)[0]).toBe("m0");
  });

  it("adds up scrollBy calls made before the first one is on screen", async () => {
    const { result, handle } = await mountFeed(mixed(1000));
    handle.current?.scrollToIndex(500, "start");
    await tick();
    const top = lines(result);
    handle.current?.scrollBy(3);
    handle.current?.scrollBy(3);
    await tick();
    expect(lines(result).slice(0, -6)).toEqual(top.slice(6));
  });

  it("stays at the tail when a reply arrives while a jump to the newest item is checked", async () => {
    const list = mixed(20);
    const { result, handle, update } = await mountFeed(list);
    await tick();
    handle.current?.scrollBy(-30);
    await tick();
    const next = [...list, { id: 20, lines: 2 }];
    await update(next);
    handle.current?.scrollToIndex(20, "end");
    await update([...next, { id: 21, lines: 8 }]);
    await update([...next, { id: 21, lines: 14 }]);
    await tick();
    expect(lines(result).at(-1)).toBe("m21.13");
  });

  it("does not move the reader back when they press PageUp right after a jump", async () => {
    const list = mixed(20);
    const { result, handle, update } = await mountFeed(list);
    await tick();
    const next = [...list, { id: 20, lines: 2 }];
    await update(next);
    handle.current?.scrollToIndex(20, "end");
    await result.user.keyboard("{Tab}{PageUp}");
    await update([...next, { id: 21, lines: 8 }]);
    await tick();
    expect(lines(result).join("\n")).not.toContain("m21");
  });

  it("does not move the reader back when they turn the wheel right after a jump", async () => {
    const list = mixed(100);
    const { result, handle, update } = await mountFeed(list);
    await tick();
    const next = [...list, { id: 100, lines: 2 }];
    await update(next);
    handle.current?.scrollToIndex(100, "end");
    await result.user.scroll(result.getByText("m100.1"), -20);
    await update([...next, { id: 101, lines: 8 }]);
    await tick();
    expect(lines(result).join("\n")).not.toContain("m101");
  });

  it("reaches any item of 100,000, past the 32,768-row native ceiling", async () => {
    const { result, handle } = await mountFeed(mixed(100_000));
    for (const target of [60_000, 99_000, 40_001, 0]) {
      handle.current?.scrollToIndex(target, "start");
      await tick();
      expect(firstId(result)).toBe(target);
    }
  });

  describe("a jump near the end of the mounted items", () => {
    // Of 30 items of one row the feed first mounts 24, twice what the screen shows.
    const rows = 12;
    const open = (count: number, initialPosition: "head" | "tail"): Promise<Mount> =>
      mountFeed(singles(count), { initialPosition }, { columns: 20, rows });

    it.each([
      { align: "start", before: 0 },
      { align: "center", before: 5 },
      { align: "end", before: rows - 1 },
    ] as const)("puts the item where $align asks", async ({ align, before }) => {
      for (const initialPosition of ["head", "tail"] as const) {
        for (const target of [0, 8, 12, 17, 23, 29]) {
          const { result, handle } = await open(30, initialPosition);
          await tick();
          handle.current?.scrollToIndex(target, align);
          await tick();
          const top = Math.min(30 - rows, Math.max(0, target - before));
          expect({ target, top: firstId(result) }).toEqual({ target, top });
          expect(handle.current?.isAtTail()).toBe(top === 30 - rows);
          await result.unmount();
        }
      }
    });

    it("stays on the item while new ones arrive", async () => {
      const { result, handle, update } = await open(30, "head");
      await tick();
      handle.current?.scrollToIndex(12, "start");
      for (const count of [31, 32, 40]) {
        await update(singles(count));
        await tick();
        expect(firstId(result)).toBe(12);
      }
      expect(handle.current?.isAtTail()).toBe(false);
    });

    it("follows new items after a jump to the last one", async () => {
      const { result, handle, update } = await open(30, "head");
      await tick();
      handle.current?.scrollToIndex(29, "end");
      await tick();
      await update(singles(33));
      await tick();
      expect(lines(result).at(-1)).toBe("m32");
    });

    it("stops where fast Page Downs reach the last mounted item, not at the tail", async () => {
      const { result, handle, update } = await open(36, "head");
      await tick();
      // The second press comes before the feed has mounted more than its first 24 items.
      await result.user.keyboard("{Tab}{PageDown}{PageDown}");
      await tick();
      expect(firstId(result)).toBe(12);
      expect(handle.current?.isAtTail()).toBe(false);
      await update(singles(40));
      await tick();
      expect(firstId(result)).toBe(12);
    });
  });

  it("keeps the first visible item put while an item above the viewport grows", async () => {
    const { result, handle, update } = await mountFeed(mixed(1000));
    handle.current?.scrollToIndex(500, "start");
    await tick();
    const before = lines(result);
    expect(firstId(result)).toBe(500);
    const grown = grow(mixed(1000), [498, 499], 9);
    await update(grown);
    await tick();
    expect(lines(result)).toEqual(before);
  });

  it("keeps the requested first item on top while the window trims and re-windows around it", async () => {
    const { result, handle } = await mountFeed(mixed(600), { initialPosition: "head" });
    await tick();
    // Short hops through the middle of the list: each one lands near the edge of the mounted
    // window, which the feed then trims and refills, and the item must not slip with it.
    let target = 0;
    for (const hop of [3, 7, 1, 8, 2, 6, 4, 8, 5, 1, 7, 3, 8, 8, 2, 6, 1, 4, 7, 3, 8, 5, 2, 8]) {
      target += hop;
      handle.current?.scrollToIndex(target, "start");
      await tick();
      expect(lines(result)[0]).toBe(`m${target}`);
    }
  });

  it("follows the tail while at it and stops once the user scrolls away", async () => {
    const { result, probe, handle, update } = await mountFeed(mixed(200));
    await tick();
    let list = mixed(201);
    await update(list);
    await tick();
    expect(lines(result).at(-1)).toBe("m200");
    expect(probe.leaves).toBe(0);
    list = grow(list, [200], 6);
    await update(list);
    await tick();
    expect(lines(result).at(-1)).toBe("m200.5");
    await result.user.scroll(result.getByText("m200.2"), -6);
    await tick();
    expect(probe.leaves).toBe(1);
    expect(handle.current?.isAtTail()).toBe(false);
    const away = lines(result);
    await update([...list, ...mixed(3, 201)]);
    await tick();
    expect(lines(result)).toEqual(away);
    handle.current?.jumpToTail();
    await tick();
    expect(lines(result).at(-1)).toBe("m203.3");
    expect(handle.current?.isAtTail()).toBe(true);
    expect(probe.tail.at(-1)).toBe(true);
    await update([...list, ...mixed(4, 201)]);
    await tick();
    expect(lines(result).at(-1)).toBe("m204");
  });

  it("does not follow the tail when followTail is off", async () => {
    const { result, update } = await mountFeed(mixed(200), { followTail: false });
    await tick();
    const before = lines(result);
    await update(mixed(205));
    await tick();
    expect(lines(result)).toEqual(before);
  });

  it("prepends an older page without moving the viewport", async () => {
    const { result, probe, handle, update } = await mountFeed(mixed(100, 1000));
    handle.current?.scrollToIndex(0, "start");
    await tick();
    const before = lines(result);
    expect(probe.starts).toBeGreaterThan(0);
    await update([...mixed(100, 900), ...mixed(100, 1000)]);
    await tick();
    expect(lines(result)).toEqual(before);
    expect(firstId(result)).toBe(1000);
    await result.user.scroll(result.getByText(secondLine(result)), -3);
    await tick();
    expect(firstId(result)).toBeLessThan(1000);
    expect(firstId(result)).toBeGreaterThanOrEqual(900);
  });

  it("keeps the first visible item on its row when a page is prepended at offset 0", async () => {
    const { result, handle, update } = await mountFeed(mixed(100, 1000));
    handle.current?.scrollToIndex(0, "start");
    await tick();
    const before = lines(result);
    await update([...mixed(100, 900), ...mixed(100, 1000)]);
    await tick();
    await update([...mixed(100, 800), ...mixed(100, 900), ...mixed(100, 1000)]);
    await tick();
    expect(lines(result)).toEqual(before);
  });

  it("lands on the last of 40 items when a second jump comes before the first one's frame", async () => {
    const items = Array.from({ length: 40 }, (_, id) => ({ id, lines: 3 }));
    const { result, handle } = await mountFeed(items, {}, { columns: 20, rows: 12 });
    await tick();
    await result.user.scroll(result.getByText("m39"), -60);
    await result.user.advanceTime(50);
    expect(result.frame()).not.toContain("m39");
    handle.current?.jumpToTail();
    await new Promise((resolve) => setImmediate(resolve));
    handle.current?.jumpToTail();
    await result.user.advanceTime(100);
    expect(handle.current?.isAtTail()).toBe(true);
    expect(result.frame()).toContain("m39");
  });

  it("keeps the first visible item when a resize rewraps the items", async () => {
    const { result, handle } = await mountFeed(
      mixed(500),
      { renderItem: wrapped },
      { columns: 24, rows: 10 },
    );
    handle.current?.scrollToIndex(250, "start");
    await tick();
    expect(firstId(result)).toBe(250);
    for (const columns of [60, 12, 40]) {
      await result.user.resize(columns, 10);
      await tick();
      expect(firstId(result)).toBe(250);
    }
  });

  it("keeps an item shorter than the viewport whole from its top across a rewrap", async () => {
    const { result, handle, probe } = await mountFeed(
      mixed(500),
      { renderItem: wrapped },
      { columns: 24, rows: 10 },
    );
    handle.current?.scrollToIndex(250, "start");
    await tick();
    handle.current?.scrollBy(1);
    await tick();
    expect(probe.range?.first).toBe(250);
    expect(lines(result)[0]).not.toMatch(/^m250 /u);
    await result.user.resize(40, 10);
    await tick();
    expect(lines(result)[0]).toMatch(/^m250 /u);
  });

  it("keeps the scroll position inside a tall item across a rewrap", async () => {
    const rows = 10;
    const { result, handle } = await mountFeed(
      mixed(500),
      { renderItem: tallAt250 },
      { columns: 40, rows },
    );
    handle.current?.scrollToIndex(250, "start");
    await tick();
    handle.current?.scrollBy(25);
    await tick();
    const read = token(result);
    expect(read).toBeGreaterThan(150);
    for (const columns of [24, 60]) {
      await result.user.resize(columns, rows);
      await tick();
      expect(lines(result)[0]).not.toMatch(/^m250 /u);
      // A viewport of rows holds this many tokens of five columns each.
      expect(Math.abs(token(result) - read)).toBeLessThanOrEqual(rows * Math.floor(columns / 5));
    }
  });

  it("keeps following the tail through width changes and lets go once the user scrolled away", async () => {
    const { result, handle } = await mountFeed(
      mixed(500),
      { renderItem: ended },
      { columns: 60, rows: 10 },
    );
    await tick();
    for (const columns of [24, 12, 40, 16]) {
      await result.user.resize(columns, 10);
      await tick();
      expect(handle.current?.isAtTail()).toBe(true);
      expect(lines(result).join("")).toContain("end499");
    }
    handle.current?.scrollToIndex(250, "start");
    await tick();
    expect(handle.current?.isAtTail()).toBe(false);
    await result.user.resize(20, 10);
    await tick();
    expect(handle.current?.isAtTail()).toBe(false);
    expect(firstId(result)).toBe(250);
  });

  it("keeps a streaming reply in view while the width changes under it", async () => {
    const { result, handle, update } = await mountFeed(
      replyList(1),
      { renderItem: streamed },
      { columns: 150, rows: 41 },
    );
    await tick();
    let words = 1;
    for (const columns of [120, 90, 70]) {
      for (let step = 0; step < 20; step += 1) {
        words += 3;
        await update(replyList(words));
        await tick();
      }
      await result.user.resize(columns, 41);
      for (let step = 0; step < 5; step += 1) {
        words += 3;
        await update(replyList(words));
        await tick();
      }
      expect(handle.current?.isAtTail()).toBe(true);
      expect(lines(result).join("")).toContain("end40");
    }
  });

  it("applies the tuning props: a larger overscan mounts more items", async () => {
    const small = await mountFeed(mixed(5000), { overscan: 0.25 });
    await tick();
    const few = small.rendered.size;
    await mounted?.unmount();
    const large = await mountFeed(mixed(5000), { overscan: 12 });
    await tick();
    expect(large.rendered.size).toBeGreaterThan(few);
  });

  it("lands a jump issued before its first frame on the target, not at the tail", async () => {
    const tall = Array.from({ length: 40 }, (_, id) => ({ id, lines: 25 }));
    const handle = createRef<VirtualFeedHandle>();
    // The jump lands while the host is still laying out the opening window: a later frame of that
    // window must not aim it.
    const Jumper = (): ReactElement => {
      useEffect(() => queueMicrotask(() => handle.current?.scrollToIndex(19, "start")), []);
      return (
        <VirtualFeed
          ref={handle}
          items={tall}
          getKey={(message) => message.id}
          renderItem={body}
          initialPosition="head"
          followTail={false}
          aria-label="feed"
        />
      );
    };
    mounted = await render(<Jumper />, { columns: 20, rows: 20 });
    for (let pass = 0; pass < 20; pass += 1) await tick();
    expect(lines(mounted)[0]).toBe("m19");
  });

  it("opens at the head with initialPosition head", async () => {
    const { result } = await mountFeed(mixed(1000), { initialPosition: "head" });
    await tick();
    expect(firstId(result)).toBe(0);
  });

  it("paints keyboard focus, also when the author adds a className", async () => {
    const view = await mount(
      <div className="flex flex-col h-full w-full">
        <button type="button">lead</button>
        <VirtualFeed
          aria-label="feed"
          className="flex-1"
          items={mixed(100)}
          getKey={(message) => message.id}
          renderItem={body}
        />
      </div>,
      { columns: 20, rows: 8, painted: true },
    );
    const before = view.cellAt(3, 0);
    await view.user.keyboard("{Tab}{Tab}");
    expect(view.cellAt(3, 0)).not.toEqual(before);
    await unmountAll();
  });

  it("documents itself", async () => {
    const file = new URL(
      "../../../../showcase/src/docs/virtual-feed/virtual-feed.doc.tsx",
      import.meta.url,
    ).pathname;
    expect(await checkDoc(doc, file)).toBeInstanceOf(Set);
  });
});
