/** @jsxImportSource @synthryn/sytui */
import { useCallback, useLayoutEffect, useRef, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VirtualFeed, type VirtualFeedHandle } from "../../src/components/virtual-feed/index.ts";
import { latestFocusHost } from "../../src/react/index.ts";
import { render } from "../../src/testing.ts";
import {
  AT_END,
  endOf,
  lastLine,
  openFeed,
  settleFeed,
  stopClock,
  topLine,
  upTo,
  type OpenFeed,
  type Setup,
} from "./virtual-feed-support.tsx";

const NEWEST = 159;
const MODES = [true, false];
const grid = [1, 2, 5, 20].flatMap((steps) => MODES.map((followTail) => ({ steps, followTail })));

let opened: { readonly result: { readonly unmount: () => Promise<void> } } | null = null;
let clock: ReturnType<typeof stopClock>;

const open = async (setup: Setup = {}): Promise<OpenFeed> => {
  const feed = await openFeed(setup);
  opened = feed;
  return feed;
};
const openStill = (setup: Setup = {}): Promise<OpenFeed> => open({ followTail: false, ...setup });

const toEnd = (feed: VirtualFeedHandle): void => feed.jumpToTail();
const newestOnly =
  (steps: number) =>
  (id: number): number =>
    id === NEWEST ? steps : 0;
const grownBy = (lines: number): ReadonlyMap<number, number> => new Map([[NEWEST, lines]]);

/** A jump and a change of the items in one tick, in either order. */
const orders = [
  {
    order: "before",
    run: (jump: () => void, change: () => void): void => {
      change();
      jump();
    },
  },
  {
    order: "after",
    run: (jump: () => void, change: () => void): void => {
      jump();
      change();
    },
  },
].flatMap((order) => MODES.map((followTail) => ({ ...order, followTail })));

/** Runs the cases of a block with the clock stopped. */
function onStoppedClock(): void {
  beforeEach(() => {
    clock = stopClock();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await opened?.result.unmount();
    opened = null;
  });
}

describe("a VirtualFeed that jumps to its end before its items have their heights", () => {
  onStoppedClock();

  it.each(grid)("is there after one call: $steps steps, followTail=$followTail", async (at) => {
    const feed = await open({ followTail: at.followTail, steps: () => at.steps });
    feed.feed().jumpToTail();
    await feed.settle();
    expect(endOf(feed, lastLine(NEWEST, at.steps))).toEqual(AT_END);
  });

  it.each(grid)(
    "is there on ten rows, from the last item: $steps steps, followTail=$followTail",
    async (at) => {
      const feed = await open({ rows: 10, followTail: at.followTail, steps: () => at.steps });
      feed.feed().scrollToIndex(NEWEST, "end");
      await feed.settle();
      expect(endOf(feed, lastLine(NEWEST, at.steps))).toEqual(AT_END);
    },
  );

  it.each([null, 100].flatMap((from) => MODES.map((followTail) => ({ from, followTail }))))(
    "is there from item $from of 200 of mixed heights, followTail=$followTail",
    async (at) => {
      const feed = await open({ ...at, length: 200, steps: (id) => (id * 7) % 11 });
      expect(feed.feed().isAtTail()).toBe(false);
      feed.feed().jumpToTail();
      await feed.settle();
      expect(endOf(feed, lastLine(199, (199 * 7) % 11))).toEqual(AT_END);
    },
  );

  it("is there from the very top of 2000 items", async () => {
    const feed = await open({ length: 2000, from: null, steps: (id) => id % 6 });
    feed.feed().jumpToTail();
    await feed.settle();
    expect(endOf(feed, lastLine(1999, 1999 % 6))).toEqual(AT_END);
  });

  it.each(grid)(
    "is there when asked at every frame: $steps steps, followTail=$followTail",
    async (at) => {
      const feed = await open({ followTail: at.followTail, steps: () => at.steps });
      for (let frame = 0; frame < 30; frame += 1) {
        feed.feed().jumpToTail();
        await feed.result.user.advanceTime(0);
      }
      await feed.settle();
      expect(endOf(feed, lastLine(NEWEST, at.steps))).toEqual(AT_END);
    },
  );

  it.each(orders)(
    "counts items that arrive just $order it in the same tick, followTail=$followTail",
    async ({ run, followTail }) => {
      const feed = await open({ followTail, steps: () => 3 });
      run(
        () => toEnd(feed.feed()),
        () => feed.show({ ids: upTo(163) }),
      );
      await feed.settle();
      expect(endOf(feed, lastLine(162, 3))).toEqual(AT_END);
    },
  );

  it.each(orders)(
    "counts growth just $order it in the same tick, followTail=$followTail",
    async ({ run, followTail }) => {
      const feed = await open({ followTail });
      run(
        () => toEnd(feed.feed()),
        () => feed.show({ ids: upTo(160), grown: grownBy(7) }),
      );
      await feed.settle();
      expect(endOf(feed, lastLine(NEWEST, 7))).toEqual(AT_END);
    },
  );

  it("goes on following what arrives on the way and later", async () => {
    const feed = await open({ steps: () => 5 });
    feed.feed().jumpToTail();
    await feed.result.user.advanceTime(0);
    feed.show({ ids: upTo(166) });
    await feed.settle();
    expect(endOf(feed, lastLine(165, 5))).toEqual(AT_END);
    clock.pass(60_000);
    feed.show({ ids: upTo(180), grown: new Map([[179, 4]]) });
    await feed.settle();
    expect(endOf(feed, lastLine(179, 9))).toEqual(AT_END);
  });

  it("asks for nothing more once nothing moves", async () => {
    const feed = await open({ steps: () => 5 });
    let asked = 0;
    const stop = latestFocusHost()?.subscribeScrollRequest(() => {
      asked += 1;
    });
    feed.feed().jumpToTail();
    await feed.settle();
    // One for the jump, and at most one for each time the end was measured further on.
    expect(asked).toBeGreaterThan(0);
    expect(asked).toBeLessThanOrEqual(1 + 5);
    const settled = asked;
    await feed.settle();
    clock.pass(5000);
    await feed.settle();
    expect(asked).toBe(settled);
    stop?.();
  });
});

