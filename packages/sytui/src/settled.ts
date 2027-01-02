import { writeSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { holdMotion } from "./components/shared/motion.ts";
import { logSuppressedFailure } from "./core/logging.ts";
import { environmentValue } from "./env/env.ts";
import type { SytuiApp } from "./facade-types.ts";
import type { NativeTerminalObservation } from "./host/native-public-types.ts";
import { watchUpdates } from "./runtime/update-origin.ts";
import { waitFor } from "./testing-wait.ts";

const QUIET_TURNS = 3;
const TURN_LIMIT = 64;

/**
 * Resolves once everything asked for by now is on the screen, and so is what showing it caused: a
 * state an effect of the first commit sets, a layout that answers a measured size, a promise either
 * of them resolved. That is over when no frame is written for a few event-loop turns, but those a
 * repeating timer asked for: its steps are new work. Spinners and other motion of SyTUI stand still
 * meanwhile. An app that keeps drawing by other means is followed for a fixed number of turns.
 */
export async function settle(app: Pick<SytuiApp<unknown>, "snapshot" | "whenIdle">): Promise<void> {
  const release = holdMotion();
  const updates = watchUpdates();
  try {
    let written = app.snapshot.framesWritten;
    let quiet = 0;
    for (let turn = 0; turn < TURN_LIMIT && quiet < QUIET_TURNS; turn += 1) {
      await setImmediate();
      await app.whenIdle();
      const now = app.snapshot.framesWritten;
      quiet = updates.onlyClocks() || now === written ? quiet + 1 : 0;
      written = now;
    }
  } finally {
    updates.end();
    release();
  }
}

type ScreenObserver = () => NativeTerminalObservation | null;
type FollowedApp = Pick<SytuiApp<unknown>, "invalidate" | "snapshot" | "whenIdle">;
const observers = new WeakMap<FollowedApp, ScreenObserver>();
/** Weakly held: an application that ended is let go even when no other starts after it. */
let followed: WeakRef<FollowedApp> | undefined;

/** The application and terminal observation of the native application started last. */
export function followedScreen(): Readonly<{ app: FollowedApp | null; observe: ScreenObserver }> {
  const app = followed?.deref() ?? null;
  const observer = app === null ? undefined : observers.get(app);
  return { app, observe: observer ?? (() => null) };
}

/**
 * Whether the screen shows its final form: the choice between pictures and cells is made, the whole
 * screen is painted that way and no picture is still waiting to be uploaded.
 */
export function screenIsFinal(
  observed: Pick<
    NativeTerminalObservation,
    | "graphicsProof"
    | "graphicsReuploadGeneration"
    | "paintedBackend"
    | "paintedReuploadGeneration"
    | "picturesPending"
    | "renderBackend"
  >,
): boolean {
  const { graphicsProof, renderBackend } = observed;
  if (graphicsProof === "holding" || (graphicsProof === "pending" && renderBackend === "cell")) {
    return false;
  }
  return (
    observed.paintedBackend === renderBackend &&
    observed.paintedReuploadGeneration === observed.graphicsReuploadGeneration &&
    observed.picturesPending !== true
  );
}

/**
 * Resolves once the application is idle and, on a real terminal, its screen is final, or once it
 * has ended.
 */
export async function whenScreenSettled(app: FollowedApp): Promise<void> {
  await waitFor(
    async () => {
      const { state } = app.snapshot;
      if (state === "new" || state === "opening") {
        throw new Error("the application is not running yet");
      }
      // An application that ended has nothing left to draw.
      if (state !== "active") return;
      await settle(app);
      const observed = observers.get(app)?.() ?? null;
      if (observed !== null && !observed.headless && !screenIsFinal(observed)) {
        throw new Error(
          `the screen did not settle: graphics proof ${observed.graphicsProof}, drawing ${observed.renderBackend}, painted ${observed.paintedBackend ?? "partly"}`,
        );
      }
    },
    // The terminal's replies bound this; the deadline only ends a wait nothing would answer.
    { timeout: 30_000, interval: 10 },
  );
}

/**
 * Follow a native application's screen, and under `SYTUI_SETTLED_FD` write the line `settled` to
 * that descriptor once its first screen is final, for a recorder that waits for it.
 */
export function followScreen(app: FollowedApp, observer: ScreenObserver): void {
  followed = new WeakRef(app);
  observers.set(app, observer);
  const descriptor = Number(environmentValue("SYTUI_SETTLED_FD") ?? Number.NaN);
  // The first three belong to the terminal and its error output: a line there would be on screen.
  if (!Number.isSafeInteger(descriptor) || descriptor < 3) return;
  void whenScreenSettled(app)
    .then(() => {
      if (app.snapshot.state === "active") writeSync(descriptor, "settled\n");
      return undefined;
    })
    .catch((cause: unknown) => logSuppressedFailure("sytui.settled-signal-failed", cause));
}
