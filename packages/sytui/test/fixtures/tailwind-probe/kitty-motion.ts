// Motion rows on the Kitty route. A real session runs on wall time, so there is no frozen clock to
// sample: every verifier polls the terminal until a condition holds, never sleeps for a fixed time
// (only the test's limit ends a wait that must succeed), and states only what wall time cannot
// falsify:
// - a transition spans several frames, ends on the frame the same change without a transition
//   shows, and a `delay`/`duration` is never shorter than it says (a late observation only adds);
// - an animation keeps writing frames that differ from the first, and writes nothing under
//   reduced motion within the observation window.
import assert from "node:assert/strict";
import type { KittyTerminal } from "./kitty-terminal.mjs";
import { HOVER_COLOR, HOVER_FADE } from "./motion-scene.ts";
import type { Actor, Environment } from "./recipes.ts";

export interface KittyMotionContext {
  readonly terminal: KittyTerminal;
  readonly user: Actor["user"];
  readonly row: number;
}
export type KittyMotionVerifier = (context: KittyMotionContext) => Promise<void>;

/**
 * How long an animation may stay still before the row counts as "no effect". A still row is a
 * recorded verdict, so this wait cannot be left to the test's limit.
 */
const DEADLINE_MS = 10_000;
/** How long a frame stream that must stay silent is watched. */
const SILENCE_MS = 600;
/** Frames an animation writes before the check. */
const EXTRA_FRAMES = 4;
/**
 * Frames a transition writes beyond the one a change without a transition writes. Idle, a 150 ms
 * transition writes 9-10 frames against one; a loaded machine drops frames on wall time (4 against
 * 1 seen under parallel load), so the bound only demands that the change is spread out.
 */
const TRANSITION_EXTRA_FRAMES = 2;
const TIMER_SLACK_MS = 5;

async function mounted<Result>(
  { terminal, row }: KittyMotionContext,
  classes: string,
  environment: Environment | null,
  body: () => Promise<Result>,
): Promise<Result> {
  await terminal.mount({
    row,
    classes,
    on: false,
    environment,
    columns: 80,
    rows: 24,
    motion: true,
  });
  try {
    return await body();
  } finally {
    await terminal.unmount();
  }
}

interface Hovered {
  readonly rest: string;
  /** The frame the hover change ends on. */
  readonly final: string;
  /** Milliseconds from the hover input until the frame first differed from rest. */
  readonly began: number;
  /** Milliseconds from the hover input until the frame was the final one. */
  readonly settled: number;
  readonly frames: number;
}

/** Hover the probe and watch it reach `final` (the instant change when `final` is null). */
function hovered(
  context: KittyMotionContext,
  classes: string,
  environment: Environment | null,
  final: string | null,
): Promise<Hovered> {
  const { terminal, user } = context;
  return mounted(context, classes, environment, async () => {
    const rest = terminal.live().shape;
    const mark = terminal.mark();
    const sent = performance.now();
    await user.pointer({ column: 1, row: 1, action: "move" });
    const since = (): number => performance.now() - sent;
    await terminal.until((live) => live.shape !== rest, "the hover change to begin");
    const began = since();
    const target = final ?? terminal.live().shape;
    await terminal.until((live) => live.shape === target, "the hover change to settle");
    return {
      rest,
      final: target,
      began,
      settled: since(),
      frames: terminal.framesSince(mark),
    };
  });
}

/** The change without any transition: what every transition must end on. */
async function instant(context: KittyMotionContext, hoverClasses: string): Promise<Hovered> {
  const change = await hovered(context, hoverClasses, null, null);
  assert.notEqual(change.final, change.rest, "the hover change is visible without a transition");
  return change;
}

/** `row` transitions the hover change: it spans more frames than the instant change. */
const transitions =
  (row: string, hoverClasses: string): KittyMotionVerifier =>
  async (context) => {
    const control = await instant(context, hoverClasses);
    const run = await hovered(context, `${hoverClasses} ${row}`, null, control.final);
    assert.equal(run.rest, control.rest, "the transition starts at the same frame");
    assert.ok(
      run.frames >= control.frames + TRANSITION_EXTRA_FRAMES,
      `the change spans several frames (${String(run.frames)} against ${String(control.frames)})`,
    );
  };

