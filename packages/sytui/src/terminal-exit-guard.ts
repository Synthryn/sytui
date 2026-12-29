import { writeSync } from "node:fs";
import {
  LEAVE_ALTERNATE_SCREEN,
  releaseHeldOutput,
  RESTORE_MODES,
  terminalLent,
} from "./host/held-output.ts";
import { restoreNativeConsole } from "./host/native-loader.ts";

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
      // A lent terminal already has its modes back, and belongs to whoever has it.
      // Leaving a screen that was never entered would move the cursor of an inline app.
      if (!terminalLent()) {
        writeSync(1, alternateScreen ? `${RESTORE_MODES}${LEAVE_ALTERNATE_SCREEN}` : RESTORE_MODES);
      }
    } catch {
      // The terminal is gone, and the process is ending.
    }
    // After the bytes: the console needs its changed modes to read them.
    try {
      restoreNativeConsole();
    } catch (cause: unknown) {
      try {
        writeSync(2, `sytui: the console was not restored: ${String(cause)}\n`);
      } catch {
        // Nowhere left to report it; a throw here would skip the other exit listeners.
      }
    }
    // Last: it also prints a failed console restore, which went to the held stderr.
    releaseHeldOutput();
  };
  process.on("exit", restore);
  return () => {
    process.removeListener("exit", restore);
  };
}
