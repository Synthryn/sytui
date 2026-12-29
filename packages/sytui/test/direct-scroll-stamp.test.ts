import { describe, expect, it } from "vitest";
import { createDirectScroll } from "../src/direct-scroll.ts";
import { createFixture } from "./direct-events-helpers.ts";

const { graph } = createFixture();

describe("wheel report times", () => {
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
});
