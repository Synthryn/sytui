import { afterEach, describe, expect, it, vi } from "vitest";
import { createDirectScroll } from "../src/direct-scroll.ts";
import { createFixture } from "./direct-events-helpers.ts";

const { graph } = createFixture();

describe("wheel report times", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("stamps a report with when it arrived, not when it was handled", () => {
    const scroll = createDirectScroll({ graph });
    scroll.wheel(1n, 1, 500);
    scroll.wheel(1n, 1, 540);
    expect(scroll.take()?.commands.map((command) => command.atMillis)).toEqual([500, 540]);
  });

  it("counts by a clock the host supplies instead", () => {
    const scroll = createDirectScroll({ graph, feel: { now: () => 9000 } });
    scroll.wheel(1n, 1, 500);
    expect(scroll.take()?.commands.map((command) => command.atMillis)).toEqual([9000]);
  });

  it("takes reports under fake timers, whose event loop use answers nothing", () => {
    vi.useFakeTimers();
    const scroll = createDirectScroll({ graph });
    for (const at of [500, 540]) {
      scroll.wheel(1n, 1, at);
      expect(scroll.take()?.commands.map((command) => command.atMillis)).toEqual([at]);
    }
  });
});
