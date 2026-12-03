import { createElement as h } from "react";
import { setImmediate } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import type { SytuiFrameAccessibility } from "../../src/facade-types.ts";
import { Button } from "../../src/components/button/index.ts";
import { componentThemeCss } from "../../src/components/shared/tokens.ts";
import { mount, unmountAll, type ScriptedOutput } from "./support.ts";

const CORNER_ID: object = { "data-testid": "corner" };
const corner = h(
  "view",
  { className: "flex flex-col h-full w-full justify-end" },
  h(
    "view",
    { className: "self-end" },
    h(Button, { ...CORNER_ID, size: "sm" }, "Go"),
  ),
);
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

describe("a burst of terminal resizes", () => {
  afterEach(unmountAll);

  it.each([3, 4, 5, 6, 3, 4, 5, 6, 3, 4, 5, 6, 3, 4, 5, 6])(
    "settles on the final size when resizes arrive %i turns apart",
    async (gap) => {
      let output: ScriptedOutput | null = null;
      const frames: SytuiFrameAccessibility[] = [];
      await mount(corner, {
        columns: 150,
        rows: 44,
        tailwind: { theme: componentThemeCss() },
        onFrameAccessibility: (frame) => frames.push(frame),
        onOutput: (scripted) => (output = scripted),
      });
      const target = output as unknown as ScriptedOutput;
      for (let i = 0; i < 40; i += 1) {
        const [columns, rows] = SIZES[i % SIZES.length] ?? [80, 24];
        target.columns = columns;
        target.rows = rows;
        target.emit("resize");
        for (let turn = 0; turn < gap; turn += 1) await setImmediate();
      }
      target.columns = 90;
      target.rows = 20;
      target.emit("resize");
      await new Promise((resolve) => setTimeout(resolve, 300));
      const last = frames.at(-1);
      expect(last).toMatchObject({ columns: 90, rows: 20 });
      expect(
        last?.nodes.find((node) => node.testId === "corner")?.bounds,
      ).toMatchObject({
        column: 86,
        row: 19,
      });
    },
  );
});
