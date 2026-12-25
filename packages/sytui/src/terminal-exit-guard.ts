import { writeSync } from "node:fs";
import { restoreNativeConsole } from "./host/native-loader.ts";

/**
 * Off: synchronized output, every mouse mode, focus reports, alternate scroll, bracketed paste,
 * the kitty keyboard flags and styles. On: the cursor.
 */
const RESTORE_MODES =
  "\u001b[?2026l\u001b[?1000l\u001b[?1002l\u001b[?1003l\u001b[?1004l\u001b[?1006l\u001b[?1007l\u001b[?2004l\u001b[<u\u001b[=0;1u\u001b[0m\u001b[?25h";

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
  };
  process.on("exit", restore);
  return () => {
    process.removeListener("exit", restore);
  };
}
