// After every change and scroll, an app tells the positions it would tell had it just been opened
// there. What a page keeps from frame to frame must never show.
import { describe, expect, it } from "vitest";
import { differencesFromAfresh } from "./afresh.ts";
import { ENGINE } from "./engine.ts";
import { hitsBeside } from "./hits.ts";
import { play } from "./play.ts";

const PAGES = 16;
const STEPS = 6;

describe("positions of a page in use", () => {
  it.each(Array.from({ length: PAGES }, (_, index) => index + 1))(
    "are those of the page opened afresh, seed %i",
    async (seed) => {
      await play(ENGINE, seed, STEPS, async (moment) => {
        const wrong = await differencesFromAfresh(ENGINE, seed, moment);
        const when = `step ${String(moment.step)}: ${moment.did}`;
        expect(hitsBeside(moment.report), when).toEqual([]);
        expect(wrong, when).toEqual([]);
      });
    },
  );

  it("are looked at on pages that are scrolled", async () => {
    const scrolled: boolean[] = [];
    await play(ENGINE, 2, STEPS, ({ report }) => {
      const told = Object.values(report.elements).join(" ");
      scrolled.push(/"(?:row|column)":[1-9]/u.test(told));
    });
    expect(scrolled.filter(Boolean).length).toBeGreaterThan(STEPS / 2);
  });
});
