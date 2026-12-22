import { createElement as h, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, type RenderOptions } from "../src/testing.ts";
import { captureTestOutput } from "./support/spies.ts";

// The testing clock is frozen at render: transitions and animations move only through
// `user.advanceTime`, so every sample below is deterministic. The test terminal is 256-colour,
// so a sample is the SGR parameters the first cell was painted with.

let captured: ReturnType<typeof captureTestOutput>;
const ESC = String.fromCharCode(27);
const FIRST_CELL = new RegExp(`${ESC}\\[1;1H${ESC}\\[([0-9;]*)m`, "u");

/** The style the first cell was last painted with since the previous sample; null when unpainted. */
function sample(): string | null {
  return FIRST_CELL.exec(captured.take())?.[1] ?? null;
}

// Opacity blends with what is behind the node, so the probe sits on a backdrop.
const scene = (classes: string): ReactElement =>
  h(
    "view",
    { className: "w-[640px] h-[384px] bg-zinc-800 text-zinc-400" },
    h(
      "view",
      {
        className: `w-[160px] h-[64px] ${classes}`,
        onPress: () => undefined,
        role: "region",
        "aria-label": "probe",
      },
      h("text", {}, "x"),
    ),
  );

const HOVER = "bg-red-500 hover:bg-blue-500 transition-colors duration-200 ease-linear";

async function withScene(
  classes: string,
  options: RenderOptions,
  body: (mounted: Awaited<ReturnType<typeof render>>) => Promise<void>,
): Promise<void> {
  const mounted = await render(scene(classes), options);
  try {
    // The first clock frame repaints the screen whole; take it in with the initial paint.
    await mounted.user.advanceTime(0);
    await body(mounted);
  } finally {
    await mounted.unmount();
  }
}

describe("native motion clock", () => {
  beforeEach(() => {
    captured = captureTestOutput();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("passes through a hover colour transition at its midpoint", async () => {
    await withScene(HOVER, {}, async ({ user }) => {
      const resting = sample();
      await user.pointer({ column: 1, row: 1, action: "move" });
      await user.advanceTime(100);
      const middle = sample();
      await user.advanceTime(100);
      const end = sample();
      expect(resting).not.toBeNull();
      expect(middle).not.toBeNull();
      expect(end).not.toBeNull();
      expect(middle).not.toBe(resting);
      expect(middle).not.toBe(end);
      expect(end).not.toBe(resting);
      await user.advanceTime(300);
      expect(sample()).toBeNull();
    });
  });

  it("jumps straight to the hover colour when no transition is declared", async () => {
    await withScene("bg-red-500 hover:bg-blue-500", {}, async ({ user }) => {
      const resting = sample();
      await user.pointer({ column: 1, row: 1, action: "move" });
      const hovered = sample();
      await user.advanceTime(100);
      expect(hovered).not.toBe(resting);
      expect(sample()).toBeNull();
    });
  });

  it("pulses opacity with animate-pulse and returns at the end of the cycle", async () => {
    await withScene("bg-red-500 animate-pulse", {}, async ({ user }) => {
      const start = sample();
      await user.advanceTime(1000);
      const half = sample();
      await user.advanceTime(1000);
      const cycle = sample();
      expect(half).not.toBeNull();
      expect(half).not.toBe(start);
      expect([null, start]).toContain(cycle);
    });
  });

  it("settles a reduced-motion session on the final style at once", async () => {
    await withScene(HOVER, { styleEnvironment: { reducedMotion: true } }, async ({ user }) => {
      const resting = sample();
      await user.pointer({ column: 1, row: 1, action: "move" });
      const hovered = sample();
      expect(hovered).not.toBe(resting);
      await user.advanceTime(100);
      expect(sample()).toBeNull();
    });
  });

  it("does not animate under reduced motion", async () => {
    await withScene(
      "bg-red-500 animate-pulse",
      { styleEnvironment: { reducedMotion: true } },
      async ({ user }) => {
        sample();
        await user.advanceTime(1000);
        expect(sample()).toBeNull();
      },
    );
  });
});
