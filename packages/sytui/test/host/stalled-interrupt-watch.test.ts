import { describe, expect, it, vi } from "vitest";
import { StalledInterruptWatch } from "../../src/host/stalled-interrupt-watch.ts";
import { TerminalInputDecoder } from "../../src/host/terminal-input-decoder.ts";

const CTRL_C = "\u0003";
/** The steps in which nothing may move before the app counts as stuck. */
const LIMIT = 5;

/** A report of Ctrl+C in the Kitty protocol and in the form of xterm, cut at every place. */
const CUT_KEYS = ["\u001b[99;5u", "\u001b[27;5;99~"].flatMap((key) =>
  Array.from({ length: key.length - 1 }, (_, index) => [
    key.slice(0, index + 1),
    key.slice(index + 1),
  ]),
);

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

  it.each(CUT_KEYS)("finds a Ctrl+C that two reads share: %j and %j", (start, end) => {
    const { watch, closes, pass } = watching();
    watch.accept(`abc${start}`);
    watch.accept(`${end}abc`);
    pass(LIMIT);
    expect(closes()).toBe(1);
  });

  it("finds it behind a sequence that never ends, in time proportional to its length", () => {
    const { watch, closes, pass } = watching();
    watch.accept(`\u001b[${"9".repeat(200_000)}`);
    watch.accept(`\u001b[99;${"1".repeat(200_000)}`);
    watch.accept(CTRL_C);
    pass(LIMIT);
    expect(closes()).toBe(1);
  });

  it("does not parse megabytes of other keys to find it, at the first look or a later one", () => {
    const feed = vi.spyOn(TerminalInputDecoder.prototype, "feed");
    const { watch, closes, pass } = watching();
    const keys = "\u001b[A\u001b[97;5u\u001b[99;5:3u\u001b[<35;99;5M".repeat(2_000);
    for (let chunk = 0; chunk < 50; chunk += 1) watch.accept(keys);
    pass(LIMIT);
    watch.accept(keys);
    pass(LIMIT);
    expect(closes()).toBe(0);
    expect(feed).not.toHaveBeenCalled();
    watch.accept("\u001b[99;5u");
    pass(LIMIT);
    expect(closes()).toBe(1);
    expect(feed.mock.calls.map(([input]) => input)).toEqual(["\u001b[99;5u"]);
  });

  it("knows a marked paste that began before the last look or the last read", () => {
    const { watch, closes, pass } = watching();
    watch.accept("\u001b[200~abc");
    pass(LIMIT);
    watch.accept(`abc${CTRL_C}`);
    pass(LIMIT);
    watch.settle(false);
    watch.accept(`abc${CTRL_C}`);
    pass(LIMIT);
    expect(closes()).toBe(0);
    watch.accept(`\u001b[201~${CTRL_C}`);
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
