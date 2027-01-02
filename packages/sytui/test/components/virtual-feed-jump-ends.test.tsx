/** @jsxImportSource @synthryn/sytui */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  lastLine,
  openFeed,
  stopClock,
  topLine,
  type OpenFeed,
  type Setup,
} from "./virtual-feed-support.tsx";

const NEWEST = 159;
const STEPS = 20;
let opened: OpenFeed | null = null;
const open = async (setup: Setup = {}): Promise<OpenFeed> => (opened = await openFeed(setup));

/** Only the newest message is measured late, in enough steps to be interrupted on the way. */
const openLate = (setup: Setup = {}): Promise<OpenFeed> =>
  open({ steps: (id) => (id === NEWEST ? STEPS : 0), ...setup });

interface Move {
  readonly does: string;
  readonly act: (feed: OpenFeed) => unknown;
  /** What the move leaves on screen. */
  readonly shows?: string;
  /** The steps in which the messages get their heights, where a case sets them. */
  readonly steps?: number;
}

const MOVES: readonly Move[] = [
  { does: "Page Up", act: ({ result }) => result.user.keyboard("{PageUp}") },
  { does: "Shift+Space", act: ({ result }) => result.user.keyboard("{Shift+Space}") },
  {
    does: "a Tab to a control further up",
    act: ({ result }) => result.user.keyboard("{Tab}"),
    shows: "m138.0",
  },
  { does: "scrollBy()", act: ({ feed }) => feed().scrollBy(-8) },
  {
    does: "scrollToIndex()",
    act: ({ feed }) => feed().scrollToIndex(140, "start"),
    shows: "m140.0",
  },
  {
    does: "scrollIntoView()",
    act: ({ message }) => message(138).scrollIntoView(),
    shows: "m138.0",
  },
];

const MORE_MOVES: readonly Move[] = [
  {
    does: "the wheel",
    act: ({ result }) => result.user.scroll(result.getByText(topLine(result)), -20),
  },
  { does: "Arrow Up", act: ({ result }) => result.user.keyboard("{ArrowUp}") },
  { does: "focus()", act: ({ focusControl }) => focusControl(), shows: "m138.0" },
  { does: "scrollTo()", act: ({ box }) => box().scrollTo(3) },
];

/** A press and its release as the terminal reports them, with no pointer move ahead of them. */
const PRESS: Move = {
  does: "a press on the feed",
  act: ({ result }) => result.user.feed("\u001b[<0;4;3M\u001b[<0;4;3m"),
};

/** What the feed shows once everything has settled after `move`. */
async function standing(feed: OpenFeed, { shows }: Move, newest = lastLine(NEWEST, STEPS)) {
  await feed.settle();
  const frame = feed.result.frame();
  return {
    newest: frame.includes(newest),
    target: shows === undefined || frame.includes(shows),
    atTail: feed.feed().isAtTail(),
  };
}
const MOVED = { newest: false, target: true, atTail: false };

/** The feed between two lines of something else. */
const between: Setup["around"] = (list) => (
  <div className="flex flex-col h-full w-full">
    <div className="shrink-0">above</div>
    <div className="flex-1 min-h-0">{list}</div>
    <div className="shrink-0">below</div>
  </div>
);

