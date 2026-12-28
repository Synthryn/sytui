import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Spinner } from "../../src/components/spinner/index.ts";
import { whenProcessIdle } from "../../src/runtime/timers.ts";
import { mount, unmountAll } from "./support.ts";

const pause = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

describe("a spinner in a redirected run that is waiting to end", () => {
  afterEach(unmountAll);

  it("stops drawing frames, so the run can end", async () => {
    const view = await mount(h(Spinner, null), { columns: 10, rows: 2, painted: true });
    const waiting = whenProcessIdle(() => {});
    await pause(150);
    const held = view.writes();
    await pause(300);
    expect(view.writes()).toBe(held);
    waiting.cancel();
    await pause(200);
    expect(view.writes()).toBeGreaterThan(held);
  });
});
