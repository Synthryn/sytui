import { writeSync } from "node:fs";
import { releaseHeldOutput, RESTORE_MODES } from "./host/held-output.ts";

/**
 * Frames are written by a worker that `process.exit()` does not wait for: a restore written at
 * once can be followed by the rest of a frame.
 */
const FRAME_SETTLE_MS = 100;

/**
 * Restore the process terminal if the process ends while an app still holds it, for example when
 * application code calls `process.exit()`. Only synchronous work runs in an `exit` listener. The
 * returned function drops the guard; call it once the app has closed.
 */
export function guardTerminalUntilExit(alternateScreen: boolean): () => void {
  const restore = (): void => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, FRAME_SETTLE_MS);
    try {
      // Leaving a screen that was never entered would move the cursor of an inline app.
      writeSync(1, alternateScreen ? `${RESTORE_MODES}\u001b[?1049l` : RESTORE_MODES);
    } catch {
      // The terminal is gone, and the process is ending.
    }
    releaseHeldOutput();
  };
  process.on("exit", restore);
  return () => {
    process.removeListener("exit", restore);
  };
}
