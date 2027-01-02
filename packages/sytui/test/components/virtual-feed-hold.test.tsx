/** @jsxImportSource @synthryn/sytui */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AT_END,
  endOf,
  lastLine,
  openFeed,
  stopClock,
  topLine,
  upTo,
  type OpenFeed,
  type Setup,
  type StoppedClock,
} from "./virtual-feed-support.tsx";

const NEWEST = 159;
let opened: OpenFeed | null = null;
let clock: StoppedClock;

const open = async (setup: Setup): Promise<OpenFeed> => (opened = await openFeed(setup));

/** A feed that does not follow its end, half a second into holding it after a jump. */
async function held(setup: Setup = {}): Promise<OpenFeed> {
  const feed = await open({ followTail: false, ...setup });
  feed.feed().jumpToTail();
  await feed.settle();
  clock.pass(500);
  return feed;
}

/** The newest message gets `lines` more lines. */
async function grow(feed: OpenFeed, lines: number): Promise<void> {
  feed.show({ ids: upTo(160), grown: new Map([[NEWEST, lines]]) });
  await feed.settle();
}

/** Three rows that scroll through twelve lines, in the newest message. */
const box = (id: number): ReactNode =>
  id === NEWEST ? (
    <div className="h-[3rem] overflow-y-auto">
      {upTo(12).map((line) => (
        <div key={line} className="shrink-0">{`log ${line}.`}</div>
      ))}
    </div>
  ) : null;

const wheel = ({ result }: OpenFeed, line: string, rows: number): Promise<void> =>
  result.user.scroll(result.getByText(line), rows);

describe("a VirtualFeed with followTail={false} that holds its end after a jump", () => {
  beforeEach(() => {
    clock = stopClock();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await opened?.result.unmount();
    opened = null;
  });

  it("goes on holding it while a small box in a message is scrolled", async () => {
    const feed = await held({ inside: box });
    await wheel(feed, "log 1.", 4);
    await feed.settle();
    expect(feed.result.frame()).toContain("log 6.");
    await grow(feed, 4);
    expect(endOf(feed, lastLine(NEWEST, 4))).toEqual(AT_END);
  });

  it("goes on holding it through turn after turn of the wheel in that box", async () => {
    const feed = await held({ inside: box });
    for (const line of ["log 1.", "log 3.", "log 5."]) await wheel(feed, line, 2);
    await wheel(feed, "log 7.", -3);
    await grow(feed, 4);
    expect(endOf(feed, lastLine(NEWEST, 4))).toEqual(AT_END);
  });

  it.each([
    { what: "that box stands at its start", down: 0, line: "log 1." },
    { what: "one turn is more than that box has left", down: 2, line: "log 3." },
  ])("lets go once the wheel moves the feed: $what", async ({ down, line }) => {
    const feed = await held({ inside: box });
    await wheel(feed, "log 1.", down);
    await feed.settle();
    await wheel(feed, line, -8);
    await feed.settle();
    const top = topLine(feed.result);
    await grow(feed, 4);
    expect(feed.feed().isAtTail()).toBe(false);
    expect(topLine(feed.result)).toBe(top);
  });

  it("goes on holding it when focus() goes to something in view", async () => {
    const feed = await held({ control: NEWEST });
    feed.focusControl();
    await feed.settle();
    await grow(feed, 4);
    expect(endOf(feed, lastLine(NEWEST, 4))).toEqual(AT_END);
  });

  it("lets go when focus() goes to something further up", async () => {
    const feed = await held({ control: 138 });
    feed.focusControl();
    await grow(feed, 4);
    expect(feed.result.frame()).toContain("m138.0");
    expect(endOf(feed, lastLine(NEWEST, 4))).toEqual({ shown: false, atTail: false });
  });

  it("lets go after three seconds in all, however often it is resized", async () => {
    const feed = await held();
    const ends: boolean[] = [];
    for (let half = 2; half <= 10; half += 1) {
      await grow(feed, half);
      await feed.result.user.resize(17 + 3 * (half % 2), 30);
      await feed.settle();
      ends.push(feed.feed().isAtTail());
      clock.pass(500);
    }
    // Half a second has passed at the first look, and three at the sixth.
    expect(ends.slice(0, 5)).toEqual([true, true, true, true, true]);
    expect(ends.slice(6)).toEqual([false, false, false]);
  });
});

describe("a VirtualFeed with initialItems={0}", () => {
  afterEach(async () => {
    await opened?.result.unmount();
    opened = null;
  });

  const EMPTY = (["head", "tail"] as const).flatMap((opens) =>
    [true, false].map((followTail) => ({ opens, followTail, from: null, initialItems: 0 })),
  );

  it.each(EMPTY)("jumps to its end, opened at its $opens, followTail=$followTail", async (at) => {
    const feed = await open(at);
    feed.feed().jumpToTail();
    await feed.settle();
    expect(endOf(feed, lastLine(NEWEST))).toEqual(AT_END);
  });

  it.each(EMPTY)("goes to an item, opened at its $opens, followTail=$followTail", async (at) => {
    const feed = await open(at);
    feed.feed().scrollToIndex(60, "start");
    await feed.settle();
    expect(topLine(feed.result)).toBe("m60.0");
  });
});
