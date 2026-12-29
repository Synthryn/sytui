import { describe, expect, it, vi } from "vitest";
import { createDirectScroll } from "../src/direct-scroll.ts";

describe("wheel report times", () => {
  it("gives one read one time and spreads a backlog by whole notches", async () => {
    let now = 1_000;
    const loop = vi
      .spyOn(performance, "eventLoopUtilization")
      .mockReturnValue({ idle: 0, active: 0, utilization: 0 });
    const scroll = createDirectScroll({
      graph: { topModal: () => undefined } as never,
      feel: { now: () => now },
    });
    const read = async (reports: number): Promise<number[]> => {
      for (let index = 0; index < reports; index += 1) {
        scroll.wheel(1n, 1);
        now += 5;
      }
      await Promise.resolve();
      return (scroll.take()?.commands ?? []).map((command) => command.atMillis);
    };

    // Routing each report takes longer than the native burst window.
    expect(new Set(await read(3)).size).toBe(1);
    // The loop was busy since: two notches of three reports stay two groups, not six.
    now += 300;
    const times = await read(6);
    expect(new Set(times.slice(0, 3)).size).toBe(1);
    expect(new Set(times.slice(3)).size).toBe(1);
    expect(times[3]! - times[0]!).toBeGreaterThan(100);
    loop.mockRestore();
  });
});
