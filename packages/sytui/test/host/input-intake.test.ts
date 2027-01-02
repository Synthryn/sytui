import { describe, expect, it } from "vitest";

import { InputIntake } from "../../src/host/input-intake.ts";

/** How many steps an app waits that was busy for `busyMs`, on a terminal with so many full chunks. */
async function stepsFor(busyMs: number, chunks: number): Promise<number> {
  let steps = 0;
  const intake = new InputIntake((step) => {
    steps += 1;
    if (steps < chunks) intake.arrived(4_096);
    queueMicrotask(step);
    return { cancel: () => undefined };
  });
  intake.arrived(4_096);
  await intake.run(busyMs);
  return steps;
}

describe("the time an app gives a full terminal", () => {
  it("ends a moment after the last of what the terminal has", async () => {
    await expect(stepsFor(4_000, 30)).resolves.toBe(34);
  });

  it("is a quarter of its own on a terminal that never ends", async () => {
    await expect(stepsFor(4_000, Number.POSITIVE_INFINITY)).resolves.toBe(1_000);
  });

  it("is short for a quick app", async () => {
    await expect(stepsFor(2, Number.POSITIVE_INFINITY)).resolves.toBe(10);
  });
});
