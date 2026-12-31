import { afterEach, describe, expect, it, vi } from "vitest";
import { fixture } from "./app-fixture.ts";

const KEYS = 10;

describe("frames for the input in front of a Ctrl+C", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ["one at the end when all of it is quick", 0, true, 1],
    ["one now and then when it is slow", 100, true, 3],
    ["one for each read when no Ctrl+C waits", 0, false, KEYS],
  ])("%s", async (_, readMs, waits, expected) => {
    let now = 1_000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const { app, frames } = fixture({
      reads: Array.from({ length: KEYS }, () => ({ outcome: "input" as const, input: "\r" })),
      readDelay: () => {
        now += readMs;
        return Promise.resolve();
      },
      interruptWaiting: () => waits,
    });
    await app.run();
    // The first frame of the app is not one of them.
    expect(frames.length - 1).toBe(expected);
  });
});
