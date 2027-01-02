import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDirectScroll, type DirectScroll } from "../src/direct-scroll.ts";
import { createFixture } from "./direct-events-helpers.ts";

const wheelTimes = (scroll: DirectScroll): number[] =>
  (scroll.take()?.commands ?? []).map((command) => command.atMillis);

describe("wheel report times", () => {
  it("gives one read one time and spreads a backlog by whole notches", async () => {
    let now = 1_000;
    const loop = vi
      .spyOn(performance, "eventLoopUtilization")
      .mockReturnValue({ idle: 0, active: 0, utilization: 0 });
    const scroll = createDirectScroll({
      graph: createFixture().graph,
      feel: { now: () => now },
    });
    const read = async (reports: number): Promise<number[]> => {
      for (let index = 0; index < reports; index += 1) {
        scroll.wheel(1n, 1);
        now += 5;
      }
      await Promise.resolve();
      return wheelTimes(scroll);
    };

    // Routing each report takes longer than the native burst window.
    expect(new Set(await read(3)).size).toBe(1);
    // The loop was busy since: two notches of three reports stay two groups, not six.
    now += 300;
    const times = await read(6);
    expect(new Set(times.slice(0, 3)).size).toBe(1);
    expect(new Set(times.slice(3)).size).toBe(1);
    const [first, , , fourth] = times;
    expect(Number(fourth) - Number(first)).toBeGreaterThan(100);
    loop.mockRestore();
  });
});

describe("wheel reports by when they arrived", () => {
  /** What the engine keeps apart: reports closer than this are one stream. */
  const GAP = 32;
  let now = 0;
  let idle = 0;
  beforeEach(() => {
    now = 1_000;
    idle = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.spyOn(performance, "eventLoopUtilization").mockImplementation(() => ({
      idle,
      active: now - idle,
      utilization: 0,
    }));
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const rest = (ms: number): void => {
    now += ms;
    idle += ms;
  };
  const work = (ms: number): void => {
    now += ms;
  };
  /** One read of `reports`, each handled for `each` ms; a frame takes the first `early` of them alone. */
  const read = (scroll: DirectScroll, reports: number, each = 0, early = 0): number[] => {
    const arrived = now;
    const times: number[] = [];
    for (let index = 0; index < reports; index += 1) {
      if (index > 0 && index === early) times.push(...wheelTimes(scroll));
      scroll.wheel(1n, 1, arrived);
      work(each);
    }
    return [...times, ...wheelTimes(scroll)];
  };
  const streams = (times: readonly number[]): number =>
    times.filter((time, index) => index === 0 || time - (times[index - 1] ?? 0) >= GAP).length;
  /** A terminal that sends one report a notch, shown by one that came alone. */
  const scrolledOnce = (): DirectScroll => {
    const scroll = createDirectScroll({ graph: createFixture().graph });
    read(scroll, 1);
    return scroll;
  };

  it("keeps one read one stream, however long its reports take to handle", () => {
    const scroll = scrolledOnce();
    rest(60);
    const arrived = now;
    expect(read(scroll, 5, 40, 1)).toEqual([arrived, arrived, arrived, arrived, arrived]);
  });

  it("takes what piled up while the loop was blocked for a notch each", () => {
    const scroll = scrolledOnce();
    rest(60);
    work(250);
    expect(streams(read(scroll, 5))).toBe(5);
  });

  it("does so too when a frame goes out before all of them are handled", () => {
    const scroll = scrolledOnce();
    rest(60);
    work(250);
    expect(streams(read(scroll, 5, 40, 1))).toBe(5);
  });

  it("keeps a dense run that piled up one stream", () => {
    const scroll = scrolledOnce();
    rest(60);
    work(250);
    expect(streams(read(scroll, 30))).toBe(1);
  });

  it("leaves reads that one frame takes together at their own times", () => {
    const scroll = scrolledOnce();
    rest(60);
    const first = now;
    scroll.wheel(1n, 1, first);
    work(70);
    const second = now;
    scroll.wheel(1n, 1, second);
    expect(wheelTimes(scroll)).toEqual([first, second]);
  });
});
