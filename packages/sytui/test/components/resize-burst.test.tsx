import { setImmediate } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import type { SytuiFrameAccessibility } from "../../src/facade-types.ts";
import { componentThemeCss } from "../../src/components/shared/tokens.ts";
import { eventually } from "../support/eventually.ts";
import { cornerButton, mount, onlyOutput, unmountAll, type ScriptedOutput } from "./support.ts";

const SIZES = [
  [100, 30],
  [45, 60],
  [60, 40],
  [180, 50],
  [80, 24],
  [45, 20],
  [150, 44],
  [70, 12],
] as const;

const BURST = Array.from({ length: 5 }, () => SIZES).flat();

describe("a burst of terminal resizes", () => {
  afterEach(unmountAll);

  // The race is timing-dependent, so each gap runs four times.
  it.each(Array.from({ length: 4 }, () => [3, 4, 5, 6]).flat())(
    "settles on the final size when resizes arrive %i turns apart",
    async (gap) => {
      const outputs: ScriptedOutput[] = [];
      const frames: SytuiFrameAccessibility[] = [];
      const view = await mount(cornerButton, {
        columns: 150,
        rows: 44,
        tailwind: { theme: componentThemeCss() },
        onFrameAccessibility: (frame) => frames.push(frame),
        onOutput: (scripted) => outputs.push(scripted),
      });
      const target = onlyOutput(outputs);
      for (const [columns, rows] of BURST) {
        target.columns = columns;
        target.rows = rows;
        target.emit("resize");
        for (let turn = 0; turn < gap; turn += 1) await setImmediate();
      }
      await view.user.resize(90, 20);
      await eventually(() => {
        const last = frames.at(-1);
        expect(last).toMatchObject({ columns: 90, rows: 20 });
        expect(last?.nodes.find((node) => node.testId === "corner")?.bounds).toMatchObject({
          column: 86,
          row: 19,
        });
      });
    },
  );
});
