import { createElement as h } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Spinner } from "../../src/components/spinner/index.ts";
import { whenProcessIdle } from "../../src/runtime/timers.ts";
import { mount, unmountAll } from "./support.ts";

describe("a spinner in a redirected run that is waiting to end", () => {
  afterEach(async () => {
    vi.useRealTimers();
    await unmountAll();
  });

  it("stops drawing frames, so the run can end", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const view = await mount(h(Spinner, null), { columns: 10, rows: 2, painted: true });
    /** Terminal writes after the animation's clock has moved and the frame it asked for is out. */
    const after = async (milliseconds: number): Promise<number> => {
      vi.advanceTimersByTime(milliseconds);
      await view.user.advanceTime(0);
      return view.writes();
    };
    const drawn = view.writes();
    expect(await after(80)).toBeGreaterThan(drawn);
    const waiting = whenProcessIdle(() => {});
    const held = await after(0);
    expect(await after(400)).toBe(held);
    waiting.cancel();
    expect(await after(80)).toBeGreaterThan(held);
  });
});