describe("a jump to the end of a VirtualFeed with followTail={false}", () => {
  onStoppedClock();

  it("holds the end of an item that gets higher within a second", async () => {
    const feed = await openStill();
    feed.feed().jumpToTail();
    await feed.settle();
    clock.pass(900);
    feed.show({ ids: upTo(160), grown: grownBy(4) });
    await feed.settle();
    expect(endOf(feed, lastLine(NEWEST, 4))).toEqual(AT_END);
  });

  it("is over once the end has stood still for a second", async () => {
    const feed = await openStill();
    feed.feed().jumpToTail();
    await feed.settle();
    clock.pass(1001);
    feed.show({ ids: upTo(160), grown: grownBy(4) });
    await feed.settle();
    expect(feed.result.frame()).toContain(lastLine(NEWEST));
    expect(endOf(feed, lastLine(NEWEST, 1))).toEqual({ shown: false, atTail: false });
  });

  it("lets go of a reply that grows for ever, three seconds after it was first shown", async () => {
    const feed = await openStill({ steps: newestOnly(100) });
    for (let step = 1; step < 100; step += 1) {
      feed.atLayout(NEWEST, step, () => clock.pass(100));
    }
    feed.feed().jumpToTail();
    await feed.settle();
    expect(feed.result.frame()).toContain(lastLine(NEWEST, 25));
    expect(endOf(feed, lastLine(NEWEST, 40))).toEqual({ shown: false, atTail: false });
  });

  it.each([0, 5000])("does not go on to items that arrive %i ms later", async (later) => {
    const feed = await openStill();
    feed.feed().jumpToTail();
    await feed.settle();
    clock.pass(later);
    feed.show({ ids: upTo(163) });
    await feed.settle();
    expect(feed.result.frame()).toContain(lastLine(NEWEST));
    expect(endOf(feed, "m160.")).toEqual({ shown: false, atTail: false });
  });

  it("moves for nothing that comes long after a jump that found the end on screen", async () => {
    const feed = await openStill();
    for (let call = 0; call < 2; call += 1) {
      feed.feed().jumpToTail();
      await feed.settle();
    }
    clock.pass(5000);
    feed.show({ ids: upTo(161), grown: grownBy(4) });
    await feed.settle();
    expect(endOf(feed, lastLine(NEWEST, 4))).toEqual({ shown: false, atTail: false });
  });

  it("keeps to its item while an older page arrives above it", async () => {
    const feed = await openStill({ steps: newestOnly(6) });
    feed.atLayout(NEWEST, 2, () => feed.show({ ids: [-3, -2, -1, ...upTo(163)] }));
    feed.feed().jumpToTail();
    await feed.settle();
    expect(feed.result.frame()).toContain(lastLine(NEWEST, 6));
    expect(endOf(feed, "m160.")).toEqual({ shown: false, atTail: false });
  });

  it("is not asked for by a resize at the end", async () => {
    const feed = await openStill();
    feed.feed().jumpToTail();
    await feed.settle();
    clock.pass(5000);
    await feed.result.user.resize(17, 30);
    feed.show({ ids: upTo(170) });
    await feed.settle();
    expect(feed.result.frame()).toContain(lastLine(NEWEST));
    expect(endOf(feed, "m160.")).toEqual({ shown: false, atTail: false });
  });

  it("does not go on to items that arrive together with a resize", async () => {
    const feed = await openStill();
    feed.feed().jumpToTail();
    await feed.settle();
    clock.pass(5000);
    feed.atLayout(NEWEST, 0, () => feed.show({ ids: upTo(170) }));
    await feed.result.user.resize(17, 30);
    await feed.settle();
    expect(feed.result.frame()).toContain(lastLine(NEWEST));
    expect(endOf(feed, "m160.")).toEqual({ shown: false, atTail: false });
  });

  it("is not asked for by the first items that overflow a short feed", async () => {
    const feed = await openStill({ length: 3, from: null, opens: "tail" });
    feed.show({ ids: upTo(30) });
    await feed.settle();
    expect(topLine(feed.result)).toBe("m0.0");
  });
});

