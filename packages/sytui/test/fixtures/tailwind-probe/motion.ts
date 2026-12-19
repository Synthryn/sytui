// Motion rows (D-36): transitions and animations are observed on the native motion clock, which
// only `user.advanceTime` moves, so every sample is deterministic. A sample is the frame text
// plus the SGR the first cell was last painted with (the test terminal repaints a cell only when
// it changes, so the last write is the cell's current style).
import assert from "node:assert/strict";
import { render, type RenderResult } from "../../../src/testing.ts";
import { HOVER_COLOR, HOVER_FADE, motionScene, WIGGLE_THEME } from "./motion-scene.ts";
import type { Environment } from "./recipes.ts";

const ESC = String.fromCharCode(27);
const FIRST_CELL = new RegExp(`${ESC}\\[1;1H${ESC}\\[([0-9;]*)m`, "u");
interface Timeline {
  readonly environment?: Environment;
  readonly hover: boolean;
}

/** The sample after mount, then after each advance (milliseconds, cumulative) of the timeline. */
async function timeline(
  classes: string,
  steps: readonly number[],
  options: Timeline,
  takeOutput: () => string,
): Promise<string[]> {
  takeOutput();
  const mounted: RenderResult = await render(motionScene(classes), {
    columns: 80,
    rows: 24,
    tailwind: { theme: WIGGLE_THEME },
    ...(options.environment === undefined ? {} : { styleEnvironment: options.environment }),
  });
  try {
    let paint = FIRST_CELL.exec(takeOutput())?.[1] ?? "";
    const sample = (): string => {
      paint = FIRST_CELL.exec(takeOutput())?.[1] ?? paint;
      return `${mounted.frame()}|${paint}`;
    };
    const samples = [sample()];
    if (options.hover) {
      await mounted.user.pointer({ column: 1, row: 1, action: "move" });
      // The transition takes its start time from the first frame after the hover, which the first tick draws.
      await mounted.user.advanceTime(1);
      sample();
    }
    for (const step of steps) {
      await mounted.user.advanceTime(step);
      samples.push(sample());
    }
    return samples;
  } finally {
    await mounted.unmount();
  }
}

type Verifier = (takeOutput: () => string) => Promise<void>;

/** `row` transitions the hover change over its duration: rest, midway and settled all differ. */
const transitions =
  (row: string, hoverClasses: string): Verifier =>
  async (take) => {
    const [rest, middle, end] = await timeline(
      `${hoverClasses} ${row}`,
      [75, 200],
      { hover: true },
      take,
    );
    assert.notEqual(middle, rest, "the hover change has begun midway");
    assert.notEqual(middle, end, "the hover change is still in progress midway");
    assert.notEqual(end, rest, "the hover change settles");
  };

/** `row` retimes `transition-colors`; at `at` ms it differs from the `control` classes. */
const retimes =
  (row: string, control: string, at: number): Verifier =>
  async (take) => {
    const base = `${HOVER_COLOR} transition-colors`;
    const steps = [at, 400];
    const candidate = await timeline(`${base} ${row}`, steps, { hover: true }, take);
    const baseline = await timeline(`${base} ${control}`, steps, { hover: true }, take);
    assert.notEqual(candidate[1], baseline[1], `${row} differs from ${control} at ${at}ms`);
    assert.equal(candidate[2], baseline[2], "both settle on the hover colour");
  };

/** Keyframes change what shows during the first second; reduced motion (or none) holds one frame. */
const plays =
  (row: string, environment?: Environment, expectPlaying = true): Verifier =>
  async (take) => {
    const samples = await timeline(
      `bg-red-500 ${row}`,
      Array.from({ length: 12 }, () => 100),
      { hover: false, ...(environment === undefined ? {} : { environment }) },
      take,
    );
    assert.equal(new Set(samples).size > 1, expectPlaying, `animation plays: ${expectPlaying}`);
  };

/** `transition-discrete` lets a discrete property (border style) switch midway, not at once. */
const discreteTransition: Verifier = async (take) => {
  const classes = "border border-dashed hover:border-solid transition-all duration-200 ease-linear";
  const steps = [100, 200];
  const plain = await timeline(classes, steps, { hover: true }, take);
  const discrete = await timeline(`${classes} transition-discrete`, steps, { hover: true }, take);
  assert.notEqual(discrete[1], plain[1], "a discrete change differs midway from the instant one");
  assert.equal(discrete[2], plain[2], "both settle on the same frame");
};

/** `motion-reduce:transition-none`: a transition runs normally and is skipped under reduced motion. */
const reducedTransition: Verifier = async (take) => {
  const classes = `${HOVER_COLOR} transition-colors duration-200 ease-linear motion-reduce:transition-none`;
  const steps = [100, 200];
  const normal = await timeline(
    classes,
    steps,
    { hover: true, environment: { reducedMotion: false } },
    take,
  );
  const reduced = await timeline(
    classes,
    steps,
    { hover: true, environment: { reducedMotion: true } },
    take,
  );
  assert.notEqual(normal[1], normal[2], "without reduced motion the change is midway at 100ms");
  assert.equal(reduced[1], reduced[2], "under reduced motion the change is already settled");
  assert.equal(normal[2], reduced[2], "both settle on the same frame");
};

/** Verifiers of the motion rows that execute on the native motion clock, by class name. */
export const motionVerifiers: Readonly<Record<string, Verifier>> = {
  transition: transitions("transition", HOVER_COLOR),
  "transition-all": transitions("transition-all", HOVER_COLOR),
  "transition-colors": transitions("transition-colors", HOVER_COLOR),
  "transition-opacity": transitions("transition-opacity", HOVER_FADE),
  "duration-200": retimes("duration-200", "", 140),
  "delay-100": retimes("delay-100", "", 50),
  "ease-in-out": retimes("ease-in-out", "ease-linear", 60),
  "ease-[cubic-bezier(0.4,0,0.2,1)]": retimes(
    "ease-[cubic-bezier(0.4,0,0.2,1)]",
    "ease-linear",
    60,
  ),
  "animate-spin": plays("animate-spin"),
  "animate-pulse": plays("animate-pulse"),
  "animate-ping": plays("animate-ping"),
  "animate-bounce": plays("animate-bounce"),
  "animate-[wiggle_1s_ease-in-out_infinite]": plays("animate-[wiggle_1s_ease-in-out_infinite]"),
  "transition-discrete": discreteTransition,
  "motion-reduce:transition-none": reducedTransition,
  "motion-safe:animate-spin": async (take) => {
    await plays("motion-safe:animate-spin", { reducedMotion: false })(take);
    await plays("motion-safe:animate-spin", { reducedMotion: true }, false)(take);
  },
};