/** `row` retimes `transition-colors`: the change is not over (or has not begun) before it says. */
const retimes =
  (row: string, option: "began" | "settled", atLeastMs: number): KittyMotionVerifier =>
  async (context) => {
    const base = `${HOVER_COLOR} transition-colors`;
    const control = await instant(context, HOVER_COLOR);
    const run = await hovered(context, `${base} ${row}`, null, control.final);
    assert.ok(
      run[option] >= atLeastMs - TIMER_SLACK_MS,
      `${row}: the change ${option} after ${String(run[option])} ms, not before ${String(atLeastMs)}`,
    );
  };

/** `row` sets the easing of a running transition: it runs over several frames and settles. */
const eases = (row: string): KittyMotionVerifier =>
  transitions(`transition-colors ${row}`, HOVER_COLOR);

/** An animation writes frames that differ from the first; silent when it does not play. */
const plays =
  (row: string, environment: Environment | null, expectPlaying: boolean): KittyMotionVerifier =>
  async (context) => {
    const { terminal } = context;
    await mounted(context, `bg-red-500 ${row}`, environment, async () => {
      const first = terminal.evidence().shape;
      const mark = terminal.mark();
      const watch = terminal.until(
        (live) => live.shape !== first && terminal.framesSince(mark) >= EXTRA_FRAMES,
        "the animation to change the frame",
        expectPlaying ? DEADLINE_MS : SILENCE_MS,
      );
      if (expectPlaying) {
        // A missed deadline is a finding about the row (no effect), not a failure of the probe.
        await watch.catch((cause: unknown) => {
          if (cause instanceof Error && /did not happen/u.test(cause.message)) {
            assert.fail(cause.message);
          }
          throw cause;
        });
      } else {
        await assert.rejects(watch, /did not happen/u, "the animation stays still");
        assert.equal(terminal.framesSince(mark), 0, "nothing is written under reduced motion");
      }
    });
  };

/** `transition-discrete` holds a discrete change (border style) back until midway through. */
const discreteTransition: KittyMotionVerifier = async (context) => {
  const change = "border border-dashed hover:border-solid";
  const control = await instant(context, change);
  const run = await hovered(
    context,
    `${change} transition-all duration-200 ease-linear transition-discrete`,
    null,
    control.final,
  );
  assert.ok(
    run.began >= 100 - TIMER_SLACK_MS,
    `the discrete change began after ${String(run.began)} ms, not before 100`,
  );
};

/** `motion-reduce:transition-none`: runs normally, and is instant under reduced motion. */
const reducedTransition: KittyMotionVerifier = async (context) => {
  const classes = `${HOVER_COLOR} transition-colors duration-200 ease-linear motion-reduce:transition-none`;
  const control = await instant(context, HOVER_COLOR);
  const normal = await hovered(context, classes, { reducedMotion: false }, control.final);
  assert.ok(
    normal.frames >= control.frames + TRANSITION_EXTRA_FRAMES,
    "without reduced motion it transitions",
  );
  const reduced = await hovered(context, classes, { reducedMotion: true }, control.final);
  assert.ok(reduced.frames < normal.frames, "under reduced motion it writes fewer frames");
  assert.ok(reduced.frames <= control.frames + 1, "under reduced motion the change is instant");
};

/** The motion rows the Kitty route verifies, by class name. */
export const kittyMotionVerifiers: Readonly<Record<string, KittyMotionVerifier>> = {
  transition: transitions("transition", HOVER_COLOR),
  "transition-all": transitions("transition-all", HOVER_COLOR),
  "transition-colors": transitions("transition-colors", HOVER_COLOR),
  "transition-opacity": transitions("transition-opacity", HOVER_FADE),
  "duration-200": retimes("duration-200", "settled", 200),
  "delay-100": retimes("delay-100", "began", 100),
  "ease-in-out": eases("ease-in-out"),
  "ease-[cubic-bezier(0.4,0,0.2,1)]": eases("ease-[cubic-bezier(0.4,0,0.2,1)]"),
  "animate-spin": plays("animate-spin", null, true),
  "animate-pulse": plays("animate-pulse", null, true),
  "animate-ping": plays("animate-ping", null, true),
  "animate-bounce": plays("animate-bounce", null, true),
  "animate-[wiggle_1s_ease-in-out_infinite]": plays(
    "animate-[wiggle_1s_ease-in-out_infinite]",
    null,
    true,
  ),
  "transition-discrete": discreteTransition,
  "motion-reduce:transition-none": reducedTransition,
  "motion-safe:animate-spin": async (context) => {
    await plays("motion-safe:animate-spin", { reducedMotion: false }, true)(context);
    await plays("motion-safe:animate-spin", { reducedMotion: true }, false)(context);
  },
};