const toItem = (feed: VirtualFeedHandle): void => feed.scrollToIndex(60, "start");

/** Calls `ask` once while it mounts: from its layout effect when `late`, else from the ref. */
function Asking(props: {
  readonly ask: (feed: VirtualFeedHandle) => void;
  readonly late: boolean;
}): ReactElement {
  const { ask, late } = props;
  const feed = useRef<VirtualFeedHandle>(null);
  useLayoutEffect(() => {
    if (late && feed.current !== null) ask(feed.current);
  }, [ask, late]);
  const attach = useCallback(
    (handle: VirtualFeedHandle | null): void => {
      if (!late && feed.current === null && handle !== null) ask(handle);
      feed.current = handle;
    },
    [ask, late],
  );
  return (
    <VirtualFeed
      ref={attach}
      items={upTo(120)}
      getKey={(id) => id}
      renderItem={(id) => <div>{`m${id}.0`}</div>}
      initialPosition="head"
      aria-label="feed"
    />
  );
}

describe("a jump asked for together with a resize of a VirtualFeed", () => {
  onStoppedClock();

  it("goes to its item", async () => {
    const feed = await open();
    feed.feed().scrollToIndex(60, "start");
    await feed.result.user.resize(17, 30);
    await feed.settle();
    expect(topLine(feed.result)).toBe("m60.0");
  });
});

describe("a jump asked for while a VirtualFeed mounts", () => {
  onStoppedClock();

  it.each([
    { from: "a layout effect", to: "the end", top: "m90.0", ask: toEnd, late: true },
    { from: "a layout effect", to: "an item", top: "m60.0", ask: toItem, late: true },
    { from: "a ref callback", to: "the end", top: "m90.0", ask: toEnd, late: false },
    { from: "a ref callback", to: "an item", top: "m60.0", ask: toItem, late: false },
  ])("goes to $to from $from", async ({ ask, late, top }) => {
    const result = await render(<Asking ask={ask} late={late} />, { columns: 20, rows: 30 });
    opened = { result };
    await settleFeed(result, 20);
    expect(topLine(result)).toBe(top);
  });
});