describe("what ends a jump of a VirtualFeed", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await opened?.result.unmount();
    opened = null;
  });

  it("nothing does when nobody moves the feed", async () => {
    const feed = await openLate();
    await feed.result.user.keyboard("{Tab}");
    feed.feed().jumpToTail();
    await feed.settle();
    expect(feed.result.frame()).toContain(lastLine(NEWEST, STEPS));
    expect(feed.feed().isAtTail()).toBe(true);
  });

  const late = [
    ...MOVES.flatMap((move) => [1, 2, 3, 8].map((step) => ({ ...move, step }))),
    ...MORE_MOVES.map((move) => ({ ...move, step: 3 })),
  ];

  const WHEN = [
    { when: "inside", run: (act: () => void) => act() },
    { when: "after", run: (act: () => void) => void setImmediate(act) },
  ];

  /** Jumps, and has `act` happen at layout `step` of the newest message, which goes on growing. */
  async function interrupt(feed: OpenFeed, move: Move & { step: number }, run: (typeof WHEN)[0]) {
    const done: unknown[] = [];
    feed.atLayout(NEWEST, move.step, () => run.run(() => done.push(move.act(feed))));
    feed.feed().jumpToTail();
    await feed.settle();
    await Promise.all(done);
    return { acted: done.length, ...(await standing(feed, move)) };
  }

  describe.each(WHEN)("$when a layout of the newest message", (run) => {
    it.each(late)("$does does at layout $step", async (move) => {
      const feed = await openLate();
      await feed.result.user.keyboard("{Tab}");
      expect(await interrupt(feed, move, run)).toEqual({ acted: 1, ...MOVED });
    });

    it.each([...MOVES, ...MORE_MOVES, PRESS])(
      "$does does for a feed that does not follow",
      async (move) => {
        const feed = await openLate({ followTail: false });
        await feed.result.user.keyboard("{Tab}");
        expect(await interrupt(feed, { ...move, step: 3 }, run)).toEqual({ acted: 1, ...MOVED });
      },
    );
  });

  it("a scroll up while a message grows also ends the following that a resize goes back to", async () => {
    const feed = await openLate();
    await feed.result.user.keyboard("{Tab}");
    feed.feed().jumpToTail();
    feed.atLayout(NEWEST, 3, () => void feed.result.user.keyboard("{ArrowUp}"));
    await feed.settle();
    expect(feed.feed().isAtTail()).toBe(false);
    await feed.result.user.resize(17, 30);
    await feed.settle();
    expect(feed.feed().isAtTail()).toBe(false);
  });

  it("a press beside the feed does not", async () => {
    stopClock();
    const feed = await openLate({ followTail: false, around: between });
    feed.atLayout(NEWEST, 3, () => void feed.result.user.feed("\u001b[<0;4;1M\u001b[<0;4;1m"));
    feed.feed().jumpToTail();
    await feed.settle();
    expect(feed.result.frame()).toContain(lastLine(NEWEST, STEPS));
  });

  const NEAR: readonly Move[] = [
    { does: "scrollBy()", act: ({ feed }) => feed().scrollBy(-8) },
    {
      does: "scrollToIndex()",
      act: ({ feed }) => feed().scrollToIndex(125, "start"),
      shows: "m125.0",
    },
    {
      does: "scrollIntoView()",
      act: ({ message }) => message(125).scrollIntoView(),
      shows: "m125.0",
    },
    { does: "scrollTo()", act: ({ box }) => box().scrollTo(3) },
    { does: "focus()", act: ({ focusControl }) => focusControl(), shows: "m125.0" },
    {
      does: "focus(), with the end mounted,",
      act: ({ focusControl }) => focusControl(),
      shows: "m125.0",
      steps: 0,
    },
  ];
  const sameTick = NEAR.flatMap((move) =>
    [true, false].map((followTail) => ({ steps: 2, ...move, followTail })),
  );

  it.each(sameTick)(
    "$does in the same tick wins after it, followTail=$followTail",
    async (move) => {
      const feed = await open({
        from: 130,
        control: 125,
        steps: () => move.steps,
        followTail: move.followTail,
      });
      feed.feed().jumpToTail();
      move.act(feed);
      expect(await standing(feed, move, lastLine(NEWEST, move.steps))).toEqual(MOVED);
    },
  );

  it.each(sameTick)(
    "$does in the same tick loses before it, followTail=$followTail",
    async (move) => {
      const feed = await open({
        from: 130,
        control: 125,
        steps: () => move.steps,
        followTail: move.followTail,
      });
      move.act(feed);
      feed.feed().jumpToTail();
      await feed.settle();
      expect(feed.result.frame()).toContain(lastLine(NEWEST, move.steps));
      expect(feed.feed().isAtTail()).toBe(true);
    },
  );

  it("lets End win over the Page Up that arrived with it", async () => {
    const feed = await open();
    await feed.result.user.keyboard("{Tab}{End}");
    await feed.settle();
    await feed.result.user.feed("\u001b[5~\u001b[F");
    await feed.settle();
    expect(feed.result.frame()).toContain(lastLine(NEWEST));
    expect(feed.feed().isAtTail()).toBe(true);
  });

  it("lets a Page Up win over the End that arrived with it", async () => {
    const feed = await openLate();
    await feed.result.user.keyboard("{Tab}");
    await feed.result.user.feed("\u001b[F\u001b[5~");
    expect(await standing(feed, { does: "Page Up", act: () => undefined })).toEqual(MOVED);
  });
});
