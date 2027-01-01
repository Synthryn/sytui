import { describe, expect, it } from "vitest";
import { StalledInterruptWatch } from "../../src/host/stalled-interrupt-watch.ts";

const CTRL_C = "\u0003";
/** The steps in which nothing may move before the app counts as stuck. */
const LIMIT = 5;

/** A watch over timers that only run when told to. */
function watching(): {
  readonly watch: StalledInterruptWatch;
  readonly closes: () => number;
  readonly pass: (steps: number) => void;
} {
  let closes = 0;
  let due: (() => void) | null = null;
  const watch = new StalledInterruptWatch(
    () => {
      closes += 1;
    },
    (callback) => {
      due = callback;
      return {
        cancel: () => {
          due = null;
        },
      };
    },
  );
  const pass = (steps: number): void => {
    for (let step = 0; step < steps; step += 1) {
      const run = due;
      due = null;
      run?.();
    }
  };
  return { watch, closes: () => closes, pass };
}

describe("StalledInterruptWatch", () => {
  it("closes an app that stands still with a Ctrl+C unread, once", () => {
    const { watch, closes, pass } = watching();
    watch.accept(`abc${CTRL_C}`);
    pass(LIMIT - 1);
    expect(closes()).toBe(0);
    pass(1);
    expect(closes()).toBe(1);
    pass(LIMIT);
    expect(closes()).toBe(1);
  });

  it("does not end an app that is slow but reads on: the key gets to it", () => {
    const { watch, closes, pass } = watching();
    watch.accept(`abc${CTRL_C}`);
    for (let key = 0; key < 20; key += 1) {
      pass(LIMIT - 1);
      watch.moved();
    }
    expect(closes()).toBe(0);
    watch.settle(false);
    pass(LIMIT * 2);
    expect(closes()).toBe(0);
  });

  it("closes an app that got on for a while and then stands still", () => {
    const { watch, closes, pass } = watching();
    watch.accept(`abc${CTRL_C}`);
    pass(LIMIT - 1);
    watch.moved();
    // The step that was running, then the whole limit.
    pass(LIMIT);
    expect(closes()).toBe(0);
    pass(1);
    expect(closes()).toBe(1);
  });

  it("finds the Ctrl+C behind more keys than the parser takes at once", () => {
    const { watch, closes, pass } = watching();
    watch.accept(`${"\u001b[B".repeat(2_000)}${CTRL_C}`);
    pass(LIMIT);
    expect(closes()).toBe(1);
  });

  it("does not count more input as getting on", () => {
    const { watch, closes, pass } = watching();
    watch.accept(CTRL_C);
    pass(LIMIT - 1);
    watch.accept("more");
    pass(1);
    expect(closes()).toBe(1);
  });
});
