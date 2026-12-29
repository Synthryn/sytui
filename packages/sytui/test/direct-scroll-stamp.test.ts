import { describe, expect, it } from "vitest";
import type { DirectInteractionGraph } from "../src/direct-interaction-graph.ts";
import { createDirectScroll } from "../src/direct-scroll.ts";

const graph = { topModal: () => undefined } as unknown as DirectInteractionGraph;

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
