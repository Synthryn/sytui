/** @jsxImportSource sytui */
import { createElement, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { DirectHandle } from "../src/react/index.ts";
import type { ScrollFeel } from "../src/direct-scroll.ts";
import { render, type RenderResult, type TestHandle } from "../src/testing.ts";

interface ManualClock {
  feel: ScrollFeel;
  advance: (ms: number) => void;
  waiting: () => number;
}

/** A hand-driven clock: `advance` runs every timer that falls due, in order. */
function manualClock(): ManualClock {
  let now = 0;
  const queue: { at: number; tick: () => void }[] = [];
  return {
    feel: {
      now: () => now,
      after: (tick, ms) => void queue.push({ at: now + ms, tick }),
    },
    advance: (ms) => {
      const end = now + ms;
      for (;;) {
        queue.sort((a, b) => a.at - b.at);
        const next = queue[0];
        if (next === undefined || next.at > end) break;
        queue.shift();
        now = next.at;
        next.tick();
      }
      now = end;
    },
    waiting: () => queue.length,
  };
}

let mounted: RenderResult | null = null;
async function unmountList(): Promise<void> {
  await mounted?.unmount();
  mounted = null;
}
const VIEW_ROWS = 10;
const lines = (count: number): ReactElement[] =>
  Array.from({ length: count }, (_, index) =>
    createElement("text", { key: index }, `row${String(index).padStart(2, "0")}`),
  );

/** The index of the line at the top of the view: the button is line 0, `rowNN` is line NN + 1. */
const topLine = (result: RenderResult): number => {
  const first = result.frame().split("\n")[0] ?? "";
  return first === "btn" ? 0 : Number(first.slice(3)) + 1;
};

/** The second line of the view, which is on screen wherever the view is scrolled to. */
const overPointer = (result: RenderResult): TestHandle =>
  result.getByText(result.frame().split("\n")[1] ?? "");

/** The first and the last step between consecutive tops, the last step that moved. */
const firstAndLastStep = (tops: readonly number[]): [number, number] => {
  const steps = tops.slice(1).map((top, index) => top - (tops[index] ?? 0));
  return [steps[0] ?? 0, steps.at(-1) ?? 0];
};

async function mountList(
  feel: ScrollFeel,
  options: { reducedMotion?: boolean; handle?: { current: DirectHandle | null } } = {},
): Promise<RenderResult> {
  mounted = await render(
    createElement(
      "view",
      { className: "h-[160px] overflow-y-auto", ref: options.handle },
      createElement(
        "view",
        { key: "b", onPress: () => undefined },
        createElement("text", null, "btn"),
      ),
      lines(59),
    ),
    {
      columns: 30,
      rows: VIEW_ROWS,
      scrollFeel: feel,
      ...(options.reducedMotion === true ? { styleEnvironment: { reducedMotion: true } } : {}),
    },
  );
  return mounted;
}

/** Runs the clock in frame-sized steps, letting each frame land, and returns the top line after each. */
async function glide(result: RenderResult, clock: ManualClock, ms: number): Promise<number[]> {
  const tops: number[] = [];
  for (let at = 0; at < ms; at += 16) {
    clock.advance(16);
    await result.user.advanceTime(0);
    tops.push(topLine(result));
  }
  return tops;
}

describe("wheel acceleration", () => {
  afterEach(unmountList);

  it("moves a lone notch three rows and keeps a dense stream at one row a report", async () => {
    const clock = manualClock();
    const result = await mountList({ ...clock.feel, animate: false });
    const { user, getByText } = result;
    await user.scroll(getByText("btn"), 1);
    expect(topLine(result)).toBe(3);
    // Another notch after a pause moves three rows again.
    clock.advance(100);
    await user.scroll(getByText("row02"), 1);
    expect(topLine(result)).toBe(6);
    // A burst in one instant: the first report is a notch, the rest are a stream of single rows.
    clock.advance(100);
    await user.scroll(getByText("row05"), 5);
    expect(topLine(result)).toBe(6 + 3 + 4);
    // Reports a frame apart stay a stream.
    for (let report = 0; report < 4; report += 1) {
      clock.advance(16);
      await user.scroll(overPointer(result), 1);
    }
    expect(topLine(result)).toBe(13 + 4);
  });

  it("treats a reversal as a notch of its own and clamps at both ends", async () => {
    const clock = manualClock();
    const result = await mountList({ ...clock.feel, animate: false });
    const { user, getByText } = result;
    await user.scroll(getByText("btn"), 1);
    await user.scroll(getByText("row02"), -1);
    expect(topLine(result)).toBe(0);
    clock.advance(100);
    await user.scroll(getByText("btn"), 100);
    expect(topLine(result)).toBe(50);
    clock.advance(100);
    await user.scroll(getByText("row49"), -1);
    expect(topLine(result)).toBe(47);
  });
});

describe("gliding jumps", () => {
  afterEach(unmountList);

  it("glides a page down row by row inside its time budget, ending exactly on the target", async () => {
    const clock = manualClock();
    const result = await mountList(clock.feel);
    await result.user.keyboard("{Tab}");
    await result.user.keyboard("{PageDown}");
    // The first step is made in the key's own frame: the glide answers at once.
    const first = topLine(result);
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(9);
    const tops = [first, ...(await glide(result, clock, 160))];
    expect(tops.at(-1)).toBe(9);
    expect(tops).toEqual(tops.toSorted((a, b) => a - b));
    const frames = tops.findIndex((top) => top === 9) + 1;
    expect(frames).toBeGreaterThanOrEqual(4);
    expect(frames * 16).toBeLessThanOrEqual(150);
    // Eased: the steps shrink toward the end.
    const [firstStep, lastStep] = firstAndLastStep(tops.slice(0, frames));
    expect(firstStep).toBeGreaterThanOrEqual(lastStep);
    expect(clock.waiting()).toBe(0);
  });

  it("adds a second page to the glide in flight and glides Home and End across the whole list", async () => {
    const clock = manualClock();
    const result = await mountList(clock.feel);
    await result.user.keyboard("{Tab}");
    await result.user.keyboard("{PageDown}");
    clock.advance(16);
    await result.user.keyboard("{PageDown}");
    await glide(result, clock, 200);
    expect(topLine(result)).toBe(18);
    await result.user.keyboard("{End}");
    const tops = await glide(result, clock, 200);
    expect(tops.at(-1)).toBe(50);
    expect(new Set(tops).size).toBeGreaterThan(3);
    await result.user.keyboard("{Home}");
    expect((await glide(result, clock, 200)).at(-1)).toBe(0);
  });

  it("is interrupted by a wheel report, which takes over where the glide stands", async () => {
    const clock = manualClock();
    const result = await mountList({ ...clock.feel, notchRows: 1 });
    await result.user.keyboard("{Tab}");
    await result.user.keyboard("{PageDown}");
    clock.advance(32);
    await result.user.advanceTime(0);
    const standing = topLine(result);
    expect(standing).toBeLessThan(9);
    await result.user.scroll(overPointer(result), 1);
    const taken = topLine(result);
    expect(taken).toBeGreaterThan(standing);
    expect((await glide(result, clock, 200)).at(-1)).toBe(taken);
  });

  it("moves a single row at once", async () => {
    const clock = manualClock();
    const result = await mountList(clock.feel);
    await result.user.keyboard("{Tab}");
    await result.user.keyboard("{ArrowDown}");
    expect(topLine(result)).toBe(1);
    expect(clock.waiting()).toBe(0);
  });

  it("jumps at once, with no timer, under reduced motion", async () => {
    const clock = manualClock();
    const result = await mountList(clock.feel, { reducedMotion: true });
    await result.user.keyboard("{Tab}");
    await result.user.keyboard("{PageDown}");
    expect(topLine(result)).toBe(9);
    await result.user.keyboard("{End}");
    expect(topLine(result)).toBe(50);
    expect(clock.waiting()).toBe(0);
  });

  it("glides for a smooth scrollTo and jumps for a plain one, which also ends a glide", async () => {
    const clock = manualClock();
    const handle: { current: DirectHandle | null } = { current: null };
    const result = await mountList(clock.feel, { handle });
    handle.current?.scrollTo(30, { smooth: true });
    await result.user.advanceTime(0);
    const started = topLine(result);
    expect(started).toBeGreaterThan(0);
    expect(started).toBeLessThan(30);
    expect((await glide(result, clock, 200)).at(-1)).toBe(30);
    handle.current?.scrollTo(0, { smooth: true });
    clock.advance(16);
    handle.current?.scrollTo(40);
    await result.user.advanceTime(0);
    expect(topLine(result)).toBe(40);
    expect((await glide(result, clock, 200)).at(-1)).toBe(40);
  });
});
