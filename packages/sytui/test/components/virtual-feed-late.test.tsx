/** @jsxImportSource @synthryn/sytui */
import { createRef, useState, type Dispatch, type ReactElement, type SetStateAction } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VirtualFeed, type VirtualFeedHandle } from "../../src/components/virtual-feed/index.ts";
import type { DirectHandle } from "../../src/react/index.ts";
import type * as PublicInstance from "../../src/react/direct/public-instance.ts";
import { render, type RenderResult } from "../../src/testing.ts";

let mounted: RenderResult | null = null;
/** The offsets elements were asked to scroll to, through their public handles. */
const asked = vi.hoisted((): unknown[] => []);

vi.mock("../../src/react/direct/public-instance.ts", async (original) => {
  const real = await original<typeof PublicInstance>();
  const bind: typeof real.bindInstanceFocus = (instance, target) =>
    real.bindInstanceFocus(instance, {
      ...target,
      scrollTo: (to, smooth) => {
        asked.push(to);
        target.scrollTo(to, smooth);
      },
    });
  return { ...real, bindInstanceFocus: bind };
});

const NEWEST = 159;

/**
 * A message that is measured one row higher at each of `steps` layouts it is told of. Every fourth
 * one starts with a line that takes the focus.
 */
function Late(props: {
  readonly id: number;
  readonly steps: number;
  readonly measured: (id: number, step: number) => void;
  readonly mounted: (id: number, handle: DirectHandle) => void;
}): ReactElement {
  const { id, steps, measured } = props;
  const [step, setStep] = useState(0);
  const measure = (): void => {
    measured(id, step);
    setStep((at) => Math.min(steps, at + 1));
  };
  return (
    <div
      ref={(handle) => {
        if (handle !== null) props.mounted(id, handle);
      }}
      onLayoutChange={measure}
    >
      <div {...(id % 4 === 2 ? { tabIndex: 0 } : {})}>{`m${id}.0`}</div>
      {Array.from({ length: (id % 3) + step }, (_, line) => (
        <div key={line}>{`m${id}.${line + 1}`}</div>
      ))}
    </div>
  );
}

const lastLine = (id: number, steps: number): string => `m${id}.${(id % 3) + steps}`;
const STEPS = [1, 2, 5, 20];

interface Setup {
  readonly followTail?: boolean;
  /** Only the newest message is measured late. */
  readonly onlyNewest?: boolean;
  /** The messages there are at first, and the one the reader starts on. */
  readonly length?: number;
  readonly from?: number;
}

async function open(steps: number, setup: Setup = {}) {
  const { followTail = true, onlyNewest = false, length = NEWEST + 1, from = 2 } = setup;
  const handle = createRef<VirtualFeedHandle>();
  const items = new Map<number, DirectHandle>();
  const app: { setCount?: Dispatch<SetStateAction<number>> } = {};
  /** What the reader does at a layout of a message, by `id:step`. */
  const reader = new Map<string, () => void>();
  const measured = (id: number, step: number): void => {
    const key = `${id}:${step}`;
    const act = reader.get(key);
    reader.delete(key);
    act?.();
  };
  const Feed = (): ReactElement => {
    const [count, setCount] = useState(length);
    app.setCount = setCount;
    return (
      <VirtualFeed
        ref={handle}
        items={Array.from({ length: count }, (_, id) => id)}
        getKey={(id) => id}
        renderItem={(id) => (
          <Late
            id={id}
            steps={onlyNewest && id !== NEWEST ? 0 : steps}
            measured={measured}
            mounted={(at, element) => items.set(at, element)}
          />
        )}
        followTail={followTail}
        initialPosition="head"
        aria-label="feed"
      />
    );
  };
  const result = await render(<Feed />, { columns: 20, rows: 10 });
  mounted = result;
  /** Lets every frame the feed asks for happen. */
  const settle = async (): Promise<void> => {
    for (let frame = 0; frame < 60; frame += 1) await result.user.advanceTime(0);
  };
  await settle();
  handle.current?.scrollToIndex(from, "start");
  await settle();
  const append = (count: number): void => app.setCount?.(count);
  return { result, handle, items, reader, settle, append };
}

type Feed = Awaited<ReturnType<typeof open>>;

/** The first message line on screen. */
const shown = ({ result }: Feed): string => result.frame().replace(/^.*?(m\d+\.\d+).*$/su, "$1");

/** What someone other than the jump does to the scroll while it is under way. */
const OTHERS: readonly { does: string; act: (feed: Feed) => unknown }[] = [
  {
    does: "the reader turns the wheel",
    act: (feed) => feed.result.user.scroll(feed.result.getByText(shown(feed)), -20),
  },
  { does: "the reader presses Page Up", act: (feed) => feed.result.user.keyboard("{PageUp}") },
  {
    does: "the reader presses Shift+Space",
    act: (feed) => feed.result.user.keyboard("{Shift+Space}"),
  },
  {
    does: "the reader tabs to a control further up",
    act: (feed) => feed.result.user.keyboard("{Tab}"),
  },
  { does: "the app scrolls back by rows", act: (feed) => feed.handle.current?.scrollBy(-8) },
  {
    does: "the app jumps to a message",
    act: (feed) => feed.handle.current?.scrollToIndex(150, "start"),
  },
  {
    does: "the app scrolls a message into view",
    act: (feed) => feed.items.get(150)?.scrollIntoView(),
  },
];

