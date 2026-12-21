import { createElement as h } from "react";
import { setImmediate } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import type { SytuiFrameAccessibility } from "../../src/facade-types.ts";
import { Button } from "../../src/components/button/index.ts";
import { componentThemeCss } from "../../src/components/shared/tokens.ts";
import { mount, unmountAll, type ScriptedOutput, onlyOutput, type Mounted } from "./support.ts";

const CORNER_ID: object = { "data-testid": "corner" };

/** A button pinned to the bottom-right corner: its bounds follow the terminal size. */
const corner = h(
  "view",
  { className: "flex flex-col h-full w-full justify-end" },
  h("view", { className: "self-end" }, h(Button, { ...CORNER_ID, size: "sm" }, "Go")),
);

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 100));
const signal = (): void => void process.emit("SIGWINCH", "SIGWINCH");

async function resizeWrites(
  view: Mounted,
  output: ScriptedOutput,
  size: { readonly columns: number; readonly rows: number },
  also: () => void,
): Promise<number> {
  const before = view.writes();
  output.columns = size.columns;
  output.rows = size.rows;
  output.emit("resize");
  also();
  await settle();
  return view.writes() - before;
}

describe("first resize of a fresh session", () => {
  afterEach(unmountAll);

  it("re-lays-out the screen without a second resize", async () => {
    const frames: SytuiFrameAccessibility[] = [];
    const view = await mount(corner, {
      columns: 60,
      rows: 20,
      tailwind: { theme: componentThemeCss() },
      onFrameAccessibility: (frame) => frames.push(frame),
    });
    const bounds = () => frames.at(-1)?.nodes.find((node) => node.testId === "corner")?.bounds;
    expect(bounds()).toMatchObject({ column: 56, row: 19 });
    await view.user.resize(40, 10);
    expect(frames.at(-1)).toMatchObject({ columns: 40, rows: 10 });
    expect(bounds()).toMatchObject({ column: 36, row: 9 });
  });

  it("re-lays-out when the resize arrives right after the mount, before it settles", async () => {
    const frames: SytuiFrameAccessibility[] = [];
    const view = await mount(corner, {
      columns: 60,
      rows: 20,
      tailwind: { theme: componentThemeCss() },
      onFrameAccessibility: (frame) => frames.push(frame),
    });
    await view.user.resize(50, 12);
    await view.user.resize(30, 8);
    expect(frames.at(-1)).toMatchObject({ columns: 30, rows: 8 });
    expect(frames.at(-1)?.nodes.find((node) => node.testId === "corner")?.bounds).toMatchObject({
      column: 26,
      row: 7,
    });
  });

  // A resize that lands while the app is still starting is queued behind the initial frame.
  it.each([0, 1, 2, 3, 5, 8, 13, 21, 40, 80])(
    "lays out a resize delivered %i event-loop turns into startup",
    async (ticks) => {
      const frames: SytuiFrameAccessibility[] = [];
      const view = await mount(corner, {
        columns: 60,
        rows: 20,
        tailwind: { theme: componentThemeCss() },
        onFrameAccessibility: (frame) => frames.push(frame),
        onOutput: (output) => {
          void (async () => {
            for (let tick = 0; tick < ticks; tick += 1) await setImmediate();
            output.columns = 40;
            output.rows = 10;
            output.emit("resize");
          })();
        },
      });
      await view.user.keyboard("{Tab}");
      await new Promise((resolve) => setTimeout(resolve, 50));
      const last = frames.at(-1);
      expect(last).toMatchObject({ columns: 40, rows: 10 });
      expect(last?.nodes.find((node) => node.testId === "corner")?.bounds).toMatchObject({
        column: 36,
        row: 9,
      });
    },
  );

  describe("a resize that came back to the same size", () => {
    it("repaints the whole screen, because the terminal reflowed it", async () => {
      const view = await mount(corner, {
        columns: 60,
        rows: 20,
        painted: true,
        tailwind: { theme: componentThemeCss() },
      });
      const before = view.writes();
      signal();
      await settle();
      expect(view.writes()).toBeGreaterThan(before);
      expect(view.cell("Go").foreground).not.toBeNull();
    });

    it("does not repaint twice for a size change that also arrives as a signal", async () => {
      const outputs: ScriptedOutput[] = [];
      const view = await mount(corner, {
        columns: 60,
        rows: 20,
        painted: true,
        tailwind: { theme: componentThemeCss() },
        onOutput: (scripted) => outputs.push(scripted),
      });
      const output = onlyOutput(outputs);
      const alone = await resizeWrites(view, output, { columns: 40, rows: 12 }, () => undefined);
      const withSignal = await resizeWrites(view, output, { columns: 50, rows: 15 }, signal);
      expect(withSignal).toBe(alone);
    });
  });
});