describe("VirtualFeed with late heights", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it.each(STEPS)("reaches the end after one call, heights in %i steps", async (steps) => {
    const { result, handle, settle } = await open(steps);
    handle.current?.jumpToTail();
    await settle();
    expect(result.frame()).toContain(lastLine(NEWEST, steps));
    expect(handle.current?.isAtTail()).toBe(true);
  });

  it.each(STEPS)(
    "reaches the end from the very top of a long feed, measured on the way in %i steps",
    async (steps) => {
      const { result, handle, settle } = await open(steps, { length: 2000, from: 0 });
      expect(result.frame()).toContain("m0.0");
      handle.current?.jumpToTail();
      await settle();
      expect(result.frame()).toContain(lastLine(1999, steps));
      expect(handle.current?.isAtTail()).toBe(true);
    },
  );

  it.each(STEPS)("reaches the end when asked at every frame, in %i steps", async (steps) => {
    const { result, handle, settle } = await open(steps);
    for (let frame = 0; frame < 30; frame += 1) {
      handle.current?.jumpToTail();
      await result.user.advanceTime(0);
    }
    await settle();
    expect(result.frame()).toContain(lastLine(NEWEST, steps));
    expect(handle.current?.isAtTail()).toBe(true);
  });

  it.each(STEPS)("reaches the end of items appended on the way, in %i steps", async (steps) => {
    const { result, handle, settle, append } = await open(steps);
    handle.current?.jumpToTail();
    append(163);
    await result.user.advanceTime(0);
    append(166);
    await settle();
    expect(result.frame()).toContain(lastLine(165, steps));
    expect(handle.current?.isAtTail()).toBe(true);
  });

  it.each(OTHERS.flatMap((other) => [2, 3].map((step) => ({ ...other, step }))))(
    "ends the jump when $does at measurement $step",
    async ({ act, step }) => {
      // Twenty steps keep the jump behind the end for long enough to be interrupted.
      const feed = await open(20, { onlyNewest: true });
      await feed.result.user.keyboard("{Tab}");
      let acted = false;
      let done: unknown;
      feed.reader.set(`${NEWEST}:${step}`, () => {
        acted = true;
        done = act(feed);
      });
      feed.handle.current?.jumpToTail();
      await feed.settle();
      await done;
      await feed.settle();
      expect(acted).toBe(true);
      expect(feed.result.frame()).not.toContain(lastLine(NEWEST, 20));
      expect(feed.handle.current?.isAtTail()).toBe(false);
    },
  );

  it("ends the jump at a press on the feed", async () => {
    // Every mounted message grows, so each frame stands well short of the end it was asked for.
    const feed = await open(20);
    let done: unknown;
    feed.reader.set(`${NEWEST}:0`, () => {
      // A press and its release as the terminal reports them, with no pointer move ahead of them.
      done = feed.result.user.feed("\u001b[<0;4;3M\u001b[<0;4;3m");
    });
    feed.handle.current?.jumpToTail();
    await feed.settle();
    await done;
    await feed.settle();
    expect(done).toBeInstanceOf(Promise);
    expect(feed.result.frame()).not.toContain(lastLine(NEWEST, 20));
    expect(feed.handle.current?.isAtTail()).toBe(false);
  });

  it("jumps to the end over a jump to a message asked in the same tick", async () => {
    const { result, handle, settle } = await open(0);
    handle.current?.jumpToTail();
    await settle();
    handle.current?.scrollToIndex(150, "start");
    handle.current?.jumpToTail();
    await settle();
    expect(result.frame()).toContain(lastLine(NEWEST, 0));
    expect(handle.current?.isAtTail()).toBe(true);
  });

  it("lets End win over the Page Up that arrived with it", async () => {
    const { result, handle, settle } = await open(0);
    await result.user.keyboard("{Tab}{End}");
    await settle();
    await result.user.feed("\u001b[5~\u001b[F");
    await settle();
    expect(result.frame()).toContain(lastLine(NEWEST, 0));
    expect(handle.current?.isAtTail()).toBe(true);
  });

  it("reaches a message appended in the same tick as the jump, without following", async () => {
    const { result, handle, settle, append } = await open(0, { followTail: false });
    handle.current?.jumpToTail();
    await settle();
    append(161);
    handle.current?.jumpToTail();
    await settle();
    expect(result.frame()).toContain(lastLine(160, 0));
    expect(handle.current?.isAtTail()).toBe(true);
  });

  it("stops at the end it asked for when not following a reply that goes on growing", async () => {
    const { result, handle, settle } = await open(30, { followTail: false, onlyNewest: true });
    handle.current?.jumpToTail();
    await settle();
    expect(result.frame()).toContain(`m${NEWEST}.0`);
    expect(result.frame()).not.toContain(lastLine(NEWEST, 30));
    expect(handle.current?.isAtTail()).toBe(false);
  });

  it("does not follow an item appended after a jump that found the end on screen", async () => {
    const { result, handle, settle, append } = await open(0, { followTail: false });
    handle.current?.jumpToTail();
    await settle();
    handle.current?.jumpToTail();
    await settle();
    append(161);
    await settle();
    expect(result.frame()).not.toContain("m160.");
    expect(handle.current?.isAtTail()).toBe(false);
  });

  it("asks for nothing more once nothing moves", async () => {
    const { handle, settle } = await open(5);
    asked.length = 0;
    handle.current?.jumpToTail();
    await settle();
    const calls = asked.length;
    await settle();
    expect(asked).toHaveLength(calls);
    // One request for the jump and at most one for each time the end was measured further on.
    expect(calls).toBeLessThanOrEqual(1 + 5);
  });
});
